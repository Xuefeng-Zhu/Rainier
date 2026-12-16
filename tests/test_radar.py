from collections import OrderedDict
import importlib
import json
from unittest.mock import AsyncMock, MagicMock

from anthropic.types import TextBlock, ThinkingBlock, ToolUseBlock
import pytest
from fastapi.testclient import TestClient

from api.brief_ui import FollowUp, fake_document, layout_input
from api.index import app
from api import brief_ui, monid, travel_data, weather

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
    monkeypatch.setattr(monid, "_cache", OrderedDict())
    for name in ("ANTHROPIC_API_KEY", "RADAR_FAKE_LLM", "RADAR_MODEL", "MONID_MAX_CHECK_USD",
                 "MONID_API_KEY", "MONID_MAX_RUN_USD", "MONID_MAX_RUNS_PER_CHECK", "RADAR_FAKE_MONID"):
        monkeypatch.delenv(name, raising=False)


def http_reply(status, payload):
    response = MagicMock(status_code=status)
    response.json.return_value = payload
    return response


@pytest.fixture
def sdk(monkeypatch):
    state = {"bulletin": BULLETIN, "extract_fails": False, "search_fails": False, "news": [],
             "alternatives": [], "hazards": [], "events": [], "web": []}
    claude = MagicMock()
    anthropic_client = MagicMock()
    anthropic_client.return_value.__enter__.return_value = claude
    prices = {travel_data.NEWS: 0.00012, travel_data.EVENTS: 0.015}
    names = {"tinyfish": "TinyFish", "crawl4ai": "Crawl4AI", "serpapi": "SerpApi"}

    def request(method, url, **kwargs):
        assert method == "POST"
        assert kwargs["headers"] == {"Authorization": "Bearer monid-test"}
        data = kwargs["json"]
        if url.endswith("/discover"):
            return http_reply(200, {"results": [{"provider": "crawl4ai", "endpoint": "/google/news"}]})
        pair = (data["provider"], data["endpoint"])
        if url.endswith("/inspect"):
            return http_reply(200, {"provider": pair[0], "endpoint": pair[1], "providerName": names[pair[0]],
                                    "price": {"type": "PER_CALL", "amount": prices.get(pair, 0)}})
        assert url.endswith("/run")
        inputs = data["input"]
        if pair == travel_data.FETCH:
            if state["extract_fails"]:
                return http_reply(408, {})
            urls = inputs["body"]["urls"]
            if WSF_URL in urls:
                assert urls == [source["url"] for source in core.SOURCES]
                output = {"results": [{"url": WSF_URL, "text": state["bulletin"]}]}
            else:
                output = {"results": [{"url": url, "text": NEWS_RESULT["content"]} for url in urls]}
        elif state["search_fails"]:
            return http_reply(403, {})
        elif pair == travel_data.EVENTS:
            output = ({"events_results": state["events"]} if state["events"]
                      else {"search_information": {"events_results_state": "Fully empty"}})
        elif pair == travel_data.NEWS:
            output = {"rows": state["news"], "data": {"meta": {}}}
        elif pair == travel_data.SEARCH:
            query = inputs["queryParams"]
            if query.get("include_domains") == ",".join(weather.HAZARD_DOMAINS):
                results = state["hazards"]
            elif "alternate ferry transit" in query["query"]:
                results = state["alternatives"]
            else:
                results = state["web"]
            output = {"results": results}
        else:
            raise AssertionError(pair)
        return http_reply(200, {"status": "COMPLETED", "providerResponse": {"httpStatus": 200}, "output": output})

    http = MagicMock(side_effect=request)
    monkeypatch.setenv("MONID_API_KEY", "monid-test")
    monkeypatch.setattr(monid.requests, "request", http)
    monkeypatch.setattr(core.anthropic, "Anthropic", anthropic_client)
    monkeypatch.setattr(weather, "_cache", {})
    monkeypatch.setattr(weather.requests, "get", MagicMock(side_effect=weather.requests.Timeout))
    return state, http, claude


