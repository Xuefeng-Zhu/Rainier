"""FastAPI entry point for Uvicorn and Vercel."""

import asyncio
import json
import logging
import os
import threading
import time
from collections import defaultdict, deque
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import AwareDatetime, BaseModel, Field, StringConstraints, model_validator

from api.brief_ui import FollowUp, LayoutEdit, LayoutPatch, stream_brief_ui, stream_layout_patch
from api.deep_dive import ResearchTimeout, deep_dive
from api.radar import DEMO_TRIP, Brief, RadarError, demo_disruption, demo_mode, radar

app = FastAPI(title="Rainier", description="Puget Sound commute radar")
logger = logging.getLogger(__name__)


# Best-effort per-IP rate limit. Each serverless instance keeps its own
# counters, so this stops casual abuse; set a spend cap on the API keys too.
RATE_LIMITS = (
    (60, int(os.environ.get("RATE_LIMIT_PER_MINUTE", "5"))),
    (3600, int(os.environ.get("RATE_LIMIT_PER_HOUR", "30"))),
)
_hits: dict[str, deque] = defaultdict(deque)
_hits_lock = threading.Lock()


def client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def rate_limit(request: Request) -> None:
    if os.environ.get("RATE_LIMIT_DISABLED") == "1":
        return
    now = time.monotonic()
    longest = max(window for window, _ in RATE_LIMITS)
    with _hits_lock:
        hits = _hits[client_ip(request)]
        while hits and now - hits[0] > longest:
            hits.popleft()
        for window, limit in RATE_LIMITS:
            recent = sum(1 for t in hits if now - t <= window)
            if recent >= limit:
                raise HTTPException(
                    status_code=429,
                    detail="Too many checks from this connection. Please wait a minute and try again.",
                    headers={"Retry-After": str(window if window <= 60 else 300)},
                )
        hits.append(now)


TripText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class RadarRequest(BaseModel):
    trip: TripText
    prev: dict[str, str] | None = Field(default=None, max_length=20)
    demo_sample: bool = False


class DeepDiveRequest(BaseModel):
    trip: TripText
    brief: Brief
    departure: AwareDatetime | None = None
    resume_token: str | None = Field(default=None, max_length=256)


class BriefUIRequest(BaseModel):
    brief: Brief
    monid_trace: list[dict] = Field(default_factory=list, max_length=12)
    trip: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ""
    action: FollowUp | None = None

    @model_validator(mode="after")
    def validate_action(self) -> "BriefUIRequest":
        action = self.action
        if action is None:
            return self
        if action.kind == "plan" and (not self.brief.plan_b or self.brief.status == "clear"):
            raise ValueError("No alternate crossing in this brief")
        if action.kind == "explain":
            if action.index is None or action.index >= len(self.brief.disruptions):
                raise ValueError("Choose an incident from this brief")
        elif action.index is not None:
            raise ValueError("Only an alert explanation accepts an incident index")
        if (action.kind == "departure") != (action.offset is not None):
            raise ValueError("Only a departure follow-up requires an offset")
        return self


@app.get("/api/health")
def health() -> dict:
    enabled = demo_mode()
    return {"ok": True, "demo_mode": enabled, **({"demo_trip": DEMO_TRIP} if enabled else {})}


@app.post("/api/brief", dependencies=[Depends(rate_limit)])
@app.post("/api/radar", dependencies=[Depends(rate_limit)])
def check_trip(request: RadarRequest, http: Request):
    if request.demo_sample:
        if not demo_mode() or request.trip != DEMO_TRIP:
            raise HTTPException(status_code=422, detail="The simulated trip is unavailable.")
        return demo_disruption()
    if "text/event-stream" in http.headers.get("accept", ""):
        return StreamingResponse(
            stream_trip(request), media_type="text/event-stream",
            headers={"Cache-Control": "no-cache, no-transform", "Vary": "Accept", "X-Accel-Buffering": "no"},
        )
    try:
        return radar(request.trip, request.prev)
    except RadarError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


async def stream_trip(request: RadarRequest):
    loop = asyncio.get_running_loop()
    events = asyncio.Queue()

    def publish(event, data):
        loop.call_soon_threadsafe(events.put_nowait, (event, data))

    def run():
        try:
            result = radar(request.trip, request.prev, progress=lambda step: publish("progress", step))
            publish("result", result)
        except RadarError as exc:
            publish("error", {"status": exc.status_code, "detail": str(exc)})
        except Exception:
            logger.exception("Trip stream failed")
            publish("error", {"status": 500, "detail": "Try again in a moment."})

    worker = asyncio.create_task(asyncio.to_thread(run))
    try:
        while True:
            event, data = await events.get()
            yield f"event: {event}\ndata: {json.dumps(data)}\n\n"
            if event != "progress":
                break
        await worker
    finally:
        worker.cancel()


@app.post("/api/deep-dive", dependencies=[Depends(rate_limit)])
async def research_trip(request: DeepDiveRequest) -> dict:
    try:
        return await deep_dive(request.trip, request.brief, request.departure, request.resume_token)
    except ResearchTimeout as exc:
        headers = {"X-Radar-Research-Resume": exc.resume_token} if exc.resume_token else None
        raise HTTPException(status_code=exc.status_code, detail=str(exc), headers=headers) from exc
    except RadarError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


def brief_ui_key() -> str:
    key = os.environ.get("ANTHROPIC_API_KEY", "")
    if not demo_mode() and not key:
        raise HTTPException(
            status_code=503,
            detail="Claude requires an Anthropic API key. Set ANTHROPIC_API_KEY or enable demo mode.",
        )
    return key


def layout_response(events: AsyncIterator[str]) -> StreamingResponse:
    return StreamingResponse(
        events, media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@app.post("/api/brief-ui", dependencies=[Depends(rate_limit)])
async def brief_ui(request: BriefUIRequest) -> StreamingResponse:
    return layout_response(stream_brief_ui(
        request.brief, brief_ui_key(), request.trip, request.action, has_monid=bool(request.monid_trace),
    ))


@app.post("/api/brief-ui/patch", dependencies=[Depends(rate_limit)])
async def patch_brief_ui(request: LayoutPatch) -> StreamingResponse:
    return layout_response(stream_layout_patch(request, brief_ui_key()))


@app.post("/api/brief-ui/edit", dependencies=[Depends(rate_limit)])
async def edit_brief_ui(request: LayoutEdit) -> StreamingResponse:
    return layout_response(stream_layout_patch(request, brief_ui_key()))


# Vercel serves public/ through its static builder. Uvicorn serves the same
# files from this mount, registered last so it leaves the API routes intact.
public = Path(__file__).resolve().parents[1] / "public"
if public.is_dir():
    app.mount("/", StaticFiles(directory=public, html=True), name="public")
