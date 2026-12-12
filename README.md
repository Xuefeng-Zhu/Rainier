# Seattle Ferry & Bridge Radar

Seattle Ferry & Bridge Radar checks a Seattle-area trip for ferry, bridge, road, rail, bus, and weather disruptions. Type a trip with a departure time or choose a route preset to get a clear, watch, or disrupted verdict, practical next steps, and source links. Built for Claude Community x Tavily Build Day in Seattle, in the **Ready for Anything** track.

## How it works

- **Tavily Extract** reads Washington State Ferries bulletins, Sound Transit service alerts, King County Metro advisories, and WSDOT news.
- **Tavily Search** runs week-long road, bridge, and weather searches across regional agencies and local news outlets. The server caches Extract and Search results in memory for 60 seconds per worker.
- **Monitor** compares fingerprints of extracted pages and sets of Search result URLs. The browser sends its previous snapshot from localStorage. A failed feed keeps its last successful fingerprint. A new badge means the cited source changed since the prior check.
- **List** uses the [Claude Messages API](https://platform.claude.com/docs/en/api/messages/create) and `claude-sonnet-5-5` to assemble a deduplicated, cited list of disruptions. Results show which incidents affect your trip and which are elsewhere in Seattle. The footer shows which feeds were available.

**Demo mode** uses the same live Tavily feeds. It builds a rule-based brief from extracted alert headings and recognizes common ferry route abbreviations. It always uses Watch because it cannot determine a clear route or reliably match a departure time.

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

Open [http://localhost:8000](http://localhost:8000). For a live-feed demo without an Anthropic key, start with `RADAR_FAKE_LLM=1 uvicorn api.index:app --port 8000`.

| Variable | Purpose |
| --- | --- |
| `TAVILY_API_KEY` | Tavily API key. Leave empty in a sandbox that injects Tavily authorization. |
| `ANTHROPIC_API_KEY` | Required for Claude brief generation. |
| `CLAUDE_MODEL` | Optional Claude model override. Defaults to `claude-sonnet-5-5`. |
| `RADAR_FAKE_LLM` | Set to `1` for the labeled demo mode. Defaults to real Claude. |

### API and tests

`GET /api/health` returns service and demo-mode status. `POST /api/radar` accepts a `trip` string and an optional `prev` snapshot.

```sh
curl http://localhost:8000/api/radar \
  -H 'Content-Type: application/json' \
  -d '{"trip":"Bainbridge -> downtown Seattle 7:55am ferry"}'
```

Send the returned `snapshot` as `prev` on the next request. The response includes `brief`, `sources`, `checked_at`, `snapshot`, `changed`, `first_check`, and `demo_mode`.

```sh
pip install pytest
pytest
```

The tests mock both provider APIs and exercise caching, partial failures, change detection, Claude JSON parsing, and the FastAPI endpoints.

## Deploy to Vercel

Import the repository as a Vercel project with **Other** as the framework preset and the repository root as the root directory. Set `TAVILY_API_KEY` and `ANTHROPIC_API_KEY` under Project Settings → Environment Variables. For a demo deployment, set `RADAR_FAKE_LLM=1` in place of the Anthropic key. Deploy through the dashboard or run `vercel --prod` from a linked project. [Vercel Python runtime](https://vercel.com/docs/functions/runtimes/python)

The included [Vercel configuration](./vercel.json) builds `api/index.py` as a Python function, routes `/api/*` to FastAPI, and serves `public/` as static files without a frontend build step.

Ferry photograph by Tobias Eigen, resized and cropped for display. [Original photo](https://commons.wikimedia.org/wiki/File:Ferry_Wenatchee_enroute_to_Bainbridge_Island_WA.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
