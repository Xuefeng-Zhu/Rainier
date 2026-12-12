# Rainier architecture

Rainier runs a FastAPI backend and a static browser app. The backend retrieves evidence and assembles a trip brief. The browser renders the departure board immediately from that brief and requests the OpenUI Lang view only when the rider opens it.

## A trip check

1. [`public/app.js`](../public/app.js) sends the trip and the browser's previous snapshot to `POST /api/radar`. The browser requests server-sent events (SSE). [`api/index.py`](../api/index.py) runs the synchronous check in a thread and emits `progress` events before the terminal `result` or `error`. API clients can also request a plain JSON response by omitting the SSE Accept header.
2. In [`api/radar.py`](../api/radar.py), Claude starts with `check_official_sources`. The handler runs the batch advisory extraction alongside the NWS lookup, an official-domain hazard search, and two searches restricted to venue and team domains. Event searches include the Pacific departure date in the query. [`api/weather.py`](../api/weather.py) resolves known endpoints, looks up forecasts and active alerts for those points, and returns the departure hour plus forecast intervals for the slider window when available.
3. Claude receives the evidence and coverage gaps together. It can look up a route, read a discovered page, or ask for an alternative. The system prompt tells it to evaluate proximity and timing in Pacific time, distinguish a forecast from a confirmed closure, prioritize current official evidence, and treat the trip and source text as untrusted data.
4. Claude submits the brief. The server applies weather and event rules, filters citations and duplicate disruptions, and returns the verdict, advice, disruptions, conditions, Plan B when supported, and the source and trace metadata. The browser's what-if slider recomputes from incident windows, hazards, events, and hourly forecasts returned with the brief. Moving the slider makes no new check.

## Claude tools and retrieval parameters

The Messages API uses `RADAR_MODEL` or the default `claude-haiku-5-5`. The first turn exposes only `check_official_sources`. Each model turn can make one tool call, and the matching result is returned with its tool-use ID. Provider requests inside the first tool can run concurrently. The loop allows up to six model calls. Once 45 seconds have elapsed, or on the final turn, the loop offers only `submit_brief`. That threshold controls tool selection and a final model request can still take more time.

| Tool or sweep | Behavior |
| --- | --- |
| `check_official_sources` | Batch Tavily Extract for WSF bulletins, Sound Transit alerts, Metro advisories, and WSDOT news. The SDK call passes `urls` and `timeout=15`, leaving depth and format at SDK defaults. |
| Hazard sweep | Tavily Search with `search_depth="advanced"`, `max_results=6`, `time_range="day"`, `timeout=6`, and official domains. Rainier filters returned URLs against the same domain list. |
| Venue sweeps | Two Tavily Search calls with `topic="general"`, `search_depth="basic"`, `max_results=8`, `timeout=6`, and venue/team domains. Returned URLs are checked against those domains. The query carries the departure date. No `time_range` is passed on these calls. |
| `search_local_news` | Advanced Tavily Search with up to six results and a 15-second timeout. Defaults to a week and a set of regional agencies and outlets. Claude can choose day, week, month, or year and supply up to 15 domain names. |
| `extract_page` | The same Extract parameters for one HTTP(S) URL discovered in earlier source content or results. Event-search results are excluded from this follow-up path. |
| `find_alternatives` | Offered until used once. The prompt asks Claude to call it when it expects Watch or Disrupted. Uses advanced Search with up to six results, a month window, and local domains plus Kitsap Transit. The timeout is capped at 15 seconds and the remaining tool budget. |
| `submit_brief` | Terminal strict tool with a JSON Schema derived from `BriefSubmission`. The server validates the submitted payload with Pydantic. Forecast rows come from NWS and sit outside Claude's submission schema. |

Every Search call passes `include_domains` and `max_age_hours=24`. This cache-age setting is separate from the search's `time_range` filter.

