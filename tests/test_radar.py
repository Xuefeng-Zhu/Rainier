import importlib
import json
from unittest.mock import AsyncMock, MagicMock

from anthropic.types import TextBlock, ThinkingBlock, ToolUseBlock
import pytest
from fastapi.testclient import TestClient

from api.brief_ui import FollowUp, fake_document, layout_input
from api.index import app
from api import brief_ui, monid, weather

core = importlib.import_module("api.radar")
research = importlib.import_module("api.deep_dive")


@pytest.fixture(autouse=True)
def _no_rate_limit(monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_DISABLED", "1")
WSF_URL = core.SOURCES[0]["url"]
TRIP = "Bainbridge → downtown Seattle 7:55am ferry"
BULLETIN = """## Travel Alert Bulletins

#### [Last Updated: Saturday, December 12, 2026 08:20 AM]

### Sea/BI - One sailing cancelled

The 7:55 a.m. sailing is cancelled due to a vessel issue.

#### [Last Updated: Saturday, December 12, 2026 08:22 AM]

### Sea/Brem - Delays at Colman Dock

An unrelated Seattle–Bremerton departure is running late.
"""
ITEM = {
    "mode": "ferry",
    "title": "One sailing cancelled",
    "where": "Bainbridge Island",
    "when": "7:55 a.m.",
    "severity": "major",
    "affects_user": True,
    "summary": "The 7:55 a.m. sailing is cancelled.",
    "alternative": "Check the next scheduled sailing.",
    "source_url": WSF_URL,
    "source_id": "wsf",
}
CLAUDE_BRIEF = {
    "headline": "Take a later ferry from Bainbridge.",
    "status": "disrupted",
    "advice": ["Check the next scheduled sailing."],
    "disruptions": [ITEM],
}


NEWS_URL = "https://wsdot.wa.gov/news/520-closure"
NEWS_RESULT = {"url": NEWS_URL, "title": "SR 520 bridge closed this weekend",
               "content": "The bridge is closed from Friday night to Monday morning."}
ALTERNATIVE_RESULT = {"url": "https://wsdot.wa.gov/kingston-edmonds", "title": "Kingston to Edmonds",
                      "content": "Check the schedule for the Kingston–Edmonds vehicle ferry."}
PLAN_B = {
    "route": "Kingston–Edmonds ferry",
    "why": "It bypasses the cancelled Bainbridge sailing.",
    "leave_by": None,
    "steps": ["Check the schedule.", "Go to the Kingston terminal."],
    "citations": [ALTERNATIVE_RESULT["url"]],
}


@pytest.fixture(autouse=True)
def reset_config(monkeypatch):
    monkeypatch.setattr(core, "_feed_cache", {})
    for name in ("TAVILY_API_KEY", "ANTHROPIC_API_KEY", "RADAR_FAKE_LLM", "RADAR_MODEL",
                 "MONID_API_KEY", "MONID_MAX_RUN_USD", "MONID_MAX_RUNS_PER_CHECK", "RADAR_FAKE_MONID"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def sdk(monkeypatch):
    state = {"bulletin": BULLETIN, "extract_fails": False, "search_fails": False, "news": [],
             "alternatives": [], "hazards": [], "events": {}}
    tavily = MagicMock()
    claude = MagicMock()
    tavily_client = MagicMock()
    anthropic_client = MagicMock()
    tavily_client.return_value.__enter__.return_value = tavily
    anthropic_client.return_value.__enter__.return_value = claude

    def extract(*, urls, timeout):
        if state["extract_fails"]:
            raise core.tavily_errors.TimeoutError(timeout)
        if urls == [NEWS_URL]:
            return {"results": [{"url": NEWS_URL, "raw_content": NEWS_RESULT["content"]}]}
        assert urls == [source["url"] for source in core.SOURCES]
        return {"results": [{"url": WSF_URL, "raw_content": state["bulletin"]}],
                "failed_results": [{"url": core.SOURCES[1]["url"]}]}

    def search(**kwargs):
        if state["search_fails"]:
            raise core.tavily_errors.ForbiddenError("Unavailable")
        if kwargs.get("topic") == "general":
            results = state["events"].get(kwargs["include_domains"][0], [])
            if isinstance(results, Exception):
                raise results
            return {"results": results}
        if kwargs["include_domains"] == list(weather.HAZARD_DOMAINS):
            return {"results": state["hazards"]}
        return {"results": state["alternatives"] if kwargs["time_range"] == "month" else state["news"]}

    tavily.extract.side_effect = extract
    tavily.search.side_effect = search
    monkeypatch.setattr(core, "TavilyClient", tavily_client)
    monkeypatch.setattr(core, "DemoTravelClient", lambda _: tavily)
    monkeypatch.setattr(core.anthropic, "Anthropic", anthropic_client)
    monkeypatch.setattr(weather, "_cache", {})
    monkeypatch.setattr(weather.requests, "get", MagicMock(side_effect=weather.requests.Timeout))
    return state, tavily, claude


def tool_call(name, args, call_id):
    response = MagicMock()
    response.content = [ToolUseBlock(type="tool_use", id=call_id, name=name, input=args)]
    return response


def test_radar_stream_marks_real_tool_calls_and_uses_returned_sources(monkeypatch, sdk):
    state, tavily, claude = sdk
    state["news"] = [NEWS_RESULT]
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    calls = [
        tool_call("check_official_sources", {}, "official"),
        tool_call("search_local_news", {"query": "SR 520 closure"}, "search"),
        tool_call("extract_page", {"url": NEWS_URL}, "extract"),
        tool_call("submit_brief", CLAUDE_BRIEF, "submit"),
    ]
    claude.messages.create.side_effect = calls * 2

    def read_events(client):
        with client.stream("POST", "/api/radar", json={"trip": TRIP},
                           headers={"Accept": "text/event-stream"}) as response:
            assert response.headers["content-type"].startswith("text/event-stream")
            return [(event.removeprefix("event: "), json.loads(data.removeprefix("data: ")))
                    for frame in response.read().decode().strip().split("\n\n")
                    for event, data in [frame.splitlines()]]

    with TestClient(app) as client:
        events = read_events(client)
        cached = read_events(client)

    assert events[-1][0] == "result"
    result = events[-1][1]
    assert result["tavily_capabilities"] == ["Search", "Extract", "Monitor", "List"]
    progress = [data for event, data in events if event == "progress"]
    assert [step["context"] for step in progress if step["tool"] == "claude tool_use"] == [
        "check_official_sources", "search_local_news", "extract_page", "submit_brief",
    ]
    assert progress[0]["tool"] == "claude tool_use"
    assert progress[-1]["context"] == "submit_brief"
    assert sum(step["tool"] == "tavily.extract" for step in progress) == tavily.extract.call_count == 2
    searches = [step for step in progress if step["tool"] == "tavily.search"]
    assert len(searches) == tavily.search.call_count == 2 + len(core.EVENT_SEARCHES)
    assert sum(step["context"].startswith("Seattle major home games") for step in searches) == len(core.EVENT_SEARCHES)
    source_ids = {item["id"] for item in result["sources"]}
    returned = [source for step in progress for source in step["sources"]]
    assert {source["url"] for source in returned} == {WSF_URL, NEWS_URL}
    assert all(source["source_id"] in source_ids for source in returned)
    assert any(source["title"] == NEWS_RESULT["title"] for source in returned)
    assert [step["tool"] for event, step in cached if event == "progress"] == ["claude tool_use"] * 4
    assert cached[-1][1]["tavily_capabilities"] == ["Monitor", "List"]


def test_monitor_uses_last_successful_fingerprint():
    feeds = [{"id": "wsf", "hash": "new"}, {"id": "metro", "hash": None},
             {"id": "roads", "hash": "now-tracked"}, {"id": "bridges", "hash": "same"}]
    assert core.monitor(feeds, {}) == ({"wsf": "new", "roads": "now-tracked", "bridges": "same"}, [])
    previous = {"wsf": "old", "metro": "prior", "bridges": "same"}
    snapshot, changed = core.monitor(feeds, previous)
    assert snapshot == {"wsf": "new", "metro": "prior", "roads": "now-tracked", "bridges": "same"}
    assert changed == ["wsf"]


def test_demo_endpoint_caches_and_reports_monitor_changes(monkeypatch, sdk):
    state, tavily, claude = sdk
    state["news"] = [NEWS_RESULT]
    now = [10]
    monkeypatch.setattr(core, "monotonic", lambda: now[0])
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")

    with TestClient(app) as client:
        assert client.get("/api/health").json() == {"ok": True, "demo_mode": True, "demo_trip": core.DEMO_TRIP}
        homepage = client.get("/").text
        assert "<title>Rainier · Puget Sound commute radar</title>" in homepage
        assert '<meta property="og:title" content="Rainier">' in homepage
        assert client.post("/api/radar", json={"trip": " "}).status_code == 422

        response = client.post("/api/radar", json={"trip": TRIP})
        assert response.status_code == 200
        first = response.json()
        assert set(first) == {
            "brief", "checked_at", "snapshot", "changed", "first_check", "demo_mode", "sources", "trace",
            "monitor", "tavily_capabilities",
        }
        assert first["first_check"] and first["demo_mode"]
        assert first["checked_at"]
        assert first["changed"] == []
        assert first["monitor"]["changed_count"] == 0
        assert {row["id"]: row["status"] for row in first["monitor"]["sources"]}["wsf"] == "baseline"
        plan = first["brief"]["plan_b"]
        assert first["brief"]["status"] == "watch"
        assert plan["route"] == "Kingston–Edmonds ferry"
        assert 1 <= len(plan["steps"]) <= 4
        assert plan["citations"] == [WSF_URL]
        relevant, elsewhere, news = first["brief"]["disruptions"]
        assert relevant["affects_user"] and relevant["source_url"] == WSF_URL
        assert relevant["source_id"] == "wsf" and not relevant["changed"]
        assert not elsewhere["affects_user"]
        assert news["source_url"] == NEWS_URL
        assert [row["tool"] for row in first["trace"]] == ["check_official_sources", "search_local_news"]
        assert [row["ok"] for row in first["sources"]] == [True, False, False, False, True]
        assert tavily.extract.call_count == tavily.search.call_count == 1
        assert tavily.search.call_args.kwargs["time_range"] == "week"
        assert tavily.search.call_args.kwargs["max_age_hours"] == 24
        assert tavily.search.call_args.kwargs["include_domains"] == list(core.LOCAL_DOMAINS)

        state["bulletin"] = BULLETIN.replace("vessel issue", "crew shortage")
        second = client.post("/api/radar", json={"trip": TRIP, "prev": first["snapshot"]}).json()
        assert not second["first_check"]
        assert second["snapshot"] == first["snapshot"]
        assert second["changed"] == []
        assert tavily.extract.call_count == tavily.search.call_count == 1

        now[0] += 61
        third = client.post("/api/radar", json={"trip": TRIP, "prev": second["snapshot"]}).json()
        assert third["changed"] == ["wsf"]
        assert third["monitor"]["changed_count"] == 1
        statuses = {row["id"]: row["status"] for row in third["monitor"]["sources"]}
        assert statuses["wsf"] == "changed"
        assert statuses["metro"] == "unavailable"
        assert statuses[third["sources"][-1]["id"]] == "unchanged"
        assert third["brief"]["disruptions"][0]["changed"] is True
        assert "crew shortage" in third["brief"]["disruptions"][0]["summary"]
        assert tavily.extract.call_count == tavily.search.call_count == 2

    core.TavilyClient.assert_not_called()
    claude.messages.create.assert_not_called()


def test_tavily_list_deduplicates_sr_520_across_sources():
    official = {**ITEM, "mode": "road", "title": "SR 520 - Reduced lanes for maintenance",
                "where": "SR 520", "when": "See source for timing"}
    news = {**official, "mode": "bridge", "title": "520 bridge lanes reduced for construction",
            "source_id": "news", "source_url": NEWS_URL}
    full_closure = {**news, "title": "State Route 520 bridge closed"}
    separate_work = {**news, "title": "Eastbound SR 520 lane restrictions"}
    brief = core.Brief.model_validate({**CLAUDE_BRIEF, "disruptions": [
        official, news, full_closure, separate_work, ITEM,
    ]})

    rows = core.cited_disruptions(brief, {WSF_URL: ["wsf"], NEWS_URL: ["news"]}, ["news"])

    assert [row["title"] for row in rows] == [
        official["title"], full_closure["title"], separate_work["title"], ITEM["title"],
    ]
    assert rows[0]["source_url"] == WSF_URL
    assert rows[1]["changed"]


def test_deep_dive_fake_mode_uses_no_providers(monkeypatch):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    tavily = MagicMock(side_effect=AssertionError("unexpected Tavily request"))
    claude = MagicMock(side_effect=AssertionError("unexpected Anthropic request"))
    monkeypatch.setattr(research, "TavilyClient", tavily)
    monkeypatch.setattr(research.anthropic, "AsyncAnthropic", claude)
    with TestClient(app) as client:
        response = client.post("/api/deep-dive", json={"trip": TRIP, "brief": CLAUDE_BRIEF})

    assert response.status_code == 200
    data = response.json()
    assert data["simulated"] and data["report"]
    assert len(data["bullets"]) == 3
    assert [bullet["citations"] for bullet in data["bullets"]] == [[source["number"]] for source in data["sources"]]
    tavily.assert_not_called()
    claude.assert_not_called()


def test_deep_dive_polls_tavily_and_validates_claude_citations(monkeypatch):
    monkeypatch.setenv("TAVILY_API_KEY", "tavily-test")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    monkeypatch.setenv("RADAR_MODEL", "claude-test-model")
    monkeypatch.setattr(research, "POLL_SECONDS", 0)
    tavily = MagicMock()
    monkeypatch.setattr(research, "TavilyClient", tavily)
    sdk_client = tavily.return_value.__enter__.return_value
    sdk_client.research.return_value = {"request_id": "test", "status": "pending"}
    sdk_client.get_research.side_effect = [
        {"status": "in_progress"},
        {"status": "completed", "content": "Check the sailing [1].", "sources": [{"url": WSF_URL}]},
    ]
    claude = MagicMock()
    monkeypatch.setattr(research.anthropic, "AsyncAnthropic", claude)
    messages = claude.return_value.__aenter__.return_value.messages
    bullets = [{"text": "Check the sailing.", "citations": [1]}] * 3
    messages.create = AsyncMock(return_value=tool_call("deep_dive_summary", {"bullets": bullets}, "summary"))

    with TestClient(app) as client:
        response = client.post("/api/deep-dive", json={
            "trip": TRIP, "brief": CLAUDE_BRIEF, "departure": "2026-12-12T07:55:00-08:00",
        })

    assert response.status_code == 200
    data = response.json()
    assert data["report"] == "Check the sailing [1]." and data["bullets"] == bullets
    assert data["sources"][0]["url"] == WSF_URL and not data["simulated"]
    request = sdk_client.research.call_args.kwargs
    assert request["model"] == "mini"
    assert all(text in request["input"] for text in [TRIP, ITEM["title"], "2026-12-12"])
    assert [call.args for call in sdk_client.get_research.call_args_list] == [("test",), ("test",)]
    assert messages.create.call_args.kwargs["model"] == "claude-test-model"

    bullets[0] = {"text": "Unverified claim.", "citations": [2]}
    messages.create.return_value = tool_call("deep_dive_summary", {"bullets": bullets}, "bad-summary")
    sdk_client.get_research.side_effect = None
    sdk_client.get_research.return_value = {
        "status": "completed", "content": data["report"], "sources": [{"url": WSF_URL}],
    }
    with TestClient(app) as client:
        fallback = client.post("/api/deep-dive", json={"trip": TRIP, "brief": CLAUDE_BRIEF}).json()
    assert fallback["report"] == data["report"] and fallback["bullets"] == []


def test_deep_dive_times_out_gracefully(monkeypatch):
    monkeypatch.setenv("TAVILY_API_KEY", "tavily-test")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    tavily = MagicMock()
    monkeypatch.setattr(research, "TavilyClient", tavily)
    monkeypatch.setattr(research, "BUDGET_SECONDS", 0.1)
    sdk_client = tavily.return_value.__enter__.return_value
    sdk_client.research.return_value = {"request_id": "test", "status": "pending"}
    with TestClient(app) as client:
        response = client.post("/api/deep-dive", json={"trip": TRIP, "brief": CLAUDE_BRIEF})
        assert response.status_code == 504
        assert "taking longer" in response.json()["detail"]
        token = response.headers["X-Radar-Research-Resume"]
        tampered = client.post("/api/deep-dive", json={
            "trip": TRIP + " tomorrow", "brief": CLAUDE_BRIEF, "resume_token": token,
        })
        assert tampered.status_code == 422

        sdk_client.get_research.return_value = {
            "status": "completed", "content": "Check the sailing [1].", "sources": [{"url": WSF_URL}],
        }
        monkeypatch.setattr(research, "summarize", AsyncMock(return_value=[]))
        resumed = client.post("/api/deep-dive", json={
            "trip": TRIP, "brief": CLAUDE_BRIEF, "resume_token": token,
        })
        assert resumed.status_code == 200
        assert resumed.json()["report"] == "Check the sailing [1]."
    sdk_client.research.assert_called_once()
    sdk_client.get_research.assert_called_once_with("test")


def test_demo_clear_trip_has_no_plan_b(monkeypatch, sdk):
    _, tavily, claude = sdk
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    tavily.extract.side_effect = None
    tavily.extract.return_value = {
        "results": [{"url": source["url"], "raw_content": "## Travel updates"} for source in core.SOURCES],
    }
    with TestClient(app) as client:
        response = client.post("/api/radar", json={"trip": TRIP})
    assert response.status_code == 200
    assert response.json()["brief"]["status"] == "clear"
    assert response.json()["brief"]["plan_b"] is None
    claude.messages.create.assert_not_called()


@pytest.mark.parametrize(("trip", "route"), [
    ("Fauntleroy to Vashon", "Point Defiance–Tahlequah ferry"),
    ("Seattle to Bremerton", "Kitsap Transit Bremerton Fast Ferry"),
    ("Edmonds to Kingston", "Seattle–Bainbridge Island ferry"),
    ("Redmond to Seattle via SR 520", "Link 2 Line via I-90"),
])
def test_demo_alternatives_for_common_routes(monkeypatch, sdk, trip, route):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    plan = core.radar(trip)["brief"]["plan_b"]
    assert plan["route"] == route
    assert 1 <= len(plan["steps"]) <= 4
    assert plan["leave_by"] is None


def test_extract_failure_preserves_the_previous_hash(monkeypatch, sdk):
    state, _, _ = sdk
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    state["extract_fails"] = True
    with TestClient(app) as client:
        response = client.post("/api/radar", json={"trip": TRIP, "prev": {"wsf": "old"}})
        assert response.status_code == 200
        result = response.json()
        assert result["snapshot"]["wsf"] == "old"
        assert result["changed"] == []
        assert result["sources"][0]["ok"] is False
        assert result["brief"]["status"] == "watch"

        state["search_fails"] = True
        response = client.post("/api/radar", json={"trip": "A different route"})
        assert response.status_code == 503


def test_claude_drives_sdk_tools_and_checks_citations(monkeypatch, sdk):
    state, tavily, claude = sdk
    state["news"] = [NEWS_RESULT]
    state["alternatives"] = [ALTERNATIVE_RESULT, {"url": "javascript:alert(1)"}]
    monkeypatch.setenv("TAVILY_API_KEY", "tavily-test")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    news_item = {**ITEM, "title": NEWS_RESULT["title"], "mode": "bridge", "source_url": NEWS_URL,
                 "source_id": "untrusted-id"}
    steps = [
        tool_call("check_official_sources", {}, "official"),
        tool_call("search_local_news", {"query": "SR 520 closure", "time_range": "day",
                                       "include_domains": ["wsdot.wa.gov"]}, "search"),
        tool_call("extract_page", {"url": NEWS_URL}, "extract"),
        tool_call("find_alternatives", {"trip": TRIP, "problem": "7:55 sailing cancelled"}, "alternatives"),
        tool_call("submit_brief", {**CLAUDE_BRIEF, "disruptions": [
            ITEM, {**ITEM, "title": "one sailing cancelled!"},
            {**ITEM, "title": "Made up", "source_url": "https://example.org"}, news_item,
        ], "plan_b": {**PLAN_B, "citations": [
            "https://example.org", "javascript:alert(1)", *PLAN_B["citations"], *PLAN_B["citations"],
        ]}}, "submit"),
    ]
    steps[-2].content.insert(0, ThinkingBlock(type="thinking", thinking="reasoning", signature="signature"))
    history = []

    def create(**kwargs):
        history.append({**kwargs, "messages": list(kwargs["messages"])})
        return steps[len(history) - 1]

    claude.messages.create.side_effect = create
    with TestClient(app) as client:
        response = client.post("/api/radar", json={"trip": TRIP, "prev": {"wsf": "old"}})
    assert response.status_code == 200
    result = response.json()
    ferry, news = result["brief"]["disruptions"]
    assert ferry == {**ITEM, "changed": True}
    assert news["source_url"] == NEWS_URL and news["source_id"].startswith("news-")
    assert result["changed"] == ["wsf"]
    assert result["demo_mode"] is False
    assert result["brief"]["plan_b"] == PLAN_B
    assert [row["tool"] for row in result["trace"]] == [
        "check_official_sources", "check_weather", "search_hazards", "search_events", "search_events",
        "search_local_news", "extract_page",
        "find_alternatives", "submit_brief",
    ]
    assert all(row["args_summary"] and row["ms"] >= 0 for row in result["trace"])
    assert [row["result_count"] for row in result["trace"][5:7]] == [1, 1]
    assert tavily.extract.call_args.kwargs["urls"] == [NEWS_URL]
    hazard_search, news_search, alternative_search = [
        call.kwargs for call in tavily.search.call_args_list if call.kwargs.get("topic") != "general"
    ]
    assert hazard_search["time_range"] == "day"
    assert hazard_search["include_domains"] == list(weather.HAZARD_DOMAINS)
    assert news_search["query"] == "SR 520 closure"
    assert news_search["time_range"] == "day"
    assert news_search["include_domains"] == ["wsdot.wa.gov"]
    assert TRIP in alternative_search["query"] and "7:55 sailing cancelled" in alternative_search["query"]
    assert alternative_search["time_range"] == "month"
    assert alternative_search["include_domains"] == list(core.ALTERNATIVE_DOMAINS)
    core.TavilyClient.assert_called_once_with(api_key="tavily-test")
    assert core.anthropic.Anthropic.call_args.kwargs["api_key"] == "claude-test"

    assert history[0]["model"] == "claude-haiku-5-5"
    assert history[0]["tool_choice"]["name"] == "check_official_sources"
    assert all(not spec["name"].startswith("monid_") for turn in history for spec in turn["tools"])
    assert "monid_trace" not in result
    assert json.loads(history[0]["messages"][0]["content"]) == {"user_trip": TRIP}
    official = history[1]["messages"][-1]["content"][0]
    assert official["tool_use_id"] == "official"
    payload = json.loads(official["content"])
    assert payload["changed_since_last_check"] == ["wsf"]
    assert payload["pages"][0]["content"] == BULLETIN.strip()
    assert payload["pages"][1]["ok"] is False
    assert payload["weather"] == [] and payload["nws_alerts"] == []
    assert all(not feed["ok"] for feed in payload["weather_checks"])
    assert payload["official_commute_hazards"]["ok"]
    assert result["brief"]["weather"] == [] and result["brief"]["hazards"] == []
    assert all(not feed["ok"] for feed in result["sources"] if feed["id"].startswith("nws-"))
    assert "find_alternatives" not in {spec["name"] for spec in history[-1]["tools"]}
    last_assistant, last_result = history[-1]["messages"][-2:]
    assert [block.type for block in last_assistant["content"]] == ["tool_use"]
    assert last_result["content"][0]["tool_use_id"] == "alternatives"


def test_claude_receives_weather_and_only_official_hazards_are_published(monkeypatch, sdk):
    from datetime import datetime, timedelta

    state, tavily, claude = sdk
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    departure = weather.departure_time(TRIP, datetime.now(weather.PT))
    start = departure.replace(minute=0)
    ends = (departure + timedelta(hours=4)).isoformat()
    alert_url = f"{weather.NWS}/alerts/urn:oid:wind"
    hourly_url = f"{weather.NWS}/gridpoints/SEW/125,68/forecast/hourly"

    def get(url, **kwargs):
        response = MagicMock()
        if "/alerts/active?" in url:
            response.json.return_value = {"features": [{"id": alert_url, "properties": {
                "event": "Wind Advisory", "ends": ends, "severity": "Moderate",
                "areaDesc": "Central Puget Sound", "description": "Gusts to 40 mph.",
            }}]}
        elif url == hourly_url:
            response.json.return_value = {"properties": {"periods": [{
                "startTime": start.isoformat(), "endTime": (start + timedelta(hours=1)).isoformat(),
                "temperature": 46, "windSpeed": "25 mph", "windGust": "40 mph", "shortForecast": "Windy",
            }]}}
        else:
            response.json.return_value = {"properties": {"forecastHourly": hourly_url}}
        return response

    monkeypatch.setattr(weather.requests, "get", get)
    unofficial = "https://wsdot.wa.gov.example.org/news/wind"
    state["hazards"] = [NEWS_RESULT, {"url": unofficial, "title": "Fake closure"}]
    reported = {"title": "SR 520 closure", "severity": "moderate", "area": "SR 520",
                "until": ends, "impact": "This closure rules out SR 520 as a detour.", "source_url": NEWS_URL}
    claude.messages.create.side_effect = [
        tool_call("check_official_sources", {}, "official"),
        tool_call("submit_brief", {**CLAUDE_BRIEF, "hazards": [
            {**reported, "title": "Wind Advisory", "source_url": alert_url, "severity": "severe",
             "impact": "Gusts could also delay the Kingston alternative."},
            reported, {**reported, "title": "Invented", "source_url": unofficial},
        ]}, "submit"),
    ]

    result = core.radar(TRIP)
    assert tavily.search.call_count == 3
    context = json.loads(claude.messages.create.call_args.kwargs["messages"][-1]["content"][0]["content"])
    assert context["weather"][0]["gust_mph"] == 40
    assert context["nws_alerts"][0]["description"] == "Gusts to 40 mph."
    assert [row["url"] for row in context["official_commute_hazards"]["results"]] == [NEWS_URL]
    assert result["brief"]["weather"] == context["weather"]
    assert result["brief"]["departure"] == context["departure"]
    assert {row["end_time"] for row in result["brief"]["weather_hourly"]} == {
        (start + timedelta(hours=1)).isoformat()
    }
    advisory, closure = result["brief"]["hazards"]
    assert advisory["impact"] == "Gusts could also delay the Kingston alternative."
    assert advisory["severity"] == "moderate" and advisory["area"] == "Central Puget Sound"
    assert closure == reported


def test_event_search_uses_departure_date_and_caches_across_trips(monkeypatch, sdk):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    state, tavily, claude = sdk
    source = "https://www.lumenfield.com/events/sounders-home-match"
    official_event = {"url": source, "title": "Seattle Sounders vs. Portland Timbers",
                      "content": "Home match at Lumen Field on July 10, 2027 at 7:30 PM PT."}
    state["events"].update({
        "lumenfield.com": [official_event, {**official_event, "url": "https://lumenfield.com.fake.test"}],
        "climatepledgearena.com": core.tavily_errors.TimeoutError(6),
    })
    event = {"name": official_event["title"], "venue": "Lumen Field", "start": "2027-07-10T19:30:00-07:00",
             "est_end": "2027-07-10T21:45:00-07:00", "impact": "high", "source_url": source,
             "advice": "Take an earlier sailing to avoid the post-match walk-on queue at Colman Dock."}
    state["alternatives"] = [ALTERNATIVE_RESULT]
    plan = {**PLAN_B, "why": "Kingston–Edmonds bypasses crowds at Colman Dock after the match.",
            "citations": [*PLAN_B["citations"], source]}
    reported = {**CLAUDE_BRIEF, "status": "watch", "headline": "Expect post-match crowds at Colman Dock",
                "advice": [event["advice"]], "plan_b": plan, "events": [
                    event, {**event, "name": event["name"] + "!"},
                    {**event, "source_url": WSF_URL},
                    {**event, "start": "2027-07-09T19:30:00-07:00"},
                    {**event, "est_end": "2027-07-10T17:00:00-07:00"},
                ]}
    claude.messages.create.side_effect = [
        tool_call("check_official_sources", {}, "official"),
        tool_call("extract_page", {"url": source}, "no-event-extract"),
        tool_call("find_alternatives", {"trip": TRIP, "problem": "Post-match ferry crowds"}, "alternatives"),
        tool_call("submit_brief", reported, "submit"),
        tool_call("check_official_sources", {}, "same-date"),
        tool_call("submit_brief", {**reported, "status": "clear"}, "submit"),
        tool_call("check_official_sources", {}, "different-date"),
        tool_call("submit_brief", reported, "submit"),
    ]

    def searches():
        return [call.kwargs for call in tavily.search.call_args_list if call.kwargs.get("topic") == "general"]

    result = core.radar("Seattle to Bainbridge ferry July 10, 2027 at 9:45 pm")
    assert len(searches()) == 2 and tavily.extract.call_count == 1
    assert all("2027-07-10" in call["query"] and call["search_depth"] == "basic" for call in searches())
    assert {tuple(call["include_domains"]) for call in searches()} == {group[2] for group in core.EVENT_SEARCHES}
    context = json.loads(claude.messages.create.call_args.kwargs["messages"][2]["content"][0]["content"])
    stadiums, others = context["seattle_events"]["searches"]
    assert context["seattle_events"]["date"] == "2027-07-10"
    assert stadiums["ok"] and [row["url"] for row in stadiums["results"]] == [source]
    assert not others["ok"]
    assert result["brief"]["events"] == [event]
    assert result["brief"]["status"] == "watch" and "crowds" in result["brief"]["headline"]
    assert result["brief"]["plan_b"] == plan

    state["events"]["climatepledgearena.com"] = []
    same_day = core.radar("West Seattle to downtown Seattle 7/10/2027 22:00")
    assert len(searches()) == 3
    assert searches()[-1]["include_domains"][0] == "climatepledgearena.com"
    assert same_day["brief"]["status"] == "watch" and same_day["brief"]["advice"] == [event["advice"]]
    next_day = core.radar("Seattle to Bainbridge ferry 2027-07-11 at 9:45 pm")
    assert len(searches()) == 5
    assert all("2027-07-11" in call["query"] for call in searches()[-2:])
    assert next_day["brief"]["events"] == []


def test_budget_finishes_with_structured_tool_for_model_override(monkeypatch, sdk):
    _, tavily, claude = sdk
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    monkeypatch.setenv("RADAR_MODEL", "claude-sonnet-5-5")
    steps = [tool_call("check_official_sources", {}, "official")]
    text_response = MagicMock()
    text_response.content = [TextBlock(type="text", text=json.dumps(CLAUDE_BRIEF))]
    for n in range(core.MAX_TOOL_TURNS - 3):
        steps.append(tool_call("search_local_news", {"query": "Bainbridge ferry"}, f"search-{n}"))
    steps.extend([text_response, tool_call("submit_brief", CLAUDE_BRIEF, "submit")])
    claude.messages.create.side_effect = steps

    result = core.radar(TRIP)
    assert result["brief"]["status"] == "disrupted"
    assert claude.messages.create.call_count == core.MAX_TOOL_TURNS
    assert tavily.search.call_count == 4
    first, *_, last = claude.messages.create.call_args_list
    assert first.kwargs["model"] == "claude-sonnet-5-5"
    assert first.kwargs["tool_choice"]["type"] == last.kwargs["tool_choice"]["type"] == "auto"
    assert [tool["name"] for tool in last.kwargs["tools"]] == ["submit_brief"]
    assert all(
        tool.get("strict") is not True
        for call in claude.messages.create.call_args_list
        for tool in call.kwargs["tools"]
    )
    properties = last.kwargs["tools"][0]["input_schema"]["properties"]
    assert "events" in properties and "weather" not in properties


def test_time_budget_forces_submission(monkeypatch, sdk):
    _, _, claude = sdk
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    monkeypatch.setattr(core, "CLAUDE_BUDGET_SECONDS", -1)
    claude.messages.create.side_effect = [
        tool_call("check_official_sources", {}, "official"),
        tool_call("submit_brief", CLAUDE_BRIEF, "submit"),
    ]
    assert core.radar(TRIP)["brief"]["status"] == "disrupted"
    assert [t["name"] for t in claude.messages.create.call_args_list[1].kwargs["tools"]] == ["submit_brief"]


def test_alternative_search_uses_only_remaining_budget(monkeypatch, sdk):
    _, tavily, claude = sdk
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    now = [0]
    monkeypatch.setattr(core, "monotonic", lambda: now[0])

    def alternatives(**_):
        now[0] = core.CLAUDE_BUDGET_SECONDS - 2
        return tool_call("find_alternatives", {"trip": TRIP, "problem": "Cancellation"}, "alternatives")

    steps = iter([
        lambda **_: tool_call("check_official_sources", {}, "official"),
        alternatives,
        lambda **_: tool_call("submit_brief", {**CLAUDE_BRIEF, "plan_b": PLAN_B}, "submit"),
    ])
    claude.messages.create.side_effect = lambda **kwargs: next(steps)(**kwargs)
    assert core.radar(TRIP)["brief"]["plan_b"] is None
    assert tavily.search.call_args.kwargs["timeout"] == 2


def test_missing_claude_key_has_a_useful_error(sdk):
    with TestClient(app) as client:
        response = client.post("/api/radar", json={"trip": TRIP})
    assert response.status_code == 503
    assert "ANTHROPIC_API_KEY" in response.json()["detail"]
    core.TavilyClient.assert_not_called()


def test_simulated_disruption_is_explicit_and_provider_free(monkeypatch, sdk):
    body = {"trip": core.DEMO_TRIP, "demo_sample": True}
    with TestClient(app) as client:
        assert client.post("/api/radar", json=body).status_code == 422
        monkeypatch.setenv("RADAR_FAKE_LLM", "1")
        result = client.post("/api/radar", json=body).json()
        assert result["demo_sample"] is True
        assert result["brief"]["status"] == "disrupted"
        assert result["brief"]["departure_is_night"] is False
        assert result["trace"] == []
    core.TavilyClient.assert_not_called()


def test_brief_ui_streams_demo_components_from_the_radar_result(monkeypatch):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    result = {
        "trip": TRIP,
        "brief": {**CLAUDE_BRIEF, "disruptions": [{**ITEM, "changed": True}], "plan_b": PLAN_B},
        "sources": [{"id": "wsf", "url": WSF_URL, "ok": True}],
        "demo_mode": True,
    }
    with TestClient(app) as client:
        with client.stream("POST", "/api/brief-ui", json=result) as response:
            assert response.status_code == 200
            assert response.headers["content-type"].startswith("text/event-stream")
            events = [json.loads(line.removeprefix("data: ")) for line in response.iter_lines() if line]

    assert events[-1] == {"done": True}
    assert [event["text"] for event in events[:-1]] == [
        "root = Card([map, status, alternate, timeline, impact, advice, sources], [plan, later, explain, coverage], $pane, $offset, reply)\n",
        'map = SoundMap(["Bainbridge", "downtown Seattle"], ["ferry"], [0], $route)\n',
        "status = StatusRing($pane)\n",
        "alternate = PlanSteps()\n",
        "timeline = IncidentTimeline([0])\n",
        "impact = ImpactChart([0])\n",
        "advice = AdviceSteps()\n",
        "sources = SourceGrid()\n",
        '$pane = "map"\n',
        '$offset = 30\n',
        '$route = "primary"\n',
        'plan = ActionButton(@BriefAction("plan", 0))\n',
        'later = ActionButton(@BriefAction("departure", 0))\n',
        'explain = ActionButton(@BriefAction("explain", 0))\n',
        'coverage = ActionButton(@BriefAction("coverage", 0))\n',
        'reply = FollowUpResult([])\n',
    ]


@pytest.mark.parametrize(("kind", "args", "details"), [
    ("plan", {}, ("route", "directions")),
    ("departure", {"offset": 30}, ("departure", "advice")),
    ("explain", {"index": 0}, ("incident", "timing")),
    ("coverage", {}, ("official", "sources")),
])
def test_brief_ui_streams_a_fake_follow_up(monkeypatch, kind, args, details):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    brief = core.Brief.model_validate({**CLAUDE_BRIEF, "plan_b": PLAN_B})
    result = {
        "trip": TRIP, "brief": brief.model_dump(),
        "action": {"kind": kind, "previous": "".join(fake_document(brief, TRIP)), **args},
    }
    with TestClient(app) as client:
        with client.stream("POST", "/api/brief-ui", json=result) as response:
            assert response.status_code == 200
            events = [json.loads(line.removeprefix("data: ")) for line in response.iter_lines() if line]
    lead, support = details
    assert events == [
        {"text": "reply = FollowUpResult([lead, support])\n"},
        {"text": f'lead = Detail("{lead}")\n'},
        {"text": f'support = Detail("{support}")\n'},
        {"done": True},
    ]


@pytest.mark.parametrize("action", [
    {"kind": "open_url"}, {"kind": "explain", "index": 2},
    {"kind": "explain", "index": "0"}, {"kind": "departure", "offset": 60},
    {"kind": "departure"}, {"kind": "plan"}, {"kind": "coverage", "offset": 30},
    {"kind": "coverage", "previous": "a" * 16_001},
])
def test_brief_ui_rejects_invalid_follow_ups(monkeypatch, action):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    result = {"brief": CLAUDE_BRIEF, "trip": TRIP, "action": {"previous": "root", **action}}
    with TestClient(app) as client:
        assert client.post("/api/brief-ui", json=result).status_code == 422


def layout_events(response):
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    events = [json.loads(line.removeprefix("data: ")) for line in response.iter_lines() if line]
    assert events.pop() == {"done": True}
    return [event["text"] for event in events]


def test_brief_ui_recheck_streams_only_the_changed_assignments(monkeypatch):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    brief = core.Brief.model_validate({**CLAUDE_BRIEF, "plan_b": PLAN_B})
    program = "".join(fake_document(brief, TRIP)).replace('$pane = "map"', '$pane = "sources"')
    program = program.replace("reply = FollowUpResult([])", 'reply = FollowUpResult([lead, support])')
    program += 'lead = Detail("route")\nsupport = Detail("directions")\n'
    new_brief = brief.model_copy(update={"status": "clear", "plan_b": None, "disruptions": []})
    with TestClient(app) as client:
        lines = layout_events(client.post("/api/brief-ui/patch", json={
            "brief": new_brief.model_dump(mode="json"), "trip": TRIP, "program": program,
        }))
    assert lines == [
        "root = Card([map, status, sources], [later, coverage], $pane, $offset, reply)\n",
        'map = SoundMap(["Bainbridge", "downtown Seattle"], ["ferry"], [], $route)\n',
        "reply = FollowUpResult([])\n",
    ]


@pytest.mark.parametrize(("instruction", "expected"), [
    ("Leave 15 minutes later", ["$offset = 15\n"]),
    ("Leave 2 hours earlier", ["$offset = -120\n"]),
    ("Switch to Plan B", ['$route = "plan"\n']),
    ("Focus on the ferry", []),
    ("Show sources", ['$pane = "sources"\n']),
    ("Hide the timeline", [
        "root = Card([map, status, alternate, impact, advice, sources], [plan, later, explain, coverage], $pane, $offset, reply)\n",
    ]),
    ("I'm biking instead", ['RECHECK: "Bainbridge → downtown Seattle 7:55am by bike"\n']),
    ("Leave 5 hours later", ['RECHECK: "Bainbridge → downtown Seattle ferry, 2026-11-14 12:55 PM"\n']),
])
def test_brief_ui_dashboard_edit_streams_patch_or_recheck(monkeypatch, instruction, expected):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    brief = core.Brief.model_validate({**CLAUDE_BRIEF, "plan_b": PLAN_B})
    with TestClient(app) as client:
        lines = layout_events(client.post("/api/brief-ui/edit", json={
            "brief": brief.model_dump(mode="json"), "trip": TRIP, "program": "".join(fake_document(brief, TRIP)),
            "request": instruction, "departure": "2026-11-14T07:55:00-08:00",
        }))
    assert lines == expected


@pytest.mark.parametrize("path", ["patch", "edit"])
def test_brief_ui_patch_routes_validate_input_and_use_shared_rate_limit(monkeypatch, path):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    monkeypatch.delenv("RATE_LIMIT_DISABLED")
    monkeypatch.setattr("api.index.RATE_LIMITS", ((60, 2),))
    with TestClient(app, client=(f"{path}-test", 50000)) as client:
        url = f"/api/brief-ui/{path}"
        payload = {"brief": CLAUDE_BRIEF, "trip": TRIP, "program": "x" * 16001}
        if path == "edit":
            payload["request"] = "Show sources"
        for _ in range(2):
            assert client.post(url, json=payload).status_code == 422
        limited = client.post(url, json=payload)
        assert limited.status_code == 429
        assert limited.headers["Retry-After"] == "60"


def test_offline_demo_streams_weather_and_hazards(monkeypatch):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    now = core.DEMO_DEPARTURE.replace(hour=6)
    monkeypatch.setattr(core, "datetime", MagicMock(now=lambda tz: now.astimezone(tz)))
    for owner, name in [(core, "TavilyClient"), (core.anthropic, "Anthropic"), (weather.requests, "get")]:
        monkeypatch.setattr(owner, name, MagicMock(side_effect=AssertionError("Unexpected network access")))
    with TestClient(app) as client:
        disrupted = client.post("/api/radar", json={"trip": TRIP}).json()
        brief = disrupted["brief"]
        assert brief["status"] == "disrupted"
        assert [item["gust_mph"] for item in brief["weather"]] == [40, 35]
        assert [item["title"] for item in brief["hazards"]] == ["Wind Advisory"]
        stream = client.post("/api/brief-ui", json={"trip": TRIP, "brief": brief})
        events = [json.loads(line.removeprefix("data: ")) for line in stream.iter_lines() if line]
        assert events[-1] == {"done": True}
        document = "".join(event["text"] for event in events[:-1])
        assert "hazards = HazardCard()" in document and "weather = WeatherStrip()" in document
        assert document.startswith("root = Card([map, status, events, hazards, weather,")
        assert "events = EventCard()" in document
        event, = brief["events"]
        assert event["venue"] == "Lumen Field" and event["impact"] == "low"
        assert "T19:00:00" in event["start"]
        action = FollowUp(kind="departure", offset=30, previous=document)
        evidence = json.loads(layout_input(core.Brief.model_validate(brief), TRIP, action))["evidence"]
        assert evidence["weather"] == brief["weather"]
        assert evidence["hazards"] == brief["hazards"]
        assert evidence["events"] == brief["events"]
        clear = client.post("/api/radar", json={"trip": "West Seattle to downtown Seattle"}).json()
        assert clear["brief"]["status"] == "clear" and clear["brief"]["hazards"] == []
        assert client.post("/api/radar", json={"trip": TRIP}).json()["brief"] == brief

        evening_trip = "Bainbridge to downtown Seattle November 14, 2026 at 9:30 pm"
        evening = client.post("/api/radar", json={"trip": evening_trip}).json()["brief"]
        assert evening["status"] == "disrupted"
        assert "Lumen Field crowds" in evening["headline"]
        assert evening["events"][0]["start"] == "2026-11-14T19:00:00-08:00"
        assert evening["events"][0]["impact"] == "high"
        assert evening["advice"][0] == evening["events"][0]["advice"]
        assert "event crowds" in evening["plan_b"]["why"]


def test_openui_demo_prioritizes_trip_incidents_on_watch():
    minor = {**ITEM, "severity": "minor"}
    elsewhere = {**ITEM, "affects_user": False}
    brief = core.Brief.model_validate({
        **CLAUDE_BRIEF, "status": "watch", "disruptions": [elsewhere, minor, ITEM], "plan_b": PLAN_B,
    })
    document = "".join(fake_document(brief))
    assert document.startswith("root = Card([map, status, timeline, impact, advice, alternate, sources],")
    assert "SoundMap([], [], [2, 1, 0], $route)" in document
    assert "IncidentTimeline([2, 1, 0])" in document
    assert "ImpactChart([2, 1, 0])" in document


def test_openui_demo_clear_uses_the_compact_layout():
    brief = core.Brief.model_validate({**CLAUDE_BRIEF, "status": "clear", "disruptions": []})
    assert list(fake_document(brief, TRIP)) == [
        "root = Card([map, status, sources], [later, coverage], $pane, $offset, reply)\n",
        'map = SoundMap(["Bainbridge", "downtown Seattle"], ["ferry"], [], $route)\n',
        "status = StatusRing($pane)\n",
        "sources = SourceGrid()\n",
        '$pane = "map"\n',
        '$offset = 30\n',
        '$route = "primary"\n',
        'later = ActionButton(@BriefAction("departure", 0))\n',
        'coverage = ActionButton(@BriefAction("coverage", 0))\n',
        'reply = FollowUpResult([])\n',
    ]


@pytest.mark.parametrize("status", ["clear", "watch", "disrupted"])
def test_openui_fake_output_always_leads_with_map_and_status(status):
    brief = core.Brief.model_validate({**CLAUDE_BRIEF, "status": status})
    root, sound_map, status_ring, *_ = fake_document(brief, TRIP)
    assert root.startswith("root = Card([map, status,")
    assert sound_map.startswith("map = SoundMap(")
    assert status_ring == "status = StatusRing($pane)\n"


def test_rate_limit_returns_429(monkeypatch):
    from fastapi.testclient import TestClient
    import api.index as index

    monkeypatch.delenv("RATE_LIMIT_DISABLED", raising=False)
    monkeypatch.setattr(index, "RATE_LIMITS", ((60, 2), (3600, 30)))
    index._hits.clear()
    client = TestClient(index.app)
    headers = {"x-forwarded-for": "203.0.113.9"}
    codes = [client.post(url, json={"trip": ""}, headers=headers).status_code
             for url in ("/api/radar", "/api/deep-dive", "/api/radar")]
    index._hits.clear()
    assert 429 not in codes[:2]
    assert codes[2] == 429


def test_claude_monid_flow_records_trace_and_accepts_cited_evidence(monkeypatch, sdk):
    _, _, claude = sdk
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    monkeypatch.setenv("MONID_API_KEY", "monid-test")
    gateway = MagicMock()
    monkeypatch.setattr(monid, "MonidClient", lambda _: gateway)
    selected = {"provider": "crawl4ai", "endpoint": "/google/news"}
    price = {"type": "PER_CALL", "amount": {"value": "0.00012", "currency": "USD"}}
    gateway.discover.return_value = {"results": [{**selected, "price": price}]}
    gateway.inspect.return_value = {**selected, "providerName": "Crawl4AI", "price": price,
                                    "summary": "Search local news.", "inputSchema": {"type": "object"}}
    gateway.run.return_value = {"output": {"results": [{"title": NEWS_RESULT["title"], "url": NEWS_URL}]}}
    reason = "Check whether road work affects the approach."
    claude.messages.create.side_effect = [
        tool_call("check_official_sources", {}, "official"),
        tool_call("monid_discover", {"query": "SR 520 closures"}, "discover"),
        tool_call("monid_inspect", {**selected, "reason": reason}, "inspect"),
        tool_call("monid_run", {**selected, "reason": reason, "input": {"query": "SR 520 closures"}}, "run"),
        tool_call("submit_brief", {**CLAUDE_BRIEF, "disruptions": [
            {**ITEM, "title": NEWS_RESULT["title"], "mode": "road", "source_url": NEWS_URL, "source_id": "monid-1"},
        ]}, "submit"),
    ]
    with TestClient(app) as client:
        response = client.post("/api/radar", json={"trip": TRIP})
    assert response.status_code == 200
    result = response.json()
    discover, inspect, run = result["monid_trace"]
    assert [row["step"] for row in (discover, inspect, run)] == ["discover", "inspect", "run"]
    assert discover["candidates"][0]["endpoint"] == "/google/news"
    assert inspect["reason"] == reason
    assert run["spent_usd"] == 0.00012 and run["summary"] == NEWS_RESULT["title"]
    assert result["brief"]["disruptions"][0]["source_id"] == "monid-1"
    assert result["sources"][-1]["monid_provider"] == "Crawl4AI"
    assert result["sources"][-1]["urls"] == [NEWS_URL]
    assert "discover" in claude.messages.create.call_args.kwargs["system"]
    gateway.run.assert_called_once()


def test_fake_monid_preview_streams_trace_and_handles_rechecks(monkeypatch):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    monkeypatch.setenv("RADAR_FAKE_MONID", "1")
    monkeypatch.setenv("MONID_API_KEY", "unused")
    gateway = MagicMock(side_effect=AssertionError("Preview must not create a live Monid client"))
    monkeypatch.setattr(monid, "MonidClient", gateway)
    monkeypatch.setattr(brief_ui.asyncio, "sleep", AsyncMock())
    with TestClient(app) as client:
        result = client.post("/api/radar", json={"trip": TRIP}).json()
        assert result["monid_trace"][-1]["status"] == "simulated"
        assert sum(row["spent_usd"] for row in result["monid_trace"]) == 0
        assert result["sources"][-1]["monid_provider"] == "SerpApi"
        layout = {"brief": result["brief"], "trip": TRIP, "monid_trace": result["monid_trace"]}
        text = "".join(layout_events(client.post("/api/brief-ui", json=layout)))
        assert "monid, sources" in text.splitlines()[0]
        assert "monid = MonidTrace()\n" in text
        patch = layout_events(client.post("/api/brief-ui/patch",
                                          json={**layout, "monid_trace": [], "program": text}))
        assert patch[0].startswith("root = Card(") and "monid" not in patch[0]
    gateway.assert_not_called()


def test_live_openui_prompt_receives_monid_trace_flag(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    captured = {}

    async def fake_stream(key, prompt, content, fake_lines, **kwargs):
        captured.update(prompt=prompt, input=json.loads(content))
        yield brief_ui.sse(done=True)

    monkeypatch.setattr(brief_ui, "stream_layout", fake_stream)
    with TestClient(app) as client:
        response = client.post("/api/brief-ui", json={"brief": CLAUDE_BRIEF, "monid_trace": monid.fake_trace()})
    assert response.status_code == 200
    assert captured["input"]["brief"]["monid_trace"] is True
    assert "monid = MonidTrace()" in captured["prompt"]
