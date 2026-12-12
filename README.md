# Rainier

**Is the mountain out for your commute?**

Live updates for Puget Sound ferries, bridges, roads, and transit.

Rainier checks a Seattle-area trip for ferry, bridge, road, rail, bus, and weather disruptions. Type a trip with a departure time or choose a route preset to get a clear, watch, or disrupted verdict, practical next steps, and source links. Built for Claude Community x Tavily Build Day in Seattle, in the **Ready for Anything** track.

## How it works

Rainier uses the official Anthropic and Tavily Python SDKs. Claude runs a tool-use loop of up to six turns, starting with the official pages and choosing follow-up searches or extractions based on the trip. The **How Claude checked** timeline shows each call, its arguments, result count, and elapsed time. [Claude tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview) · [Tavily Python SDK](https://docs.tavily.com/sdk/python/reference)

- **Extract** powers `check_official_sources`, which reads Washington State Ferries bulletins, Sound Transit service alerts, King County Metro advisories, and WSDOT news. Claude can use `extract_page` to read a URL returned by an earlier tool.
- **Search** powers `search_local_news`, which defaults to a week of results from regional agencies and local outlets. The server caches the results of matching Search and Extract calls in memory for 60 seconds per worker.
- **Monitor** compares fingerprints of extracted pages and sets of URLs for matching searches. The browser sends its previous snapshot from localStorage. A failed feed keeps its last successful fingerprint when rechecked. A new badge means the cited source changed since the prior check.
- **List** comes from Claude's structured `submit_brief` tool. The app checks citations against the tool results and shows which incidents affect your trip. The footer shows which feeds were available.
- **Weather and hazards** checks the departure-hour forecast and active alerts at known Puget Sound endpoints. One official-domain Tavily search adds reports such as wind closures, rail landslides, ice, and ferry fog delays. Claude uses these checks for the verdict and Plan B. NWS responses are cached for ten minutes per worker. [National Weather Service API](https://www.weather.gov/documentation/services-web-api)
- **Plan B** searches the past month of local agency and news results for an alternate route on Watch or Disrupted trips. The card shows the route, steps, and checked source links when an option is available. Demo mode offers rule-based alternatives for common trips.
- **Generative view** sends the checked brief and its citations to `POST /api/brief-ui`. Claude writes a card in OpenUI Lang, and the browser renders it as the server streams it. Demo mode streams a card from the same brief without a Claude key. The standard brief stays available if the generated card fails. [OpenUI renderer](https://www.openui.com/docs/openui-lang/renderer)

**Demo mode** builds the brief from local fixtures. Choose **Bainbridge → Seattle** to see a cancelled sailing, a Wind Advisory with 40 mph gusts, and the hazard area in Generative view.

## Run locally

Use Python 3.11 or later.

```sh
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

Edit `.env`, then export the values and start the server.

```sh
set -a
source .env
set +a
uvicorn api.index:app --port 8000
```

Open [http://localhost:8000](http://localhost:8000). To use the demo fixtures without API keys, start with `RADAR_FAKE_LLM=1 uvicorn api.index:app --port 8000`.

| Variable | Purpose |
| --- | --- |
| `TAVILY_API_KEY` | Tavily API key. Leave empty in a sandbox that injects Tavily authorization. |
| `ANTHROPIC_API_KEY` | Required for Claude brief generation. |
| `RADAR_MODEL` | Optional model override, for example `claude-sonnet-5-5`. Defaults to `claude-haiku-5-5`. |
| `RADAR_FAKE_LLM` | Set to `1` for the labeled demo mode. Defaults to real Claude. |

### API and tests

`GET /api/health` returns service and demo-mode status. `POST /api/radar` and its alias `POST /api/brief` accept a `trip` string and an optional `prev` snapshot.

```sh
curl http://localhost:8000/api/radar \
  -H 'Content-Type: application/json' \
  -d '{"trip":"Bainbridge -> downtown Seattle 7:55am ferry"}'
```

Send the returned `snapshot` as `prev` on the next request. The response includes `brief`, `sources`, `checked_at`, `snapshot`, `changed`, `first_check`, `demo_mode`, and `trace`. Each trace step contains `tool`, `args_summary`, `result_count`, and `ms`.

```sh
pip install pytest
pytest
```

The tests mock both SDK clients and exercise tool order, the turn limit, structured submission, citation checks, caching, partial failures, change detection, and the FastAPI endpoints.

## Deploy to Vercel

Import the repository as a Vercel project with **Other** as the framework preset and the repository root as the root directory. Set `TAVILY_API_KEY` and `ANTHROPIC_API_KEY` under Project Settings → Environment Variables. For a demo deployment, set `RADAR_FAKE_LLM=1` in place of the Anthropic key. Deploy through the dashboard or run `vercel --prod` from a linked project. [Vercel Python runtime](https://vercel.com/docs/functions/runtimes/python)

The included [Vercel configuration](./vercel.json) builds `api/index.py` as a Python function, routes `/api/*` to FastAPI, and serves `public/` as static files without a frontend build step.

Ferry photograph by Tobias Eigen, resized and cropped for display. [Original photo](https://commons.wikimedia.org/wiki/File:Ferry_Wenatchee_enroute_to_Bainbridge_Island_WA.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