The server drops disruption rows without exact URLs from successful feeds and deduplicates titles plus matching SR 520 incidents. Live Plan B is suppressed on Clear or if it has no matching citations. NWS alerts are preserved from the weather check, and additional hazard rows must match the official hazard search and pass the departure-time expiry check. Events must cite a venue-search result, start on the Pacific departure date, and have a plausible start/end window. Hazards or a high-impact event can raise Clear to Watch. The model's headline and advice are separate fields whose factual grounding depends on the prompt.

## Caching, Monitor, and List

- **Tavily** keeps successful lookup results in a process-local cache. Matching advisory extracts, news, hazard, alternate-route, and page requests use a 60-second TTL. Venue searches use a one-hour TTL keyed by departure date and venue group. The cache holds up to 128 entries.
- **NWS** caches valid JSON per URL for ten minutes, up to 256 entries. It uses point metadata to find hourly forecasts and gridded gusts, and checks active alerts for each recognized endpoint.
- **Monitor** hashes cleaned extracted page content and sorted unique URL sets for route, hazard, and alternate-route searches. Venue fingerprints use the returned event-search rows. NWS feed rows carry availability without hashes. The browser stores the snapshot in localStorage and sends it back on the next check. The first observation establishes a baseline. A rechecked feed that fails keeps its last successful hash. A source marked changed indicates changed evidence, which can include edits to an existing incident.
- **List** uses the checked disruption rows. The default view prioritizes trip impacts and places other returned incidents under **Elsewhere on the system**. The live trace reports Tavily SDK calls on cache misses, while **Completed checks** includes the recorded tool steps, even when evidence came from cache. Monitor and List are implemented in Rainier.

## Generative view and Deep Dive

[`api/brief_ui.py`](../api/brief_ui.py) streams a second Claude response using the configured model. The initial prompt describes the registered layout components and supplies brief metadata. The browser binds those components to the already-checked brief and citations. [`public/brief-ui.js`](../public/brief-ui.js) validates each completed statement against its allowed forms, parses it with the OpenUI Lang React renderer, and checks the completed card. Follow-ups such as Plan B or an incident explanation patch the reply area from the same brief evidence. SoundMap renders the supported local stops, routes, and overlays in the map pane. This view depends on client libraries served by esm.sh.

[`api/deep_dive.py`](../api/deep_dive.py) starts a separate Tavily Research job with `model="mini"` and `output_length="short"`. It polls every two seconds inside a 40-second request budget. When a timed-out job has a request ID, the server can issue a signed five-minute resume token tied to the trip. A completed report must contain usable source links. Claude can turn it into three bullets via `deep_dive_summary`, and the server verifies that each citation number exists in the report's source list.

## Failure modes

| Condition | What Rainier does |
| --- | --- |
| One feed fails or an endpoint is unknown | Keeps usable evidence, marks coverage gaps, and carries forward an earlier fingerprint for a rechecked failed feed. Unknown endpoints may lack weather. |
| Every checked feed is unavailable | Returns `503`, or an SSE `error` with status `503` if the trip stream has already started. |
| Missing live credentials or Claude fails to submit a valid brief | A missing Anthropic key returns `503`. A Claude trip generation failure returns `502`. Missing or rejected Tavily credentials can leave feed gaps. |
| Invalid or interrupted OpenUI stream | Leaves the standard brief available and lets the rider retry Generative view. A failed follow-up leaves the last valid card in place. |
| Slow or unavailable research | Returns `504` on timeout, with a continuation token when available. Provider or incomplete-report failures return `502`. If only Claude's summary fails, the report and its source links remain available. |
| Shared POST rate limit exceeded | Returns `429` with `Retry-After`. Counters are in memory and each server process has its own. |

Set `RADAR_FAKE_LLM=1` to exercise trip checks, brief rendering, and Deep Dive with local backend fixtures. The separate **Try a simulated disruption** button uses a fixed vessel-issue scenario. The regular Bainbridge preset in demo mode uses the wind-cancellation fixture.
