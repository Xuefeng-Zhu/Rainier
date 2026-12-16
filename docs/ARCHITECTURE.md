# Rainier architecture

Rainier runs a FastAPI backend and a static browser app. The backend retrieves evidence and assembles a trip brief. The browser renders the departure board immediately from that brief and requests the OpenUI Lang view only when the rider opens it.

## A trip check

1. [`public/app.js`](../public/app.js) sends the trip and the browser's previous snapshot to `POST /api/radar`. The browser requests server-sent events (SSE). [`api/index.py`](../api/index.py) runs the synchronous check in a thread and emits `progress` events before the terminal `result` or `error`. API clients can also request a plain JSON response by omitting the SSE Accept header.
2. In [`api/radar.py`](../api/radar.py), Rainier starts Monid’s advisory batch, hazard search, local news, and one venue search alongside the NWS lookup. The venue query uses the Pacific departure date and any of the four tracked venues named in the trip. Claude’s first tool, `check_official_sources`, gathers those results. [`api/weather.py`](../api/weather.py) resolves known endpoints, looks up forecasts and active alerts for those points, and returns the departure hour plus forecast intervals for the slider window when available.
3. Claude receives the evidence and coverage gaps together. It can look up a route, read a discovered page, or ask for an alternative. The system prompt tells it to evaluate proximity and timing in Pacific time, distinguish a forecast from a confirmed closure, prioritize current official evidence, and treat the trip and source text as untrusted data.
4. Claude submits the brief. The server applies weather and event rules, filters citations and duplicate disruptions, and returns the verdict, advice, disruptions, conditions, Plan B when supported, and the source and trace metadata. The browser's what-if slider recomputes from incident windows, hazards, events, and hourly forecasts returned with the brief. Moving the slider makes no new check.

## Claude tools and retrieval parameters

The Messages API uses `RADAR_MODEL` or the default `claude-haiku-5-5`. The first turn exposes only `check_official_sources`. Each model turn can make one tool call, and the matching result is returned with its tool-use ID. The loop allows up to twelve model calls. After 92 seconds or on the final turn, the app offers only `submit_brief`. The trip budget is 110 seconds within Vercel’s configured 120-second limit.

| Tool or sweep | Behavior |
| --- | --- |
| `check_official_sources` | TinyFish `/free/fetch` batches the four advisory pages. The first tool also returns NWS weather and the three search results below. |
| Hazard sweep | TinyFish `/free/search` asks for the last day of results and filters returned URLs against official domains. |
| Venue search | SerpApi `/google/events` runs once for the venue scope and departure date. The app allows up to 72 seconds for this lookup. |
| `search_local_news` | Crawl4AI `/google/news` looks up recent articles. Claude can choose day, week, month, or year and supply up to 15 domains for result filtering. |
| `extract_page` | TinyFish `/free/fetch` reads a public URL from an earlier result. |
| `find_alternatives` | Offers a TinyFish search once per check for possible alternatives on the route. |
| `monid_discover`, `monid_inspect`, `monid_run` | Claude can inspect and run further Monid endpoints under the same attempt and USD caps as the fixed lookups. |
| `submit_brief` | The server validates Claude’s structured payload with Pydantic. NWS fills in forecasts. |

Monid can return a synchronous result or an asynchronous run ID. The client polls with backoff and streams progress while the run is pending. The trace records settled charges and discloses unresolved possible charges separately.

The server drops disruption rows without exact URLs from successful feeds and deduplicates titles plus matching SR 520 incidents. Live Plan B is suppressed on Clear or if it has no matching citations. NWS alerts are preserved from the weather check, and additional hazard rows must match the official hazard search and pass the departure-time expiry check. Events must cite a venue-search result, start on the Pacific departure date, and have a plausible start/end window. Hazards or a high-impact event can raise Clear to Watch. The model's headline and advice are separate fields whose factual grounding depends on the prompt.

## Caching, Monitor, and List

- **Monid** caches discovery, inspection, and successful results for ten minutes. The cache is process-local and scoped to the API key. Identical concurrent runs share the same upstream request. Venue results are keyed by search venue and Pacific departure date.
- **NWS** caches valid JSON per URL for ten minutes, up to 256 entries. It uses point metadata to find hourly forecasts and gridded gusts, and checks active alerts for each recognized endpoint.
- **Monitor** hashes cleaned extracted page content and sorted unique URL sets for route, hazard, and alternate-route searches. Venue fingerprints use the returned event-search rows. NWS feed rows carry availability without hashes. The browser stores the snapshot in localStorage and sends it back on the next check. The first observation establishes a baseline. A rechecked feed that fails keeps its last successful hash. A source marked changed indicates changed evidence, which can include edits to an existing incident.
- **List** uses the checked disruption rows. The default view prioritizes trip impacts and places other returned incidents under **Elsewhere on the system**. The live trace reports tool progress, and OpenUI lists Monid calls, including cache hits. **Completed checks** reports timings, result counts, and source changes. Monitor and List are implemented in Rainier.

## Generative view and Deep Dive

[`api/brief_ui.py`](../api/brief_ui.py) streams a second Claude response using the configured model. The initial prompt describes the registered layout components and supplies brief metadata. The browser binds those components to the already-checked brief and citations. [`public/brief-ui.js`](../public/brief-ui.js) validates each completed statement against its allowed forms, parses it with the OpenUI Lang React renderer, and checks the completed card. Follow-ups such as Plan B or an incident explanation patch the reply area from the same brief evidence. SoundMap renders the supported local stops, routes, and overlays in the map pane. This view depends on client libraries served by esm.sh.

[`api/deep_dive.py`](../api/deep_dive.py) runs three parallel Monid searches for operator updates, weather and venue impacts, and route options. It fetches selected source pages in a batch and gives the excerpts to Claude. The server verifies that each bullet cites a number in the evidence list.

## Failure modes

| Condition | What Rainier does |
| --- | --- |
| One feed fails or an endpoint is unknown | Keeps usable evidence, marks coverage gaps, and carries forward an earlier fingerprint for a rechecked failed feed. Unknown endpoints may lack weather. |
| Every checked feed is unavailable | Returns `503`, or an SSE `error` with status `503` if the trip stream has already started. |
| Missing live credentials or Claude fails to submit a valid brief | A missing Anthropic or Monid key returns `503`. A Claude trip generation failure returns `502`. |
| Invalid or interrupted OpenUI stream | Leaves the standard brief available and lets the rider retry Generative view. A failed follow-up leaves the last valid card in place. |
| Slow or unavailable research | If no search returns citations, Deep Dive returns `502`. If Claude’s summary fails, the evidence and its source links remain available. |
| Shared POST rate limit exceeded | Returns `429` with `Retry-After`. Counters are in memory and each server process has its own. |

Set `RADAR_FAKE_LLM=1` to exercise trip checks, brief rendering, and Deep Dive with local backend fixtures. The separate **Try a simulated disruption** button uses a fixed vessel-issue scenario. The regular Bainbridge preset in demo mode uses the wind-cancellation fixture.
