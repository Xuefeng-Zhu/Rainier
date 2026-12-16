from collections import OrderedDict
from decimal import Decimal
from unittest.mock import Mock

import pytest
import requests

from api import monid

PROVIDER = "serpapi"
ENDPOINT = "/google/events"
PRICE = {"type": "PER_CALL", "amount": {"value": "0.015", "currency": "USD"}}
CANDIDATE = {"provider": PROVIDER, "endpoint": ENDPOINT, "providerName": "SerpApi", "price": PRICE}
SCHEMA = {"type": "object", "properties": {"query": {"type": "string"}, "limit": {"type": "integer"}}}
OUTPUT = {"events": [{"title": "Home match", "link": "https://www.lumenfield.com/events-tickets/event-calendar"}]}


def reply(status, body):
    response = Mock(status_code=status)
    response.json.return_value = body
    return response


@pytest.fixture
def http(monkeypatch):
    for key in ("MONID_API_KEY", "MONID_MAX_RUN_USD", "MONID_MAX_CHECK_USD", "MONID_MAX_RUNS_PER_CHECK", "RADAR_FAKE_MONID"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr(monid, "_cache", OrderedDict())
    http = Mock(side_effect=AssertionError("Unexpected Monid request"))
    monkeypatch.setattr(monid.requests, "request", http)
    return http


def test_metadata_cache_sync_run_and_balance(http, monkeypatch):
    clock = [100]
    monkeypatch.setattr(monid, "monotonic", lambda: clock[0])
    client = monid.MonidClient("test")
    discover = {"results": [CANDIDATE]}
    inspect = {**CANDIDATE, "inputSchema": SCHEMA}
    result = {"output": OUTPUT, "providerResponse": {"httpStatus": 200}}
    wallet = {"balance": {"value": "1.00", "currency": "USD"}}
    http.side_effect = [reply(200, body) for body in (discover, inspect, result, wallet, discover, inspect)]
    assert client.discover("Seattle events") == discover
    assert client.inspect(PROVIDER, ENDPOINT) == inspect
    assert monid.MonidClient("test").discover("Seattle events") == discover
    assert client.inspect(PROVIDER, ENDPOINT) == inspect
    assert client.run(PROVIDER, ENDPOINT, {"query": "Seattle"}) == result
    assert client.balance() == wallet
    assert http.call_count == 4
    assert http.call_args_list[0].kwargs["headers"] == {"Authorization": "Bearer test"}
    assert http.call_args_list[2].kwargs["json"] == {
        "provider": PROVIDER, "endpoint": ENDPOINT, "input": {"query": "Seattle"},
    }
    clock[0] += monid.CACHE_TTL + 1
    assert client.discover("Seattle events") == discover
    assert client.inspect(PROVIDER, ENDPOINT) == inspect
    assert http.call_count == 6


def test_async_run_polls_until_completed(http, monkeypatch):
    delay = Mock()
    monkeypatch.setattr(monid, "sleep", delay)
    http.side_effect = [
        reply(202, {"runId": "run-42"}), reply(200, {"status": "RUNNING"}),
        reply(200, {"status": "COMPLETED", "result": {"output": OUTPUT}}),
    ]
    assert monid.MonidClient("test").run(PROVIDER, ENDPOINT, {})["output"] == OUTPUT
    assert http.call_args.args == ("GET", monid.BASE_URL + "/v1/runs/run-42")
    assert [call.args for call in delay.call_args_list] == [(1,), (1.6,)]


@pytest.mark.parametrize(("response", "status", "possibly_billed"), [
    (reply(401, {"code": "UNAUTHORIZED", "message": "secret"}), "unauthorized", False),
    (reply(402, {"code": "INSUFFICIENT_BALANCE", "message": "secret"}), "insufficient_balance", False),
    (reply(408, {"code": "TIMEOUT", "message": "secret"}), "timeout", True),
    (requests.Timeout("secret"), "timeout", True),
])
def test_run_errors_are_safe_and_never_retried(http, response, status, possibly_billed):
    http.side_effect = [response]
    with pytest.raises(monid.MonidError) as error:
        monid.MonidClient("test").run(PROVIDER, ENDPOINT, {})
    assert error.value.status == status
    assert error.value.possibly_billed is possibly_billed
    assert "secret" not in str(error.value)
    assert http.call_count == 1


@pytest.mark.parametrize("terminal", ["FAILED", "RUNNING"])
def test_poll_ends_on_failure_or_budget(http, monkeypatch, terminal):
    clock = [100]
    monkeypatch.setattr(monid, "monotonic", lambda: clock[0])

    def advance(seconds):
        clock[0] += seconds

    monkeypatch.setattr(monid, "sleep", advance)
    http.side_effect = [reply(202, {"runId": "run-42"}), reply(200, {"status": terminal})]
    with pytest.raises(monid.MonidError) as error:
        monid.MonidClient("test").run(PROVIDER, ENDPOINT, {}, deadline=102)
    assert error.value.status == ("failed" if terminal == "FAILED" else "timeout")
    assert error.value.possibly_billed == (terminal == "RUNNING")
    assert http.call_count == 2


@pytest.mark.parametrize(("price", "count", "expected"), [
    (PRICE, None, "0.015"),
    ({"type": "PER_CALL", "amount": 0.003, "currency": "USD"}, None, "0.003"),
    ({"type": "PER_RESULT", "amount": {"value": "0.003"}, "flatFee": {"value": "0.01"}}, 5, "0.025"),
    ({"type": "PER_UNIT", "amount": {"value": "0.003"}}, 5, "0.015"),
    ({"type": "TIERED", "amount": {"value": "0.015"},
      "tiers": [{"type": "SETUP_FEE", "amount": {"value": "0.001"}}]}, None, "0.016"),
])
def test_prices(price, count, expected):
    assert monid.price_estimate(price, count) == Decimal(expected)


def test_run_guard_requires_inspect_count_and_price_and_limits_attempts(http, monkeypatch):
    monkeypatch.setenv("MONID_MAX_RUNS_PER_CHECK", "1")
    check = monid.MonidCheck(monid.MonidClient("test"))
    price = {"type": "PER_RESULT", "amount": {"value": "0.003"}, "flatFee": {"value": "0.01"}}
    http.side_effect = [
        reply(200, {"results": [CANDIDATE]}),
        reply(200, {**CANDIDATE, "inputSchema": SCHEMA, "price": price}),
        reply(200, {"output": OUTPUT}),
    ]
    selection = {"provider": PROVIDER, "endpoint": ENDPOINT, "reason": "Check for nearby crowds."}

    def call(step, **args):
        return check.call(step, args, deadline=monid.monotonic() + 20)

    call("discover", query="Lumen Field events")
    assert call("run", **selection, input={"limit": 1})["status"] == "skipped"
    call("inspect", **selection)
    assert call("run", **selection, input={}, expected_items=1)["status"] == "skipped"
    assert call("run", **selection, input={"limit": 5}, expected_items=5)["status"] == "skipped"
    assert "exceeds the $0.02 per-run cap" in check.trace[-1]["skipped_reason"]
    assert http.call_count == 2
    assert call("run", **selection, input={"limit": 2}, expected_items=2)["status"] == "completed"
    assert check.trace[-1]["spent_usd"] == 0.016
    assert call("run", **selection, input={"limit": 2}, expected_items=2)["status"] == "cached"
    assert check.trace[-1]["spent_usd"] == 0
    assert call("run", **selection, input={"limit": 1}, expected_items=1)["status"] == "skipped"
    assert http.call_count == 3


def test_feature_off_without_key(http):
    assert monid.live_client() is None
    http.assert_not_called()


def test_long_event_poll_succeeds_and_records_settled_cost(http, monkeypatch):
    clock = [100.0]
    progress = Mock()
    monkeypatch.setattr(monid, "monotonic", lambda: clock[0])

    def advance(seconds):
        clock[0] += seconds

    monkeypatch.setattr(monid, "sleep", advance)
    http.side_effect = [
        reply(200, CANDIDATE), reply(202, {"runId": "run-42"}),
        *[reply(200, {"status": "RUNNING"}) for _ in range(7)],
        reply(200, {"status": "COMPLETED", "output": OUTPUT, "cost": {"value": 0.015, "currency": "USD"}}),
    ]
    check = monid.MonidCheck(monid.MonidClient("test"), progress)
    result = check.lookup((PROVIDER, ENDPOINT), {}, "Venue schedule", deadline=170)
    assert clock[0] > 120
    assert result["status"] == "completed"
    assert check.trace[-1]["polls"] == 8
    assert check.trace[-1]["spent_usd"] == 0.015
    assert any(call.args[0]["status"] == "polling" for call in progress.call_args_list)


def test_unconfirmed_charge_reserves_total_cap_but_is_not_counted_as_spend(http, monkeypatch):
    monkeypatch.setenv("MONID_MAX_CHECK_USD", "0.02")
    http.side_effect = [reply(200, CANDIDATE), requests.Timeout(), reply(200, {"output": OUTPUT})]
    check = monid.MonidCheck(monid.MonidClient("test"))
    first = check.lookup((PROVIDER, ENDPOINT), {"q": "Seattle"}, "Venue schedule", deadline=monid.monotonic() + 25)
    second = check.lookup((PROVIDER, ENDPOINT), {"q": "Tacoma"}, "Another schedule", deadline=monid.monotonic() + 25)
    assert first["status"] == "timeout" and second["status"] == "skipped"
    assert check.trace[-2]["possibly_billed_usd"] == 0.015
    assert check.trace[-2]["spent_usd"] == 0
    assert "per-check cap" in check.trace[-1]["skipped_reason"]
    assert http.call_count == 2