def runs(http, pair=None):
    return [call.kwargs["json"]["input"] for call in http.call_args_list
            if call.args[1].endswith("/run")
            and (pair is None or pair == (call.kwargs["json"]["provider"], call.kwargs["json"]["endpoint"]))]

def tool_call(name, args, call_id):
    response = MagicMock()
    response.content = [ToolUseBlock(type="tool_use", id=call_id, name=name, input=args)]
    return response


def test_radar_stream_marks_real_tool_calls_and_uses_returned_sources(monkeypatch, sdk):
    state, http, claude = sdk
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
    progress = [data for event, data in events if event == "progress"]
    assert [step["context"] for step in progress if step["tool"] == "claude tool_use"] == [
        "check_official_sources", "search_local_news", "extract_page", "submit_brief",
    ]
    assert progress[-1]["context"] == "submit_brief"
    assert len(runs(http, travel_data.FETCH)) == 2
    assert len(runs(http, travel_data.NEWS)) == 2
    assert len(runs(http, travel_data.EVENTS)) == 1
    source_ids = {item["id"] for item in result["sources"]}
    returned = [source for step in progress for source in step["sources"]]
    assert {source["url"] for source in returned} == {WSF_URL, NEWS_URL}
    assert all(source["source_id"] in source_ids for source in returned)
    assert any(source["title"] == NEWS_RESULT["title"] for source in returned)
    assert all(step["status"] == "cached" for event, step in cached
               if event == "progress" and step["tool"].startswith("monid."))
    assert sum(row["spent_usd"] for row in cached[-1][1]["monid_trace"]) == 0


def test_monitor_uses_last_successful_fingerprint():
    feeds = [{"id": "wsf", "hash": "new"}, {"id": "metro", "hash": None},
             {"id": "roads", "hash": "now-tracked"}, {"id": "bridges", "hash": "same"}]
    assert core.monitor(feeds, {}) == ({"wsf": "new", "roads": "now-tracked", "bridges": "same"}, [])
    previous = {"wsf": "old", "metro": "prior", "bridges": "same"}
    snapshot, changed = core.monitor(feeds, previous)
    assert snapshot == {"wsf": "new", "metro": "prior", "roads": "now-tracked", "bridges": "same"}
    assert changed == ["wsf"]


def test_recheck_caches_and_reports_monitor_changes(monkeypatch, sdk):
    state, http, claude = sdk
    now = [10.0]
    monkeypatch.setattr(monid, "monotonic", lambda: now[0])
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    claude.messages.create.side_effect = [
        tool_call("check_official_sources", {}, "official"),
        tool_call("submit_brief", CLAUDE_BRIEF, "submit"),
    ] * 3

    with TestClient(app) as client:
        assert client.get("/api/health").json() == {"ok": True, "demo_mode": False}
        homepage = client.get("/").text
        assert "<title>Rainier · Puget Sound commute radar</title>" in homepage
        assert '<meta property="og:title" content="Rainier">' in homepage
        assert client.post("/api/radar", json={"trip": " "}).status_code == 422

        response = client.post("/api/radar", json={"trip": TRIP})
        assert response.status_code == 200
        first = response.json()
        assert first["first_check"] and not first["demo_mode"]
        assert first["changed"] == [] and first["monitor"]["changed_count"] == 0
        assert {row["id"]: row["status"] for row in first["monitor"]["sources"]}["wsf"] == "baseline"
        relevant, = first["brief"]["disruptions"]
        assert relevant["source_id"] == "wsf" and not relevant["changed"]
        assert first["sources"][0]["monid_provider"] == "TinyFish"

        state["bulletin"] = BULLETIN.replace("vessel issue", "crew shortage")
        second = client.post("/api/radar", json={"trip": TRIP, "prev": first["snapshot"]}).json()
        assert not second["first_check"] and second["snapshot"] == first["snapshot"]
        assert second["changed"] == []
        assert len(runs(http, travel_data.FETCH)) == 1

        now[0] += 601
        third = client.post("/api/radar", json={"trip": TRIP, "prev": second["snapshot"]}).json()
        assert third["changed"] == ["wsf"] and third["monitor"]["changed_count"] == 1
        statuses = {row["id"]: row["status"] for row in third["monitor"]["sources"]}
        assert statuses["wsf"] == "changed"
        assert statuses["metro"] == "unavailable"
        assert third["brief"]["disruptions"][0]["changed"] is True
        assert len(runs(http, travel_data.FETCH)) == 2


