# Round 2: official SDKs + Claude tool use (~20 min)

Keep everything that works (UI, monitor diff, fake mode, caching, tests). Change the engine:

1. Use the official `anthropic` Python SDK (Anthropic client, messages.create) and `tavily-python` (TavilyClient) instead of raw httpx. Add both to requirements.txt. In this sandbox Tavily auth is injected on the wire, so if TAVILY_API_KEY is unset pass a placeholder key like "tvly-sandbox" (do not crash).
2. Make Claude actually drive Tavily with tool use (agent loop, max ~6 tool turns):
   - Tools: `check_official_sources` (Tavily extract on the fixed official pages list; returns content + which changed vs prev snapshot = Monitor), `search_local_news` (Tavily search with time_range, include_domains defaults to the local list), `extract_page` (Tavily extract arbitrary URLs Claude found).
   - Claude must call check_official_sources first, then search/extract as needed for the user's specific trip (e.g. Fauntleroy work, SR 520 closure, Ballard Bridge), then return the final JSON brief (same schema as now) via a `submit_brief` tool (forced structured output, no regex parsing).
   - Record a trace of tool calls (tool, args summary, result count, ms) and return it in the API response as `trace`; the UI shows it as a small collapsible "How Claude checked" timeline (nice for judges).
3. Fake mode (RADAR_FAKE_LLM=1) still works without the Anthropic key: runs check_official_sources + one search directly and builds the brief heuristically.
4. Update tests (mock the SDK clients) and README (mention tool-use loop, Search + Extract + Monitor + List).
5. Verify: pytest passes; uvicorn in fake mode returns live data; commit locally. Do not push or deploy.
6. Model: default `claude-haiku-5-5` (fast for live demo), overridable with env `RADAR_MODEL` (e.g. claude-sonnet-5-5). Project/app name is "Sound Check" (subtitle: Puget Sound commute radar); update UI title and README.
