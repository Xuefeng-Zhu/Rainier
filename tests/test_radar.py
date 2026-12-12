import importlib
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from api.index import app

core = importlib.import_module("api.radar")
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


@pytest.fixture(autouse=True)
def reset_config(monkeypatch):
    monkeypatch.setattr(core, "_feed_cache", None)
    for name in ("TAVILY_API_KEY", "ANTHROPIC_API_KEY", "RADAR_FAKE_LLM", "CLAUDE_MODEL"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def stub_http(monkeypatch):
    calls = []
    state = {"bulletin": BULLETIN, "extract_status": 200, "search_status": 200,
             "claude_text": json.dumps(CLAUDE_BRIEF)}

    def respond(url, *, json, headers, timeout):
        calls.append((url, headers, json))
        request = httpx.Request("POST", url)
        if url == f"{core.TAVILY}/extract":
            return httpx.Response(state["extract_status"], request=request, json={
                "results": [{"url": WSF_URL, "raw_content": state["bulletin"]}],
                "failed_results": [{"url": core.SOURCES[1]["url"]}],
            })
        if url == f"{core.TAVILY}/search":
            return httpx.Response(state["search_status"], request=request, json={"results": []})
        assert url == core.ANTHROPIC
        return httpx.Response(200, request=request, json={
            "content": [{"type": "text", "text": state["claude_text"]}],
        })

    monkeypatch.setattr(core.httpx, "post", respond)
    return calls, state


@pytest.mark.parametrize("opening,closing", [("", ""), ("```json\n", "\n```"), ("```\n", "\n```")])
def test_parse_claude_json(opening, closing):
    result = core.parse_claude_json(f"{opening}{json.dumps(CLAUDE_BRIEF)}{closing}")
    assert result.model_dump() == CLAUDE_BRIEF


def test_monitor_uses_last_successful_fingerprint():
    feeds = [{"id": "wsf", "hash": "new"}, {"id": "metro", "hash": None},
             {"id": "roads", "hash": "now-tracked"}, {"id": "bridges", "hash": "same"}]
    assert core.monitor(feeds, {}) == ({"wsf": "new", "roads": "now-tracked", "bridges": "same"}, [])
    previous = {"wsf": "old", "metro": "prior", "bridges": "same"}
    snapshot, changed = core.monitor(feeds, previous)
    assert snapshot == {"wsf": "new", "metro": "prior", "roads": "now-tracked", "bridges": "same"}
    assert changed == ["wsf"]


def test_demo_endpoint_caches_and_reports_monitor_changes(monkeypatch, stub_http):
    calls, state = stub_http
    now = [10]
    monkeypatch.setattr(core, "monotonic", lambda: now[0])
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")

    with TestClient(app) as client:
        assert client.get("/api/health").json() == {"ok": True, "demo_mode": True}
        assert client.get("/").status_code == 200
        assert client.post("/api/radar", json={"trip": " "}).status_code == 422

        response = client.post("/api/radar", json={"trip": TRIP})
        assert response.status_code == 200
        first = response.json()
        assert set(first) == {"brief", "checked_at", "snapshot", "changed", "first_check", "demo_mode", "sources"}
        assert first["first_check"] and first["demo_mode"]
        assert first["checked_at"]
        assert first["changed"] == []
        relevant, elsewhere = first["brief"]["disruptions"]
        assert relevant["affects_user"] and relevant["source_url"] == WSF_URL
        assert relevant["source_id"] == "wsf" and not relevant["changed"]
        assert not elsewhere["affects_user"]
        assert len(calls) == 4
        assert all(url.startswith(core.TAVILY) and "Authorization" not in headers for url, headers, _ in calls)
        assert all(payload["time_range"] == "week" and payload["include_domains"]
                   for url, _, payload in calls if url.endswith("/search"))
        assert {row["id"]: row["ok"] for row in first["sources"]} == {
            "wsf": True, "soundtransit": False, "metro": False, "wsdot_news": False,
            "roads": True, "bridges": True, "weather": True,
        }

        state["bulletin"] = BULLETIN.replace("vessel issue", "crew shortage")
        second = client.post("/api/radar", json={"trip": TRIP, "prev": first["snapshot"]}).json()
        assert not second["first_check"]
        assert second["snapshot"] == first["snapshot"]
        assert second["changed"] == []
        assert len(calls) == 4

        now[0] += 61
        third = client.post("/api/radar", json={"trip": TRIP, "prev": second["snapshot"]}).json()
        assert third["changed"] == ["wsf"]
        assert third["brief"]["disruptions"][0]["changed"] is True
        assert "crew shortage" in third["brief"]["disruptions"][0]["summary"]
        assert len(calls) == 8


def test_extract_failure_preserves_the_previous_hash(monkeypatch, stub_http):
    _, state = stub_http
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    state["extract_status"] = 502
    with TestClient(app) as client:
        response = client.post("/api/radar", json={"trip": TRIP, "prev": {"wsf": "old"}})
        assert response.status_code == 200
        result = response.json()
        assert result["snapshot"]["wsf"] == "old"
        assert result["changed"] == []
        assert result["sources"][0]["ok"] is False
        assert result["brief"]["status"] == "watch"


def test_real_endpoint_uses_claude_and_checks_citations(monkeypatch, stub_http):
    calls, state = stub_http
    monkeypatch.setenv("TAVILY_API_KEY", "tavily-test")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "claude-test")
    state["search_status"] = 502
    state["claude_text"] = json.dumps({
        **CLAUDE_BRIEF, "disruptions": [
            ITEM, {**ITEM, "title": "one sailing cancelled!"},
            {**ITEM, "title": "Made up", "source_url": "https://example.org"},
        ],
    })

    with TestClient(app) as client:
        response = client.post("/api/radar", json={"trip": TRIP, "prev": {"wsf": "old"}})
    assert response.status_code == 200
    result = response.json()
    assert result["brief"] == {**CLAUDE_BRIEF, "disruptions": [{**ITEM, "changed": True}]}
    assert result["changed"] == ["wsf"]
    assert result["demo_mode"] is False
    assert all(not source["ok"] for source in result["sources"] if source["id"] != "wsf")

    anth_url, headers, body = calls[-1]
    assert anth_url == core.ANTHROPIC and headers["x-api-key"] == "claude-test"
    assert body["model"] == "claude-sonnet-5-5"
    payload = json.loads(body["messages"][0]["content"])
    assert payload["user_trip"] == TRIP
    assert payload["changed_since_last_check"] == ["wsf"]
    assert payload["official_pages"][0]["content"] == BULLETIN.strip()
    assert "roads" in payload["unavailable_sources"]
    assert all(headers["Authorization"] == "Bearer tavily-test" for _, headers, _ in calls[:-1])


def test_missing_claude_key_has_a_useful_error(stub_http):
    calls, _ = stub_http
    with TestClient(app) as client:
        response = client.post("/api/radar", json={"trip": TRIP})
    assert response.status_code == 503
    assert "ANTHROPIC_API_KEY" in response.json()["detail"]
    assert not calls