def test_disruption_list_deduplicates_sr_520_across_sources():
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
    provider = MagicMock(side_effect=AssertionError("unexpected Monid request"))
    claude = MagicMock(side_effect=AssertionError("unexpected Claude request"))
    monkeypatch.setattr(monid.requests, "request", provider)
    monkeypatch.setattr(research.anthropic, "AsyncAnthropic", claude)
    with TestClient(app) as client:
        response = client.post("/api/deep-dive", json={"trip": TRIP, "brief": CLAUDE_BRIEF})
    assert response.status_code == 200
    result = response.json()
    assert result["simulated"] and len(result["sources"]) == len(result["bullets"]) == 3
    provider.assert_not_called()
    claude.assert_not_called()


@pytest.mark.parametrize("citation, valid", [(1, True), (9, False)])
def test_deep_dive_searches_and_fetches_via_monid(monkeypatch, sdk, citation, valid):
    state, http, _ = sdk
    state["web"] = [NEWS_RESULT]
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    summary = {"bullets": [{"text": f"Finding {i}", "citations": [citation]} for i in range(3)]}
    anthropic = MagicMock()
    messages = AsyncMock(return_value=tool_call("deep_dive_summary", summary, "summary"))
    anthropic.return_value.__aenter__.return_value.messages.create = messages
    monkeypatch.setattr(research.anthropic, "AsyncAnthropic", anthropic)
    with TestClient(app) as client:
        response = client.post("/api/deep-dive", json={"trip": TRIP, "brief": CLAUDE_BRIEF,
                                                       "departure": "2027-01-02T18:00:00-08:00"})
    assert response.status_code == 200
    result = response.json()
    assert len(runs(http, travel_data.SEARCH)) == 3
    assert runs(http, travel_data.FETCH)[0]["body"]["urls"] == [NEWS_URL]
    assert result["sources"] == [{"number": 1, "title": NEWS_RESULT["title"], "url": NEWS_URL,
                                  "monid_provider": "TinyFish"}]
    assert result["bullets"] == (summary["bullets"] if valid else [])
    assert "[1]" in result["report"]
    assert sum(step["spent_usd"] for step in result["monid_trace"]) == 0
    context = json.loads(messages.call_args.kwargs["messages"][0]["content"])
    assert context["trip_context"]["departure_date_pt"] == "2027-01-02"
    assert context["sources"][0]["text"] == NEWS_RESULT["content"]


def test_deep_dive_requires_source_results(monkeypatch, sdk):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    with TestClient(app) as client:
        response = client.post("/api/deep-dive", json={"trip": TRIP, "brief": CLAUDE_BRIEF})
    assert response.status_code == 502
    assert "source links" in response.json()["detail"]


