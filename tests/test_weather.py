from datetime import datetime
from unittest.mock import MagicMock

import pytest
from pydantic import ValidationError

from api import weather
from api.radar import Brief

TRIP = "Bainbridge → downtown Seattle, 7:55 am ferry"
NOW = datetime(2026, 12, 12, 6, tzinfo=weather.PT)
ALERT_URL = f"{weather.NWS}/alerts/urn:oid:test"
GRID_URL = f"{weather.NWS}/gridpoints/SEW/125,68"
HOURLY_URL = f"{GRID_URL}/forecast/hourly"
NORMAL_PERIOD = {
    "startTime": "2026-12-12T07:00:00-08:00", "endTime": "2026-12-12T08:00:00-08:00",
    "temperature": 8, "temperatureUnit": "C", "windSpeed": "15 to 25 mph",
    "probabilityOfPrecipitation": {"value": 85}, "shortForecast": "Rain and wind",
}


@pytest.fixture(autouse=True)
def empty_cache(monkeypatch):
    monkeypatch.setattr(weather, "_cache", {})


def response(payload):
    result = MagicMock()
    result.json.return_value = payload
    return result


def alert(event, *, severity="Moderate", until="2026-12-12T12:00:00-08:00"):
    return {"id": ALERT_URL, "properties": {
        "event": event, "areaDesc": "Central Puget Sound", "severity": severity,
        "ends": until, "expires": "2026-12-12T13:00:00-08:00",
        "description": "Wind gusts up to 40 mph.",
    }}


def test_nws_selects_departure_hour_and_grid_gust_and_caches_http(monkeypatch):
    now = [0]
    monkeypatch.setattr(weather, "monotonic", lambda: now[0])

    def get(url, *, headers, timeout):
        assert headers["User-Agent"].startswith("Rainier (")
        assert headers["Accept"] == "application/geo+json"
        assert timeout == 6
        if "/points/" in url:
            return response({"properties": {"forecastHourly": HOURLY_URL, "forecastGridData": GRID_URL}})
        if url == HOURLY_URL:
            return response({"properties": {"periods": [
                {**NORMAL_PERIOD, "startTime": "2026-12-12T06:00:00-08:00",
                 "endTime": NORMAL_PERIOD["startTime"], "temperature": 4},
                NORMAL_PERIOD,
                {**NORMAL_PERIOD, "startTime": NORMAL_PERIOD["endTime"],
                 "endTime": "2026-12-12T09:00:00-08:00", "temperature": 10},
            ]}})
        if url == GRID_URL:
            return response({"properties": {"windGust": {
                "uom": "wmoUnit:km_h-1",
                "values": [{"validTime": "2026-12-12T14:00:00Z/PT3H", "value": 64}],
            }}})
        assert url.startswith(f"{weather.NWS}/alerts/active?point=")
        return response({"features": [
            alert("Wind Advisory"),
            alert("Expired Flood Warning", severity="Extreme", until="2026-12-12T07:30:00-08:00"),
        ]})

    mocked = MagicMock(side_effect=get)
    monkeypatch.setattr(weather.requests, "get", mocked)
    latest = weather.check_weather(TRIP, NOW)
    assert [row.label for row in latest.weather] == ["Bainbridge", "Downtown Seattle"]
    assert latest.weather[0].model_dump(mode="json") == {
        "label": "Bainbridge", "time": "2026-12-12T07:00:00-08:00", "temp_f": 46,
        "wind_mph": 25, "gust_mph": 40, "precip_pct": 85, "summary": "Rain and wind",
        "source_url": HOURLY_URL,
    }
    assert [(row["title"], row["severity"], row["source_url"]) for row in latest.alerts] == [
        ("Wind Advisory", "moderate", ALERT_URL),
    ]
    assert all(feed["ok"] for feed in latest.feeds)
    bainbridge_hours = [row for row in latest.hourly if row["label"] == "Bainbridge"]
    assert [(row["time"], row["end_time"], row["temp_f"]) for row in bainbridge_hours] == [
        ("2026-12-12T06:00:00-08:00", "2026-12-12T07:00:00-08:00", 39),
        ("2026-12-12T07:00:00-08:00", "2026-12-12T08:00:00-08:00", 46),
        ("2026-12-12T08:00:00-08:00", "2026-12-12T09:00:00-08:00", 50),
    ]
    call_count = mocked.call_count
    now[0] += 599
    repeated = weather.check_weather(TRIP, NOW)
    assert repeated.weather == latest.weather and repeated.alerts == latest.alerts
    assert mocked.call_count == call_count
    now[0] += 2
    weather.check_weather(TRIP, NOW)
    assert mocked.call_count > call_count


