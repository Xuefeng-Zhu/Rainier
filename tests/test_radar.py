import importlib
import json
from unittest.mock import MagicMock

from anthropic.types import TextBlock, ToolUseBlock
import pytest
from fastapi.testclient import TestClient

from api.index import app

core = importlib.import_module("api.radar")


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


@pytest.fixture(autouse=True)
def reset_config(monkeypatch):
    monkeypatch.setattr(core, "_feed_cache", {})
    for name in ("TAVILY_API_KEY", "ANTHROPIC_API_KEY", "RADAR_FAKE_LLM", "RADAR_MODEL"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def sdk(monkeypatch):
    state = {"bulletin": BULLETIN, "extract_fails": False, "search_fails": False, "news": []}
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

    def search(**_):
        if state["search_fails"]:
            raise core.tavily_errors.ForbiddenError("Unavailable")
        return {"results": state["news"]}

    tavily.extract.side_effect = extract
    tavily.search.side_effect = search
    monkeypatch.setattr(core, "TavilyClient", tavily_client)
    monkeypatch.setattr(core.anthropic, "Anthropic", anthropic_client)
    return state, tavily, claude


def tool_call(name, args, call_id):
    response = MagicMock()
    response.content = [ToolUseBlock(type="tool_use", id=call_id, name=name, input=args)]
    return response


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
        assert client.get("/api/health").json() == {"ok": True, "demo_mode": True}
        assert "Sound Check" in client.get("/").text
        assert client.post("/api/radar", json={"trip": " "}).status_code == 422

        response = client.post("/api/radar", json={"trip": TRIP})
        assert response.status_code == 200
        first = response.json()
        assert set(first) == {
            "brief", "checked_at", "snapshot", "changed", "first_check", "demo_mode", "sources", "trace",
        }
        assert first["first_check"] and first["demo_mode"]
        assert first["checked_at"]
        assert first["changed"] == []
        relevant, elsewhere, news = first["brief"]["disruptions"]
        assert relevant["affects_user"] and relevant["source_url"] == WSF_URL
        assert relevant["source_id"] == "wsf" and not relevant["changed"]
        assert not elsewhere["affects_user"]
        assert news["source_url"] == NEWS_URL
        assert [row["tool"] for row in first["trace"]] == ["check_official_sources", "search_local_news"]
        assert [row["ok"] for row in first["sources"]] == [True, False, False, False, True]
        assert tavily.extract.call_count == tavily.search.call_count == 1
        assert tavily.search.call_args.kwargs["time_range"] == "week"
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
        assert third["brief"]["disruptions"][0]["changed"] is True
        assert "crew shortage" in third["brief"]["disruptions"][0]["summary"]
        assert tavily.extract.call_count == tavily.search.call_count == 2

    core.TavilyClient.assert_called_with(api_key="tvly-sandbox")
    claude.messages.create.assert_not_called()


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
    monkeypatch.setenv("TAVILY_API_KEY", "tavily-test")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    news_item = {**ITEM, "title": NEWS_RESULT["title"], "mode": "bridge", "source_url": NEWS_URL,
                 "source_id": "untrusted-id"}
    steps = [
        tool_call("check_official_sources", {}, "official"),
        tool_call("search_local_news", {"query": "SR 520 closure", "time_range": "day",
                                       "include_domains": ["wsdot.wa.gov"]}, "search"),
        tool_call("extract_page", {"url": NEWS_URL}, "extract"),
        tool_call("submit_brief", {**CLAUDE_BRIEF, "disruptions": [
            ITEM, {**ITEM, "title": "one sailing cancelled!"},
            {**ITEM, "title": "Made up", "source_url": "https://example.org"}, news_item,
        ]}, "submit"),
    ]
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
    assert [row["tool"] for row in result["trace"]] == [
        "check_official_sources", "search_local_news", "extract_page", "submit_brief",
    ]
    assert all(row["args_summary"] and row["ms"] >= 0 for row in result["trace"])
    assert [row["result_count"] for row in result["trace"][:3]] == [1, 1, 1]
    assert tavily.extract.call_args.kwargs["urls"] == [NEWS_URL]
    assert tavily.search.call_args.kwargs["query"] == "SR 520 closure"
    assert tavily.search.call_args.kwargs["time_range"] == "day"
    assert tavily.search.call_args.kwargs["include_domains"] == ["wsdot.wa.gov"]
    core.TavilyClient.assert_called_once_with(api_key="tavily-test")
    assert core.anthropic.Anthropic.call_args.kwargs["api_key"] == "claude-test"

    assert history[0]["model"] == "claude-haiku-5-5"
    assert history[0]["tool_choice"]["name"] == "check_official_sources"
    assert json.loads(history[0]["messages"][0]["content"]) == {"user_trip": TRIP}
    official = history[1]["messages"][-1]["content"][0]
    assert official["tool_use_id"] == "official"
    payload = json.loads(official["content"])
    assert payload["changed_since_last_check"] == ["wsf"]
    assert payload["pages"][0]["content"] == BULLETIN.strip()
    assert payload["pages"][1]["ok"] is False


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
    assert tavily.search.call_count == 1
    first, *_, last = claude.messages.create.call_args_list
    assert first.kwargs["model"] == "claude-sonnet-5-5"
    assert first.kwargs["tool_choice"]["type"] == last.kwargs["tool_choice"]["type"] == "auto"
    assert [tool["name"] for tool in last.kwargs["tools"]] == ["submit_brief"]
    assert last.kwargs["tools"][0]["strict"] is True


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


def test_missing_claude_key_has_a_useful_error(sdk):
    with TestClient(app) as client:
        response = client.post("/api/radar", json={"trip": TRIP})
    assert response.status_code == 503
    assert "ANTHROPIC_API_KEY" in response.json()["detail"]
    core.TavilyClient.assert_not_called()


def test_brief_ui_streams_demo_components_from_the_radar_result(monkeypatch):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    headline = 'Take the "next ferry".\nCheck the schedule.'
    result = {
        "brief": {**CLAUDE_BRIEF, "headline": headline, "disruptions": [{**ITEM, "changed": True}]},
        "sources": [{"id": "wsf", "url": WSF_URL, "ok": True}],
        "demo_mode": True,
    }
    with TestClient(app) as client:
        with client.stream("POST", "/api/brief-ui", json=result) as response:
            assert response.status_code == 200
            assert response.headers["content-type"].startswith("text/event-stream")
            events = [json.loads(line.removeprefix("data: ")) for line in response.iter_lines() if line]

    assert events[-1] == {"done": True}
    root, heading, status, steps, alert, link = [event["text"] for event in events[:-1]]
    assert root.startswith("root = Card(")
    assert heading == f"heading = Header({json.dumps(headline)})\n"
    assert 'Badge("Disrupted")' in status
    assert "List(" in steps and CLAUDE_BRIEF["advice"][0] in steps
    assert "Callout(" in alert and ITEM["summary"] in alert
    assert "Link(" in link and WSF_URL in link


def test_rate_limit_returns_429(monkeypatch):
    from fastapi.testclient import TestClient
    import api.index as index

    monkeypatch.delenv("RATE_LIMIT_DISABLED", raising=False)
    monkeypatch.setattr(index, "RATE_LIMITS", ((60, 2), (3600, 30)))
    index._hits.clear()
    client = TestClient(index.app)
    headers = {"x-forwarded-for": "203.0.113.9"}
    codes = [client.post("/api/radar", json={"trip": ""}, headers=headers).status_code for _ in range(3)]
    index._hits.clear()
    assert 429 not in codes[:2]
    assert codes[2] == 429
