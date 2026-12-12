# Build: Seattle Ferry & Bridge Radar (hackathon, ~25 min budget)

Claude Community x Tavily Build Day, Seattle. Track: "Ready for Anything" (road closures, outages, storms, where to get help).
Judged on: local impact, it works, real Claude + Tavily use, demo clarity. Must stack 2-3 Tavily "skills": Search, Monitor (watch sources, flag what changed), List (current structured list).

## Product
A Seattle commuter types (or taps a preset for) their trip, e.g. "Bainbridge -> downtown Seattle 7:55am ferry", "Redmond -> South Lake Union via SR 520", "West Seattle -> downtown", "Fauntleroy -> Vashon". The app:
1. Uses Tavily Extract on official status pages (WSF ferry bulletins, Sound Transit alerts, King County Metro advisories, WSDOT news) and Tavily Search sweeps (time_range week, include_domains local news + wsdot/seattle.gov) for road/bridge/weather closures.
2. Monitor: hashes each page / set of news URLs; the browser keeps the last snapshot in localStorage and sends it back; server returns which sources changed. UI shows "NEW since your last check" badges and a "last checked" time. A "Recheck" button.
3. Claude (claude-sonnet-5-5 via Messages API, ANTHROPIC_API_KEY) turns it into a cited JSON brief: headline + status (clear/watch/disrupted), 1-3 advice steps, and a deduped List of disruptions (mode, title, where, when, severity, affects_user, summary, alternative, source_url).
4. UI: one page, mobile-first and good on a projector. Big status banner colored by status, the advice, then disruption cards grouped "Affects your trip" vs "Elsewhere in Seattle", each with a mode icon (emoji fine), severity chip, and a source link. A small "Powered by Claude + Tavily (Search, Extract, Monitor, List)" footer listing sources checked with ok/fail dots. A loading state that names each step ("Reading WSF bulletins...", etc.).

## Starting point
`api/radar.py` already has a working draft of the core (sources, sweeps, Tavily calls, monitor diff, Claude prompt). Keep its approach; fix and improve it.
Tavily calls in THIS sandbox work without a key (auth injected on the wire), so don't fail when TAVILY_API_KEY is missing; send the Bearer header only when set.
There is NO Anthropic key yet. Add `RADAR_FAKE_LLM=1` env mode that skips Claude and builds a simple brief from the extracted text (so the UI can be tested), clearly labeled "demo mode" in the UI. Default is real Claude.

## Tech
- Python 3.11+, FastAPI. `api/index.py` exposes `app` (Vercel Python serverless compatible, `vercel.json` routes /api/* to it and serves `public/`). Also runnable locally: `uvicorn api.index:app --port 8000` serving `public/index.html` at `/`.
- Endpoints: `GET /api/health`, `POST /api/radar {trip, prev}` -> radar() result.
- `requirements.txt` (fastapi, httpx, uvicorn). No heavy deps. Vanilla HTML/CSS/JS frontend, no build step.
- Cache the Tavily fetch results in memory for 60s to save credits during the demo.
- Handle partial failures (one source fails -> still answer, mark it failed).
- Tests: `tests/` with pytest, mock httpx for Tavily + Anthropic; cover monitor diff, JSON parsing from Claude (with/without code fences), fake LLM mode, endpoint shape.
- README.md: what it is, track, how Claude + Tavily are used (name Search, Extract, Monitor, List), local run, env vars, deploy to Vercel.
- `.env.example`, `.gitignore` (.env, __pycache__, .venv).

## Verify before finishing
- Run pytest; all pass.
- Start uvicorn with RADAR_FAKE_LLM=1, POST /api/radar with a ferry trip, confirm real live WSF content comes back and the JSON shape is right; call it again with the returned snapshot as prev and confirm `first_check` false.
- git commit locally. Do not push or deploy.
