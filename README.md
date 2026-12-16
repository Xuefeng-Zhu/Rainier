# Rainier

**Is the mountain out for your commute?**

[Live demo](https://rainier-commute.vercel.app) · [Alternate demo URL](https://sound-check-eta.vercel.app) · [Two-minute demo script](docs/DEMO.md) · [Architecture](docs/ARCHITECTURE.md)

Enter a Seattle-area trip and departure time. Rainier checks ferries, bridges, roads, light rail, buses, weather, and major events, then gives you a cited **Clear**, **Watch**, or **Disrupted** brief with practical next steps. For Watch or Disrupted trips, Rainier offers a Plan B when the evidence supports one.

Built at **Claude Community x Tavily Build Day Seattle** for the **Ready for Anything** track.

The hosted demo covers live trip checks. Run the current checkout locally to try Deep Dive.

## Why Seattle

A trip across Puget Sound can depend on a Washington State Ferries sailing, traffic on SR 520 or I-90, and a connection to Sound Transit Link light rail or King County Metro. A game at Lumen Field or a show at Climate Pledge Arena can change the trip home, and an atmospheric river can put heavy rain, flooding, or landslides on the same day's checklist. Rainier brings those checks into one departure decision and links back to the evidence.

## How it works

```mermaid
flowchart LR
    Trip["Trip and departure time"] --> Start["Claude opens the tool loop"]
    Start --> Extract["Tavily Extract: official travel advisories"]
    Start --> Search["Tavily Search: hazards and venue schedules"]
    Start --> NWS["NWS: endpoint forecasts and alerts"]
    Extract --> Diff["Rainier compares source fingerprints"]
    Search --> Diff
    Diff --> Loop["Claude follows up and calls submit_brief"]
    NWS --> Loop
    Loop -->|"Optional route search, page read or Plan B"| Follow["Tavily Search and Extract"]
    Follow --> Loop
    Loop --> Brief["Server validates and returns cited JSON brief"]
    Brief --> View["Optional Claude OpenUI Lang generative view"]
```

- **Tavily Extract** reads four fixed WSF, Sound Transit, Metro, and WSDOT advisory pages in a batch, or one discovered page on request. Rainier passes `urls` and `timeout=15` and uses the SDK defaults for extraction depth and format.
- **Tavily Search** uses `include_domains` and `max_age_hours=24`. Advanced searches use `max_results=6` with a default week for local news, a day for official commute hazards, and a month for Plan B. The timeout is 15 seconds for local news, 6 for hazards, and up to 15 for Plan B. Two date-specific venue sweeps use `topic="general"`, `search_depth="basic"`, `max_results=8`, and `timeout=6`.
- **Claude** uses the Anthropic Messages API with `claude-haiku-5-5` by default. The loop starts with official sources, can ask for targeted follow-ups, and submits structured data through the strict `submit_brief` tool. Rainier validates the payload and checks citations. A separate Claude stream composes **OpenUI Lang** for the optional Generative view.
- **Monitor and List** are built into Rainier. Recheck compares matching source fingerprints from the browser's previous snapshot, and the List presents cited disruptions. **Deep Dive** is a separate, on-demand Tavily Research call (`model="mini"`, `output_length="short"`) with a short, source-checked Claude summary when available.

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
| `TAVILY_API_KEY` | Required for live Tavily use. Trip checks fall back to `tvly-sandbox` in environments that inject authentication. Deep Dive requires an explicit key. |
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
RADAR_FAKE_LLM=1 python -m uvicorn api.index:app --port 8000
```

```sh
python -m pip install pytest
python -m pytest -q
```

The optional mobile browser checks require Playwright and its WebKit browser.

### Monid live data

When a trip needs coverage beyond Tavily, Claude can use Monid to look up live data such as venue events, transit news, road incidents, and places. Rainier discovers candidate tools, inspects the chosen endpoint's schema and price, and checks the per-run cap before calling it. In the Generative view, **Monid live data** shows the candidates, Claude's reason for choosing one, the price and outcome of each step, and estimated spend for the check. Citations identify the Monid provider.

| Environment variable | Purpose |
| --- | --- |
| `MONID_API_KEY` | Enables live Monid tools in Claude trip checks. Leave blank to use the Claude and Tavily flow. |
| `MONID_MAX_RUN_USD` | Maximum estimated cost per run in USD. Defaults to `0.02`. |
| `MONID_MAX_RUNS_PER_CHECK` | Maximum run attempts per trip check, including upstream errors. Defaults to `2`. Set to `0` to allow discovery and inspection only. |
| `RADAR_FAKE_MONID=1` | Shows a simulated SerpApi events trace and disables live Monid calls. |

Discovery and inspection are free and cached for one hour. The price check uses the inspected USD rate, any setup fees, and the bounded input count for per-result or per-unit pricing. At the defaults, the estimated budget is at most $0.04 per trip check. Rainier counts potentially billed timeouts in the spend estimate.

For a key-free preview, run the command below and choose the **Bainbridge → Seattle** demo trip to see the event citation.

```sh
RADAR_FAKE_LLM=1 RADAR_FAKE_MONID=1 python -m uvicorn api.index:app --port 8000
```

*Screenshot placeholder for the Monid trace in Rainier's Generative view.*

### Deploy to Vercel

Import the repository with the repository root as the project root. Choose **Other** to use the checked-in [Vercel configuration](vercel.json), which builds the FastAPI function and serves `public/` as static assets without a frontend build. Set the live keys in the project's environment variables, or set `RADAR_FAKE_LLM=1` for a fixture deployment. Deploy through the dashboard or run `vercel --prod` from a linked project. [Vercel Python runtime](https://vercel.com/docs/functions/runtimes/python)

## API reference

| Method and path | Request | Response |
| --- | --- | --- |
| `GET /api/health` | None | `ok`, `demo_mode`, and `demo_trip` in demo mode. |
| `POST /api/radar` | `trip` (1–500 characters), optional `prev` snapshot and `demo_sample`. | JSON with `brief`, `checked_at`, `sources`, `snapshot`, `changed`, `first_check`, `demo_mode`, and `trace`. With `Accept: text/event-stream`, normal checks stream `progress` and end with `result` or `error`. The explicit demo sample returns JSON. |
| `POST /api/brief` | Same as `/api/radar`. | Alias for `/api/radar`. |
| `POST /api/brief-ui` | `brief`, optional `trip` and `action` for a follow-up. | SSE with OpenUI Lang text chunks and a final `done` message on success. |
| `POST /api/brief-ui/patch` | Previous `program`, new `brief`, optional `trip`, `previous_trip`, and checked `departure`. | SSE with changed OpenUI Lang assignments. |
| `POST /api/brief-ui/edit` | `program`, `brief`, `request`, and optional `trip` and checked `departure`. | SSE with layout/state assignments or a `RECHECK:` line carrying the revised trip as a JSON string. |
| `POST /api/deep-dive` | `trip`, `brief`, optional timezone-aware `departure` and `resume_token`. | JSON with `report`, numbered `sources`, `bullets`, and `simulated`. A timeout can return a continuation token in `X-Radar-Research-Resume`. |

Use a returned `snapshot` as `prev` on the next check. FastAPI also exposes [interactive API docs](http://localhost:8000/docs) locally.

## Safety and limits

- The POST routes share a best-effort per-IP limit of **5 requests per minute and 30 per hour** per process, configurable with `RATE_LIMIT_PER_MINUTE` and `RATE_LIMIT_PER_HOUR`. A limited request returns `429` with `Retry-After`.
- Disruptions require exact source URLs from successful tool results. Live Plan B needs a returned citation, and hazards and events are checked against their corresponding sources. Coverage gaps can affect the verdict.
- This is best-effort commute information. **Clear** means the available checks found no trip impact. Event end times, alternate routes, and slider results can involve estimates. Confirm the current schedule and safety guidance with the operator or agency before leaving.

## Project structure

| Path | Contents |
| --- | --- |
| [`api/index.py`](api/index.py) | FastAPI routes, SSE, rate limits, and local static file serving. |
| [`api/radar.py`](api/radar.py), [`api/weather.py`](api/weather.py) | Claude tool loop, Tavily retrieval, source validation, and NWS weather. |
| [`api/brief_ui.py`](api/brief_ui.py), [`api/deep_dive.py`](api/deep_dive.py) | OpenUI Lang generation and Tavily Research. |
| [`public/`](public/) | Static browser app, maps, motion, and share card. |
| [`tests/`](tests/) | Tests for the brief, endpoints, weather, and departure behavior. |
| [`docs/build-log/`](docs/build-log/) | AI build prompts and notes from the hackathon. |

## Credits and license

Built by Frank Zhu with Claude, Tavily, and OpenUI Lang. Weather data comes from the National Weather Service. [NWS API](https://www.weather.gov/documentation/services-web-api)

The ferry photograph is by Tobias Eigen, cropped and resized for Rainier. [Original photo](https://commons.wikimedia.org/wiki/File:Ferry_Wenatchee_enroute_to_Bainbridge_Island_WA.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)

**License** · The repository currently has no software license file. The photograph is licensed separately as credited above.