def test_demo_clear_trip_has_no_plan_b(monkeypatch, sdk):
    _, http, claude = sdk
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    result = core.radar("West Seattle to downtown Seattle 7:55 am")
    assert result["brief"]["status"] == "clear"
    assert result["brief"]["plan_b"] is None
    http.assert_not_called()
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
    state, _, claude = sdk
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    state["extract_fails"] = True
    claude.messages.create.side_effect = [
        tool_call("check_official_sources", {}, "official"),
        tool_call("submit_brief", {**CLAUDE_BRIEF, "status": "watch"}, "submit"),
    ] * 2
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
    state, http, claude = sdk
    state["news"] = [NEWS_RESULT]
    state["alternatives"] = [ALTERNATIVE_RESULT, {"url": "javascript:alert(1)"}]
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
        "check_official_sources", "check_weather", "search_hazards", "search_local_news", "search_events",
        "search_local_news", "extract_page",
        "find_alternatives", "submit_brief",
    ]
    assert all(row["args_summary"] and row["ms"] >= 0 for row in result["trace"])
    assert [row["result_count"] for row in result["trace"][5:7]] == [1, 1]
    assert runs(http, travel_data.FETCH)[-1]["body"]["urls"] == [NEWS_URL]
    hazard_search, alternative_search = [call["queryParams"] for call in runs(http, travel_data.SEARCH)]
    assert hazard_search["recency_minutes"] == 1440
    assert hazard_search["include_domains"] == ",".join(weather.HAZARD_DOMAINS)
    assert runs(http, travel_data.NEWS)[-1]["body"]["query"] == "SR 520 closure when:1d"
    assert TRIP in alternative_search["query"] and "7:55 sailing cancelled" in alternative_search["query"]
    assert alternative_search["include_domains"] == ",".join(core.ALTERNATIVE_DOMAINS)
    assert core.anthropic.Anthropic.call_args.kwargs["api_key"] == "claude-test"

    assert history[0]["model"] == "claude-haiku-5-5"
    assert history[0]["tool_choice"]["name"] == "check_official_sources"
    assert "monid_run" in {spec["name"] for spec in history[1]["tools"]}
    assert len([row for row in result["monid_trace"] if row["step"] == "run"]) == 7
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

    state, http, claude = sdk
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
    assert len(runs(http)) == 4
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
    state, http, claude = sdk
    source = "https://www.lumenfield.com/events/sounders-home-match"
    official_event = {"url": source, "title": "Seattle Sounders vs. Portland Timbers",
                      "content": "Home match at Lumen Field on July 10, 2027 at 7:30 PM PT."}
    state["events"] = [{**official_event, "venue": {"name": "Lumen Field"}}]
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
        tool_call("find_alternatives", {"trip": TRIP, "problem": "Post-match ferry crowds"}, "alternatives"),
        tool_call("submit_brief", reported, "submit"),
        tool_call("check_official_sources", {}, "same-date"),
        tool_call("submit_brief", {**reported, "status": "clear"}, "submit"),
        tool_call("check_official_sources", {}, "different-date"),
        tool_call("submit_brief", reported, "submit"),
    ]

    def searches():
        return [call["queryParams"]["q"] for call in runs(http, travel_data.EVENTS)]

    result = core.radar("Seattle to Bainbridge ferry July 10, 2027 at 9:45 pm")
    assert len(searches()) == 1 and len(runs(http, travel_data.FETCH)) == 1
    assert "July 10, 2027" in searches()[0] and all(venue in searches()[0] for venue in core.VENUES)
    context = json.loads(claude.messages.create.call_args.kwargs["messages"][2]["content"][0]["content"])
    schedule, = context["seattle_events"]["searches"]
    assert context["seattle_events"]["date"] == "2027-07-10"
    assert schedule["ok"] and [row["url"] for row in schedule["results"]] == [source]
    assert result["brief"]["events"] == [event]
    assert result["brief"]["status"] == "watch" and "crowds" in result["brief"]["headline"]
    assert result["brief"]["plan_b"] == plan

    same_day = core.radar("West Seattle to downtown Seattle 7/10/2027 22:00")
    assert len(searches()) == 1
    assert same_day["brief"]["status"] == "watch" and same_day["brief"]["advice"] == [event["advice"]]
    next_day = core.radar("Seattle to Bainbridge ferry 2027-07-11 at 9:45 pm")
    assert len(searches()) == 2 and "July 11, 2027" in searches()[-1]
    assert next_day["brief"]["events"] == []