def test_nws_partial_failure_preserves_available_alerts_and_forecasts(monkeypatch):
    origin, destination = weather.trip_points(TRIP)

    def get(url, **_):
        if url == f"{weather.NWS}/points/{origin.coords}" or url.endswith(f"point={destination.coords}"):
            raise weather.requests.Timeout
        if url.endswith(f"point={origin.coords}"):
            return response({"features": [None, alert("Special Marine Warning", severity="Extreme")]})
        if url == HOURLY_URL:
            return response({"properties": {"periods": [
                None, {**NORMAL_PERIOD, "windGust": {"unitCode": "wmoUnit:m_s-1", "value": 18},
                       "probabilityOfPrecipitation": {"value": None}},
            ]}})
        if url == GRID_URL:
            return response(None)
        return response({"properties": {"forecastHourly": HOURLY_URL, "forecastGridData": GRID_URL}})

    monkeypatch.setattr(weather.requests, "get", get)
    result = weather.check_weather(TRIP, NOW)
    assert len(result.weather) == 1
    assert result.weather[0].label == destination.label and result.weather[0].gust_mph == 40
    assert result.weather[0].precip_pct is None
    assert result.alerts[0]["severity"] == "severe"
    assert {row["id"]: row["ok"] for row in result.feeds} == {
        "nws-alerts-bainbridge": True, "nws-forecast-bainbridge": False,
        "nws-alerts-downtown-seattle": False, "nws-forecast-downtown-seattle": True,
    }


def test_weather_departure_and_point_aliases():
    trip = "Redmond Technology to SLU via SR 520 tomorrow 17:20"
    assert [row.label for row in weather.trip_points(trip)] == ["Redmond", "South Lake Union"]
    assert weather.departure_time(trip, NOW).isoformat() == "2026-12-13T17:20:00-08:00"
    assert weather.departure_time(TRIP, NOW.replace(hour=8)).day == 13
    assert weather.departure_time(TRIP + " today", NOW.replace(hour=8)).day == 12


def test_departure_lighting_changes_within_the_sunset_forecast_hour():
    trip = "Bainbridge to Seattle at {} today"
    before = weather.departure_time(trip.format("4:10 pm"), NOW)
    after = weather.departure_time(trip.format("4:30 pm"), NOW)
    assert not weather.departure_is_night(trip, before)
    assert weather.departure_is_night(trip, after)
    assert weather.departure_is_night("Unknown route", NOW)
    assert not weather.departure_is_night(trip, after.replace(month=7))


def test_weather_and_hazard_schema_validates_brief_with_empty_or_cited_data():
    brief = {"status": "clear", "headline": "Trip brief", "advice": ["Check the schedule."], "disruptions": []}
    empty = Brief.model_validate(brief)
    assert empty.weather == empty.hazards == []
    forecast, hazards = weather.demo_weather(TRIP, True)
    data = {**brief, "weather": forecast, "hazards": hazards}
    assert Brief.model_validate(data).hazards[0].title == "Wind Advisory"
    for field, changes in [
        ("weather", {"precip_pct": 105}), ("weather", {"gust_mph": -2}),
        ("weather", {"time": "2026-12-12T07:00:00"}),
        ("hazards", {"severity": "extreme"}), ("hazards", {"source_url": "javascript:alert(1)"}),
        ("hazards", {"impact": ""}),
    ]:
        row = {**data[field][0].model_dump(), **changes}
        with pytest.raises(ValidationError):
            Brief.model_validate({**data, field: [row]})


def test_weekday_evening_uses_a_local_evening_departure():
    trip = "Bainbridge Island ferry to Seattle, then walk to Climate Pledge Arena, Saturday evening"
    now = NOW.replace(hour=13, minute=36)
    departure = weather.departure_time(trip, now)
    assert departure.weekday() == 5 and departure.hour == 18 and departure.minute == 0
    assert weather.departure_time(trip + " at 7:30 pm", now).hour == 19
