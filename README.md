# Rainier

**Is the mountain out for your commute?**

Rainier runs on **Claude + Monid + OpenUI**.

[Live demo](https://rainier-commute.vercel.app) · [Alternate demo URL](https://sound-check-eta.vercel.app) · [Two-minute demo script](docs/DEMO.md) · [Architecture](docs/ARCHITECTURE.md)

Enter a Seattle-area trip and departure time. Rainier checks ferries, bridges, roads, light rail, buses, weather, and major events, then gives you a cited **Clear**, **Watch**, or **Disrupted** brief with practical next steps. For Watch or Disrupted trips, Rainier offers a Plan B when the evidence supports one.

Built at a Seattle Claude Community Build Day for the **Ready for Anything** track.

The hosted demo covers live trip checks. Run the current checkout locally to try Deep Dive.

## Why Seattle

A trip across Puget Sound can depend on a Washington State Ferries sailing, traffic on SR 520 or I-90, and a connection to Sound Transit Link light rail or King County Metro. A game at Lumen Field or a show at Climate Pledge Arena can change the trip home, and an atmospheric river can put heavy rain, flooding, or landslides on the same day's checklist. Rainier brings those checks into one departure decision and links back to the evidence.

## How it works

```mermaid
flowchart LR
    Trip["Trip and departure time"] --> Start["Rainier starts the feeds in parallel"]
    Start --> Extract["Monid: official travel advisories"]
    Start --> Search["Monid: hazards, local news, and venue schedules"]
    Start --> NWS["NWS: endpoint forecasts and alerts"]
    Extract --> Diff["Rainier compares source fingerprints"]
    Search --> Diff
    Diff --> Loop["Claude follows up and calls submit_brief"]
    NWS --> Loop
    Loop -->|"Optional route search, page read or Plan B"| Follow["Monid lookups"]
    Follow --> Loop
    Loop --> Brief["Server validates and returns cited JSON brief"]
    Brief --> View["Optional Claude OpenUI Lang generative view"]
```

- **Monid** fetches the four WSF, Sound Transit, Metro, and WSDOT advisory pages in a TinyFish batch. TinyFish searches for hazards and alternate routes. Crawl4AI looks up local news, and SerpApi runs one Seattle venue search for the Pacific departure date.
- **Claude** uses the Anthropic Messages API with `claude-haiku-5-5` by default. It receives the initial evidence, can request targeted Monid lookups, and submits a brief. Rainier validates its structured output and citations. A separate Claude stream composes the optional **OpenUI Lang** layout.
- **Monitor** compares cleaned page fingerprints and search results with the previous snapshot in the browser's localStorage. **Deep Dive** runs three Monid searches, reads selected pages, and gives Claude the evidence for three cited findings.

## What you can try

| Feature | What to look for |
| --- | --- |
| **Departure board** | Type a trip or choose a preset. See the trip verdict, relevant rows, and Plan B when available. The board summarizes the check for your trip. |
| **Cinematic opening and ferry loader** | An animated Puget Sound map zooms toward your route, then clouds part over Mount Rainier as the ferry sails and the live tool trace updates. Open **Completed checks** for timings, result counts, and source changes. |
| **Weather scene and events** | The backdrop reacts to trip weather and daylight. See conditions at recognized endpoints, cited hazards, and crowd advice for Lumen Field, T-Mobile Park, Climate Pledge Arena, and Husky Stadium when relevant. |
| **Departure what-if** | Move the slider in 15-minute steps from two hours earlier to four hours later. Rainier estimates how timing changes the outlook from the current check. |
| **Generative view and SoundMap** | Open the streamed dashboard to explore the route, supported alternates, hazards, and events when available. **How this was built** shows the OpenUI Lang program. |
| **Dashboard edits and rechecks** | Ask the dashboard to change the departure preview, switch to Plan B, or focus on a mode. Trip changes run a fresh check. Recheck and Monitor refresh the mounted dashboard with streamed OpenUI Lang diffs. Open **Patch** to read the assignments. Travel facts and citations come from the checked brief. |
| **Sound and share** | Toggle sound and vibration. **Share** creates a PNG for the selected departure, using native sharing when supported and a download otherwise. |

## Quickstart

With Python 3.11 or newer, run the following from the repository root. [GitHub repository](https://github.com/Xuefeng-Zhu/Rainier)

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
```

| Environment variable | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Required for live Claude briefs, Generative view, and the live Deep Dive path. |
| `MONID_API_KEY` | Required for live trip checks and Deep Dive. |
| `MONID_MAX_RUN_USD` | Maximum estimated cost per run. Defaults to `0.02`. |
| `MONID_MAX_RUNS_PER_CHECK` | Maximum upstream run attempts on each check, including free calls. Defaults to `10`. `0` allows only discovery, inspection, and cached results. |
| `MONID_MAX_CHECK_USD` | Maximum estimated Monid cost per check or Deep Dive. Defaults to `0.05`. |
| `RADAR_FAKE_MONID=1` | Uses travel fixtures and shows a simulated Monid trace. Pair with `RADAR_FAKE_LLM=1` for a key-free Generative view. |
| `RADAR_MODEL` | Optional Claude model override. Defaults to `claude-haiku-5-5`. |
| `RADAR_FAKE_LLM=1` | Labeled demo mode. The backend uses local travel, weather, research, and layout fixtures without API keys. The browser's Generative view still loads renderer libraries from a CDN. |

For live mode, populate `.env` and export it before starting Uvicorn. The app reads the process environment.

```sh
set -a
source .env
set +a
python -m uvicorn api.index:app --port 8000
```

Open [localhost:8000](http://localhost:8000). For a key-free demo or the test suite, run the commands below. Choose the **Bainbridge → Seattle** preset in demo mode for the wind-cancellation fixture.

```sh
RADAR_FAKE_LLM=1 RADAR_FAKE_MONID=1 python -m uvicorn api.index:app --port 8000
```

```sh
python -m pip install pytest
python -m pytest -q
```

The optional mobile browser checks require Playwright and its WebKit browser.

### Monid live data

The fixed pipeline and Claude’s follow-up lookups share a spend cap. Discovery and inspection are free. At current catalog prices a fresh check budgets **$0.01512** for the fixed Monid lookups. The venue search is $0.015, local news is up to $0.00012 per call, and TinyFish fetch and search are free. Cached lookups do not add spend. Deep Dive’s default Monid search and fetch endpoints are free. Anthropic charges separately for Claude usage.

Monid metadata and successful results are cached in-process for 10 minutes. Concurrent identical runs share one upstream request. The Generative view’s **Monid live data** panel shows the endpoint, inspected price, status, duration, and spend for each lookup. An unconfirmed run shows its possible charge separately. Citations show **via Monid · provider**. [Monid API](https://docs.monid.ai/api/overview.html)

### Deploy to Vercel

Import the repository with the repository root as the project root. Choose **Other** to use the checked-in [Vercel configuration](vercel.json), which builds the FastAPI function and serves `public/` as static assets without a frontend build. Set the live keys in the project's environment variables, or set `RADAR_FAKE_LLM=1` for a fixture deployment. Deploy through the dashboard or run `vercel --prod` from a linked project. [Vercel Python runtime](https://vercel.com/docs/functions/runtimes/python)

## API reference

| Method and path | Request | Response |
| --- | --- | --- |
| `GET /api/health` | None | `ok`, `demo_mode`, and `demo_trip` in demo mode. |
| `POST /api/radar` | `trip` (1–500 characters), optional `prev` snapshot and `demo_sample`. | JSON with `brief`, `checked_at`, `sources`, `snapshot`, `changed`, `first_check`, `demo_mode`, and `trace`, plus `monid_trace` for Monid lookups. With `Accept: text/event-stream`, normal checks stream `progress` and end with `result` or `error`. The explicit demo sample returns JSON. |
| `POST /api/brief` | Same as `/api/radar`. | Alias for `/api/radar`. |
| `POST /api/brief-ui` | `brief`, optional `trip` and `action` for a follow-up. | SSE with OpenUI Lang text chunks and a final `done` message on success. |
| `POST /api/brief-ui/patch` | Previous `program`, new `brief`, optional `trip`, `previous_trip`, and checked `departure`. | SSE with changed OpenUI Lang assignments. |
| `POST /api/brief-ui/edit` | `program`, `brief`, `request`, and optional `trip` and checked `departure`. | SSE with layout/state assignments or a `RECHECK:` line carrying the revised trip as a JSON string. |
| `POST /api/deep-dive` | `trip`, `brief`, optional timezone-aware `departure`. | JSON with `report`, numbered `sources`, `bullets`, `simulated`, and a `monid_trace` in live mode. |

Use a returned `snapshot` as `prev` on the next check. FastAPI also exposes [interactive API docs](http://localhost:8000/docs) locally.

## Safety and limits

- The POST routes share a best-effort per-IP limit of **5 requests per minute and 30 per hour** per process, configurable with `RATE_LIMIT_PER_MINUTE` and `RATE_LIMIT_PER_HOUR`. A limited request returns `429` with `Retry-After`.
- Disruptions require exact source URLs from successful tool results. Live Plan B needs a returned citation, and hazards and events are checked against their corresponding sources. Coverage gaps can affect the verdict.
- This is best-effort commute information. **Clear** means the available checks found no trip impact. Event end times, alternate routes, and slider results can involve estimates. Confirm the current schedule and safety guidance with the operator or agency before leaving.

## Project structure

| Path | Contents |
| --- | --- |
| [`api/index.py`](api/index.py) | FastAPI routes, SSE, rate limits, and local static file serving. |
| [`api/radar.py`](api/radar.py), [`api/weather.py`](api/weather.py) | Claude tool loop, source validation, and NWS weather. |
| [`api/monid.py`](api/monid.py), [`api/travel_data.py`](api/travel_data.py) | Monid transport, pricing, cache, and travel evidence. |
| [`api/brief_ui.py`](api/brief_ui.py), [`api/deep_dive.py`](api/deep_dive.py) | OpenUI Lang generation and cited Claude Deep Dive. |
| [`public/`](public/) | Static browser app, maps, motion, and share card. |
| [`tests/`](tests/) | Tests for the brief, endpoints, weather, and departure behavior. |
| [`docs/build-log/`](docs/build-log/) | AI build prompts and notes from the hackathon. |

## Credits and license

Built by Frank Zhu with Claude, Monid, and OpenUI Lang. Weather data comes from the National Weather Service. [NWS API](https://www.weather.gov/documentation/services-web-api)

The ferry photograph is by Tobias Eigen, cropped and resized for Rainier. [Original photo](https://commons.wikimedia.org/wiki/File:Ferry_Wenatchee_enroute_to_Bainbridge_Island_WA.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)

**License** · The repository currently has no software license file. The photograph is licensed separately as credited above.