def test_budget_finishes_with_structured_tool_for_model_override(monkeypatch, sdk):
    _, http, claude = sdk
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    monkeypatch.setenv("RADAR_MODEL", "claude-sonnet-5-5")
    monkeypatch.setattr(core, "MAX_TOOL_TURNS", 0)  # Six turns with dynamic Monid tools.
    steps = [tool_call("check_official_sources", {}, "official")]
    text_response = MagicMock()
    text_response.content = [TextBlock(type="text", text=json.dumps(CLAUDE_BRIEF))]
    for n in range(3):
        steps.append(tool_call("search_local_news", {"query": "Bainbridge ferry"}, f"search-{n}"))
    steps.extend([text_response, tool_call("submit_brief", CLAUDE_BRIEF, "submit")])
    claude.messages.create.side_effect = steps

    result = core.radar(TRIP)
    assert result["brief"]["status"] == "disrupted"
    assert claude.messages.create.call_count == 6
    assert len(runs(http, travel_data.NEWS)) == 2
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
    start_sources = core.TripCheck.start_trip_sources

    def finish_late(check, *args):
        collect = start_sources(check, *args)

        def collect_late():
            result = collect()
            monkeypatch.setattr(core, "monotonic", lambda: check.tool_deadline + 1)
            return result

        return collect_late

    monkeypatch.setattr(core.TripCheck, "start_trip_sources", finish_late)
    claude.messages.create.side_effect = [
        tool_call("check_official_sources", {}, "official"),
        tool_call("submit_brief", CLAUDE_BRIEF, "submit"),
    ]
    assert core.radar(TRIP)["brief"]["status"] == "disrupted"
    assert [t["name"] for t in claude.messages.create.call_args_list[1].kwargs["tools"]] == ["submit_brief"]


def test_alternative_search_uses_only_remaining_budget(monkeypatch, sdk):
    _, http, claude = sdk
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    now = [0]
    monkeypatch.setattr(core, "monotonic", lambda: now[0])
    monkeypatch.setattr(monid, "monotonic", lambda: now[0])

    def alternatives(**_):
        now[0] = core.CHECK_SECONDS - core.FINAL_BRIEF_SECONDS - 2
        return tool_call("find_alternatives", {"trip": TRIP, "problem": "Cancellation"}, "alternatives")

    steps = iter([
        lambda **_: tool_call("check_official_sources", {}, "official"),
        alternatives,
        lambda **_: tool_call("submit_brief", {**CLAUDE_BRIEF, "plan_b": PLAN_B}, "submit"),
    ])
    claude.messages.create.side_effect = lambda **kwargs: next(steps)(**kwargs)
    assert core.radar(TRIP)["brief"]["plan_b"] is None
    assert http.call_args.kwargs["timeout"].total == 2


def test_missing_claude_key_has_a_useful_error(sdk):
    with TestClient(app) as client:
        response = client.post("/api/radar", json={"trip": TRIP})
    assert response.status_code == 503
    assert "ANTHROPIC_API_KEY" in response.json()["detail"]
    sdk[1].assert_not_called()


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
    sdk[1].assert_not_called()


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
    for owner, name in [(monid.requests, "request"), (core.anthropic, "Anthropic"), (weather.requests, "get")]:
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
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    state, http, claude = sdk
    state["news"] = [NEWS_RESULT]
    selected = {"provider": "crawl4ai", "endpoint": "/google/news"}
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
    discover, inspect, run = result["monid_trace"][-3:]
    assert [row["step"] for row in (discover, inspect, run)] == ["discover", "inspect", "run"]
    assert discover["candidates"][0]["endpoint"] == "/google/news"
    assert inspect["reason"] == reason
    assert run["spent_usd"] == 0.00012 and run["summary"] == NEWS_RESULT["title"]
    assert result["brief"]["disruptions"][0]["source_id"] == "monid-1"
    assert result["sources"][-1]["monid_provider"] == "Crawl4AI"
    assert result["sources"][-1]["urls"] == [NEWS_URL]
    assert "discover" in claude.messages.create.call_args.kwargs["system"]
    assert len(runs(http, travel_data.NEWS)) == 2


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
