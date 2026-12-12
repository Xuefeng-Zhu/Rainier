# CLAUDE.md

## What this is
Sound Check: a Puget Sound commute radar. The user enters a trip (e.g. "Bainbridge -> downtown Seattle 7:55am ferry"); the app checks ferry/bridge/road/rail/bus/weather advisories and returns a clear/watch/disrupted verdict, advice, and cited disruptions. FastAPI backend, static "dusk glass" frontend, deployed on Vercel. See README.md for user-facing docs.

## Architecture
- `api/index.py` — FastAPI app. `GET /api/health`, `POST /api/radar` (`trip`, optional `prev` snapshot), `POST /api/brief-ui` (SSE stream). Mounts `public/` last so API routes win locally.
- `api/radar.py` — core. `radar()` builds a `TripCheck` (wraps `TavilyClient`, records a trace) and calls `ask_claude()`, a tool-use loop (`MAX_TOOL_TURNS=6`) over `check_official_sources` (Tavily Extract of fixed WSF/Sound Transit/Metro/WSDOT pages), `search_local_news` (Tavily Search), `extract_page`, and the terminal `submit_brief` tool (structured `Brief`). `monitor()` diffs page fingerprints against the client's `prev` snapshot; `cited_disruptions()` validates citations. 60s in-memory cache (`cached_results`). `fake_brief()` is the rule-based demo path.
- `api/brief_ui.py` — `stream_brief_ui()` streams an OpenUI Lang card for a finished brief as SSE (`data: {"text": ...}`, then `{"done": true}`); `fake_document()` in demo mode.
- `api/weather.py` — resolves known trip endpoints, fetches and caches departure-hour NWS forecasts and active alerts, and defines the weather and hazard schemas. The first Claude tool result includes this data and one official-domain Tavily hazard search.
- `public/` — no build step. `index.html`, `app.js` (main UI, trace timeline, localStorage snapshot), `brief-ui.js` (ES module; React + OpenUI renderer loaded from esm.sh), `styles.css`.
- `tests/test_radar.py` — pytest with mocked Anthropic/Tavily SDKs (`sdk` fixture).
- `vercel.json` — `@vercel/python` for `api/index.py`, `@vercel/static` for `public/**`.

## Commands
```sh
python -m venv .venv && source .venv/bin/activate   # Python 3.11+
pip install -r requirements.txt
cp .env.example .env                                  # then: set -a; source .env; set +a
uvicorn api.index:app --port 8000                     # http://localhost:8000
RADAR_FAKE_LLM=1 uvicorn api.index:app --port 8000    # demo mode, no Anthropic key
pytest                                                # pytest.ini: testpaths=tests, pythonpath=.
```
The app does not load `.env` itself — export it into the shell.

## Environment variables
- `ANTHROPIC_API_KEY` — required unless demo mode; missing key returns 503 from `/api/radar` and `/api/brief-ui`.
- `TAVILY_API_KEY` — falls back to `tvly-sandbox` if empty (for sandboxes that inject Tavily auth).
- `RADAR_MODEL` — model override; defaults to `claude-haiku-5-5` (`DEFAULT_MODEL` in `api/radar.py`).
- `RADAR_FAKE_LLM=1` — demo mode: local travel and weather fixtures, including a Disrupted Bainbridge → Seattle scenario.

## Conventions
- Use the official `anthropic` and `tavily-python` SDKs; no hand-rolled HTTP to either API.
- Keep demo mode (`RADAR_FAKE_LLM=1`) working end-to-end for both `/api/radar` and `/api/brief-ui`; add a fake path for any new Claude feature.
- Citations must come from tool results: every disruption's `source_url` is checked against URLs actually returned by tools (`cited_disruptions`). Never let the model invent sources.
- Frontend XSS: build DOM with `textContent`/the `element()` helper in `app.js`, never `innerHTML` with model or feed text; pass every URL through `safeUrl()` before using it as an `href`.
- Vercel limit: `CLAUDE_BUDGET_SECONDS = 45` in `api/radar.py`. After it (or on the last turn) only `submit_brief` is offered, forcing a result. Anthropic clients use `timeout=25, max_retries=0`; Tavily `TAVILY_TIMEOUT=15`. Don't add latency without revisiting these.
- Tool calls run with `disable_parallel_tool_use`; keep tool_result blocks paired with tool_use ids.

## Gotchas
- Cache and snapshots are per-worker/in-memory; the real state is the client's `prev` snapshot in localStorage. A failed feed must keep its last good fingerprint (tested).
- `brief-ui.js` pins esm.sh versions of react/openui/zod; bump them together.
- `PROMPT*.md` and `REVIEW_PROMPT.md` are gitignored scratch files — ignore them.
- Times are Pacific (`PT`); the system prompt is formatted with today's date.
