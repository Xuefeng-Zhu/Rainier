"""FastAPI entry point for Uvicorn and Vercel."""

import os
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints

from api.brief_ui import stream_brief_ui
from api.radar import Brief, RadarError, demo_mode, radar

app = FastAPI(title="Sound Check", description="Puget Sound commute radar")


class RadarRequest(BaseModel):
    trip: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    prev: dict[str, str] | None = Field(default=None, max_length=20)


class BriefUIRequest(BaseModel):
    brief: Brief


@app.get("/api/health")
def health() -> dict:
    return {"ok": True, "demo_mode": demo_mode()}


@app.post("/api/radar")
def check_trip(request: RadarRequest) -> dict:
    try:
        return radar(request.trip, request.prev)
    except RadarError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@app.post("/api/brief-ui")
async def brief_ui(request: BriefUIRequest) -> StreamingResponse:
    key = os.environ.get("ANTHROPIC_API_KEY", "")
    if not demo_mode() and not key:
        raise HTTPException(
            status_code=503,
            detail="Claude requires an Anthropic API key. Set ANTHROPIC_API_KEY or enable demo mode.",
        )
    return StreamingResponse(
        stream_brief_ui(request.brief, key),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform"},
    )


# Vercel serves public/ through its static builder. Uvicorn serves the same
# files from this mount, registered last so it leaves the API routes intact.
public = Path(__file__).resolve().parents[1] / "public"
if public.is_dir():
    app.mount("/", StaticFiles(directory=public, html=True), name="public")
