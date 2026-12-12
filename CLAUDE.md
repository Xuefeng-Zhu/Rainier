# CLAUDE.md

Rainier is a Puget Sound commute radar. A FastAPI backend checks travel and weather evidence, then returns a Clear, Watch, or Disrupted brief. A static browser app renders the departure board, what-if controls, and optional Generative view. See the [README](README.md) for setup and [architecture guide](docs/ARCHITECTURE.md) for the evidence flow and API behavior.

## Entry points

- `api/index.py` serves health, trip checks (`/api/radar` and `/api/brief`), OpenUI Lang (`/api/brief-ui`), and Tavily Research (`/api/deep-dive`). It mounts `public/` last for local serving. Vercel uses the routes in `vercel.json`.
- `api/radar.py` owns the Claude tool loop, Tavily Search and Extract, event sweeps, citation validation, and source fingerprints. `api/weather.py` owns Pacific departure parsing and NWS forecasts and alerts.
- `api/brief_ui.py` streams OpenUI Lang and follow-up patches. Keep its component signatures in sync with the renderer and program validation in `public/brief-ui.js`.
- `api/deep_dive.py` runs Tavily Research and validates the source numbers in Claude's summary.
- `public/app.js` renders the main brief, live trace, completed checks, and recheck state. The browser stores its source snapshot in localStorage. The frontend has no build step.

## Commands

Use Python 3.11 or newer. Export values from `.env` for live mode. The app reads the process environment.

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt pytest
cp .env.example .env
RADAR_FAKE_LLM=1 python -m uvicorn api.index:app --port 8000
```

Run `python -m pytest -q` from the repository root. Live mode uses `ANTHROPIC_API_KEY` and `TAVILY_API_KEY`. The trip check can use the `tvly-sandbox` fallback in environments that inject Tavily authentication. Live Deep Dive requires an explicit Tavily key. `RADAR_MODEL` defaults to `claude-haiku-5-5`.

## Conventions

- Use the official `anthropic` and `tavily-python` SDKs. Keep the `RADAR_FAKE_LLM=1` fixtures working for all three POST workflows.
- Use exact source URLs from successful checks. Let `cited_disruptions` and `cited_plan_b` enforce the citation rules. Preserve the previous hash when a rechecked feed fails.
- Treat trip, model, and feed text as untrusted. Build DOM with `textContent` or `element()` and use `safeUrl()` before assigning source links.
- Keep `tool_result` blocks paired with their `tool_use` IDs. The radar loop allows six model calls, disables parallel tool use, and offers only `submit_brief` after 45 seconds or on the last turn. The trip Claude client has a 25-second timeout with retries disabled.
- Keep the pinned React, OpenUI Lang, and Zod browser imports compatible. Leave the standard brief accessible during generation and after renderer failures.
- Use Pacific time for departures and venue dates. The system prompt includes the current Pacific date and time.

The archived prompts in [`docs/build-log/`](docs/build-log/) record earlier hackathon rounds.
