"""Departure forecasts and active alerts from the National Weather Service."""

import re
from calendar import month_abbr, month_name
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from threading import Lock
from time import monotonic
from typing import Annotated, Literal
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import requests
from astral import Observer
from astral.sun import daylight
from pydantic import AwareDatetime, BaseModel, Field, HttpUrl, StringConstraints, ValidationError

NWS = "https://api.weather.gov"
HEADERS = {
    "User-Agent": "Rainier (github.com/Xuefeng-Zhu/sound-check)",
    "Accept": "application/geo+json",
}
TIMEOUT = 6
CACHE_SECONDS = 600
PT = ZoneInfo("America/Los_Angeles")
HAZARD_DOMAINS = ("wsdot.wa.gov", "wsdot.com", "soundtransit.org", "kingcounty.gov", "weather.gov")

ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=180)]
Severity = Literal["minor", "moderate", "severe"]


class WeatherPoint(BaseModel):
    label: ShortText
    time: AwareDatetime
    temp_f: int = Field(ge=-100, le=150)
    wind_mph: int | None = Field(ge=0, le=300)
    gust_mph: int | None = Field(ge=0, le=300)
    precip_pct: int | None = Field(ge=0, le=100)
    summary: ShortText
    source_url: HttpUrl


class Hazard(BaseModel):
    title: ShortText
    severity: Severity
    area: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
    until: AwareDatetime | None
    impact: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    source_url: HttpUrl
    starts_at: AwareDatetime | None = Field(default=None, exclude_if=lambda value: value is None)


@dataclass(frozen=True)
class Point:
    label: str
    coords: str
    aliases: tuple[str, ...] = ()


# Terminal coordinates for ferry trips and neighborhood centers for land trips.
POINTS = (
    Point("Bainbridge", "47.6227,-122.5092", ("bainbridge island", "winslow")),
    Point("Downtown Seattle", "47.6028,-122.3386", ("seattle", "colman dock", "coleman dock", "pier 50", "seattle ferry terminal")),
    Point("South Lake Union", "47.6230,-122.3370", ("slu",)),
    Point("Westlake", "47.6114,-122.3375", ("westlake station",)),
    Point("Pioneer Square", "47.6000,-122.3310", ("king street station", "international district", "chinatown")),
    Point("West Seattle", "47.5612,-122.3867", ("alaska junction",)),
    Point("Fauntleroy", "47.5235,-122.3932"),
    Point("Vashon", "47.5101,-122.4630", ("vashon island",)),
    Point("Southworth", "47.5120,-122.5012"),
    Point("Bremerton", "47.5618,-122.6255"),
    Point("Kingston", "47.7946,-122.4955"),
    Point("Edmonds", "47.8139,-122.3856"),
    Point("Clinton", "47.9769,-122.3526", ("whidbey", "whidbey island")),
    Point("Mukilteo", "47.9501,-122.2971"),
    Point("Port Townsend", "48.1124,-122.7555"),
    Point("Coupeville", "48.1595,-122.6728"),
    Point("Anacortes", "48.5065,-122.6757"),
    Point("Friday Harbor", "48.5341,-123.0143", ("san juan", "san juan islands")),
    Point("Orcas", "48.5981,-122.9441", ("orcas island",)),
    Point("Tahlequah", "47.3321,-122.5070"),
    Point("Point Defiance", "47.3042,-122.5138"),
    Point("Tacoma", "47.2529,-122.4443"),
    Point("Redmond", "47.6740,-122.1215", ("redmond technology", "downtown redmond", "overlake")),
    Point("Bellevue", "47.6101,-122.2015", ("downtown bellevue", "bellevue downtown", "south bellevue")),
    Point("Mercer Island", "47.5707,-122.2221"),
    Point("SeaTac", "47.4502,-122.3088", ("sea tac", "sea tac airport", "seatac airport")),
    Point("Angle Lake", "47.4229,-122.2970"),
    Point("Northgate", "47.7032,-122.3277"),
    Point("Lynnwood", "47.8149,-122.2942"),
)
_ALIASES = {name.casefold(): point for point in POINTS for name in (point.label, *point.aliases)}
_PLACE = re.compile(r"\b(?:" + "|".join(map(re.escape, sorted(_ALIASES, key=len, reverse=True))) + r")\b", re.I)
_ROUTE = re.compile(r"\s*(?:→|->)\s*|\s+to\s+", re.I)
_CLOCK = re.compile(r"\b(\d{1,2})(?::([0-5]\d))?\s*([ap])\.?\s*m\.?\b|\b([01]?\d|2[0-3]):([0-5]\d)\b", re.I)
_DAY = re.compile(r"\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b", re.I)
_MONTHS = {name.casefold(): i for names in (month_name, month_abbr) for i, name in enumerate(names) if i}
_NAMED_DATE = re.compile(
    r"\b(" + "|".join(_MONTHS) + r")\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b", re.I,
)
_NUMERIC_DATE = re.compile(r"\b(\d{1,2})/(\d{1,2})(?:/(\d{4}))?\b")


def route_endpoints(trip: str) -> list[Point | None]:
    before, *after = re.split(r"\bfrom\s+", trip, maxsplit=1, flags=re.I)
    origin, *destination = _ROUTE.split(after[0] if after else before, maxsplit=1)
    if not destination and after:
        destination = [before]
    sections = [origin, *destination]
    sections = [re.split(r"\s+via\s+", section, maxsplit=1, flags=re.I)[0] for section in sections]
    return [_ALIASES[match[0].casefold()] if (match := _PLACE.search(section)) else None
            for section in sections]


def trip_points(trip: str) -> list[Point]:
    return list(dict.fromkeys(point for point in route_endpoints(trip) if point is not None))


def departure_time(trip: str, now: datetime) -> datetime:
    now = now.astimezone(PT)
    day = now.date()
    explicit_day = True
    iso = re.search(r"\b\d{4}-\d{2}-\d{2}\b", trip)
    named = _NAMED_DATE.search(trip)
    numeric = _NUMERIC_DATE.search(trip)
    if iso:
        try:
            day = datetime.fromisoformat(iso[0]).date()
        except ValueError:
            explicit_day = False
    elif match := named or numeric:
        month = _MONTHS[match[1].casefold()] if named else int(match[1])
        year = int(match[3]) if match[3] else day.year + ((month, int(match[2])) < (day.month, day.day))
        try:
            day = date(year, month, int(match[2]))
        except ValueError:
            explicit_day = False
    elif re.search(r"\btomorrow\b", trip, re.I):
        day += timedelta(days=1)
    elif match := _DAY.search(trip):
        day += timedelta(days=("monday tuesday wednesday thursday friday saturday sunday".split()
                               .index(match[0].lower()) - day.weekday()) % 7)
    else:
        explicit_day = bool(re.search(r"\b(?:today|tonight)\b", trip, re.I))

    clock = _CLOCK.search(trip)
    if clock and clock[3] and 1 <= int(clock[1]) <= 12:
        hour, minute = int(clock[1]) % 12 + (12 if clock[3].lower() == "p" else 0), int(clock[2] or 0)
    elif clock and clock[4]:
        hour, minute = int(clock[4]), int(clock[5])
    elif re.search(r"\b(?:evening|tonight)\b", trip, re.I):
        hour, minute = 18, 0
    else:
        hour, minute = now.hour, now.minute
    departure = now.replace(year=day.year, month=day.month, day=day.day, hour=hour, minute=minute,
                            second=0, microsecond=0)
    if clock and not explicit_day and departure < now.replace(second=0, microsecond=0):
        departure += timedelta(days=1)
    return departure


def departure_daylight(trip: str, day: date) -> tuple[datetime, datetime] | None:
    point = next(iter(trip_points(trip)), _ALIASES["seattle"])
    latitude, longitude = map(float, point.coords.split(","))
    try:
        return daylight(Observer(latitude, longitude), date=day, tzinfo=PT)
    except (OverflowError, ValueError):
        return None


def departure_is_night(trip: str, departure: datetime) -> bool:
    local = departure.astimezone(PT)
    hours = departure_daylight(trip, local.date())
    return hours is not None and not hours[0] <= local < hours[1]


_cache: dict[str, tuple[float, dict]] = {}
_cache_lock = Lock()


def official_url(value: object, domains: tuple[str, ...]) -> bool:
    if not isinstance(value, str):
        return False
    try:
        url = urlsplit(value)
        host = url.hostname or ""
        return (url.scheme in {"http", "https"} and url.username is None and url.port in {None, 80, 443}
                and any(host == domain or host.endswith("." + domain) for domain in domains))
    except ValueError:
        return False


def nws_json(url: str) -> dict:
    if not official_url(url, ("api.weather.gov",)) or not url.startswith(NWS + "/"):
        return {}
    with _cache_lock:
        if (entry := _cache.get(url)) and entry[0] > monotonic():
            return entry[1]
    try:
        response = requests.get(url, headers=HEADERS, timeout=TIMEOUT)
        response.raise_for_status()
        data = response.json()
    except (requests.RequestException, ValueError):
        return {}
    if not isinstance(data, dict) or ("properties" not in data and "features" not in data):
        return {}
    with _cache_lock:
        _cache[url] = (monotonic() + CACHE_SECONDS, data)
        if len(_cache) > 256:
            del _cache[min(_cache, key=lambda key: _cache[key][0])]
    return data


def fields(value: object) -> dict:
    return value if isinstance(value, dict) else {}


def rows(value: object) -> list[dict]:
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def timestamp(value: object) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(value)
        return parsed if parsed.tzinfo else None
    except (TypeError, ValueError):
        return None


def quantity(value: object) -> float | None:
    value = fields(value).get("value") if isinstance(value, dict) else value
    return value if type(value) in (int, float) and -10000 <= value <= 10000 else None


def mph(value: object, unit: str = "") -> int | None:
    if isinstance(value, str):
        # For a speed range, report its upper bound.
        speed = re.fullmatch(r"(?:\d{1,3}(?:\.\d+)?\s*(?:to|-)\s*)?(\d{1,3}(?:\.\d+)?)\s*mph",
                             value.strip(), re.I)
        return round(float(speed[1])) if speed else None
    unit = str(fields(value).get("unitCode") or unit).split(":")[-1]
    speed = quantity(value)
    scale = {"": 1, "mi_h-1": 1, "km_h-1": .621371, "m_s-1": 2.23694, "kt": 1.15078}.get(unit)
    return round(speed * scale) if speed is not None and scale is not None else None


def grid_gust(grid: dict, departure: datetime) -> int | None:
    gust = fields(fields(grid.get("properties")).get("windGust"))
    for row in rows(gust.get("values")):
        start, _, duration = str(row.get("validTime", "")).partition("/")
        start = timestamp(start)
        interval = re.fullmatch(r"P(?:(\d{1,3})D)?(?:T(?:(\d{1,3})H)?(?:(\d{1,3})M)?)?", duration)
        if start and interval:
            days, hours, minutes = (int(value or 0) for value in interval.groups())
            if timedelta() <= departure - start < timedelta(days=days, hours=hours, minutes=minutes):
                return mph(row.get("value"), gust.get("uom", ""))
    return None


def forecast_window(point: Point, url: str, forecast: dict, grid: dict,
                    earliest: datetime, latest: datetime, departure: datetime) -> Iterator[tuple[datetime, WeatherPoint]]:
    for row in rows(fields(forecast.get("properties")).get("periods")):
        start, end = timestamp(row.get("startTime")), timestamp(row.get("endTime"))
        if not start:
            continue
        end = end or start + timedelta(hours=1)
        if start > latest or end <= earliest or end <= start:
            continue
        temperature = row.get("temperature")
        temp = quantity(temperature)
        precip = quantity(row.get("probabilityOfPrecipitation"))
        gust = mph(row.get("windGust"))
        if temp is None:
            continue
        if fields(temperature).get("unitCode") == "wmoUnit:degC" or row.get("temperatureUnit") == "C":
            temp = temp * 9 / 5 + 32
        try:
            reading = WeatherPoint(
                label=point.label, time=start, temp_f=round(temp), wind_mph=mph(row.get("windSpeed")),
                gust_mph=gust if gust is not None else grid_gust(
                    grid, departure if start <= departure < end else max(start, earliest)),
                precip_pct=round(precip) if precip is not None else None,
                summary=row.get("shortForecast"), source_url=url,
            )
        except ValidationError:
            continue
        yield end, reading


def point_alerts(data: dict, point: Point, list_url: str, departure: datetime, now: datetime) -> list[dict]:
    alerts = []
    for row in rows(data.get("features")):
        props = fields(row.get("properties"))
        starts = timestamp(props.get("onset")) or timestamp(props.get("effective"))
        until = timestamp(props.get("ends")) or timestamp(props.get("expires"))
        if (starts and starts > departure) or (until and until <= max(now, departure)):
            continue
        url = row.get("id") or props.get("id")
        if not official_url(url, ("api.weather.gov",)):
            # Without an individual alert URL, the point response is the citation.
            url = list_url
        severity = str(props.get("severity", "")).lower()
        severity = {"extreme": "severe", "unknown": "moderate"}.get(severity, severity)
        if severity not in {"minor", "moderate", "severe"}:
            severity = "moderate"
        try:
            hazard = Hazard(
                title=props.get("event"), severity=severity, area=str(props.get("areaDesc") or point.label)[:600],
                starts_at=starts, until=until, impact=f"This alert covers the {point.label} area during your trip.",
                source_url=url,
            )
        except ValidationError:
            continue
        alerts.append({**hazard.model_dump(mode="json"), "description": str(props.get("description") or "")[:1800]})
    return alerts


@dataclass
class WeatherCheck:
    weather: list[WeatherPoint]
    alerts: list[dict]
    feeds: list[dict]
    departure: datetime
    hourly: list[dict] = field(default_factory=list)


def check_weather(trip: str, now: datetime) -> WeatherCheck:
    endpoints = route_endpoints(trip)
    points = list(dict.fromkeys(point for point in endpoints if point is not None))
    departure = departure_time(trip, now)
    forecasts, alerts, feeds, hourly = [], {}, [], []
    departure_utc = departure.astimezone(timezone.utc)
    earliest = departure_utc - timedelta(hours=2)
    latest = departure_utc + timedelta(hours=4)

    def feed(kind: str, label: str, url: str | None, ok: bool, items: list[dict]) -> None:
        source_id = f"nws-{kind}-{label}".lower().replace(" ", "-")
        feeds.append({"id": source_id, "name": f"NWS {kind} · {label}",
                      "url": url, "ok": ok, "items": items, "hash": None})

    if not points:
        feed("forecast", "trip endpoints", None, False, [])
        feed("alerts", "trip endpoints", None, False, [])
        return WeatherCheck(forecasts, [], feeds, departure)
    if len(endpoints) == 2:
        for endpoint, label in zip(endpoints, ("trip origin", "trip destination")):
            if endpoint is None:
                feed("forecast", label, None, False, [])
                feed("alerts", label, None, False, [])

    with ThreadPoolExecutor(max_workers=8) as pool:
        fetches = {}

        def fetch(url: str):
            if url not in fetches:
                fetches[url] = pool.submit(nws_json, url)
            return fetches[url]

        alert_urls = [f"{NWS}/alerts/active?point={point.coords}" for point in points]
        active = [fetch(url) for url in alert_urls]
        locations = [fetch(f"{NWS}/points/{point.coords}") for point in points]
        jobs = []
        for location in locations:
            urls = fields(location.result().get("properties"))
            hourly_url = urls.get("forecastHourly")
            if not official_url(hourly_url, ("api.weather.gov",)):
                jobs.append(None)
                continue
            grid_url = urls.get("forecastGridData")
            grid_url = grid_url if official_url(grid_url, ("api.weather.gov",)) else None
            jobs.append((hourly_url, fetch(hourly_url), grid_url, fetch(grid_url) if grid_url else None))

        for point, alert_url, future, job in zip(points, alert_urls, active, jobs):
            alert_data = future.result()
            items = point_alerts(alert_data, point, alert_url, departure, now)
            for item in items:
                alerts.setdefault((item["source_url"], item["title"]), item)
            feed("alerts", point.label, alert_url, isinstance(alert_data.get("features"), list),
                 [{"url": alert_url}, *({"url": item["source_url"]} for item in items)])

            url, forecast, grid_url, grid = job if job else (None, None, None, None)
            grid_data = grid.result() if grid else {}
            periods = list(forecast_window(
                point, url, forecast.result(), grid_data, earliest, latest, departure_utc,
            )) if job else []
            weather = next((row for end, row in periods if row.time <= departure_utc < end), None)
            hourly.extend({**row.model_dump(mode="json"), "end_time": end.isoformat()} for end, row in periods)
            if weather:
                forecasts.append(weather)
            feed("forecast", point.label, url, weather is not None, [{"url": url}] if weather else [])
            if weather and grid_url and not grid_data and weather.gust_mph is None:
                feed("wind gusts", point.label, grid_url, False, [])

    return WeatherCheck(forecasts, list(alerts.values()), feeds, departure, hourly)


DEMO_WIND_TITLE = "Sea/BI - 7:55 am sailing cancelled due to high winds"
DEMO_DEPARTURE = datetime(2026, 12, 12, 7, 55, tzinfo=PT)


def demo_weather(trip: str, windy: bool, at: datetime = DEMO_DEPARTURE) -> tuple[list[WeatherPoint], list[Hazard]]:
    forecasts = [
        WeatherPoint(
            label=point.label, time=at.replace(minute=0), temp_f=46 + index,
            wind_mph=(25 - 5 * index) if windy else 7 + index, gust_mph=(40 - 5 * index) if windy else None,
            precip_pct=(85 - 10 * index) if windy else 15, summary="Windy with rain" if windy else "Mostly cloudy",
            source_url=f"https://forecast.weather.gov/MapClick.php?lat={point.coords.split(',')[0]}&lon={point.coords.split(',')[1]}",
        )
        for index, point in enumerate(trip_points(trip))
    ]
    hazards = [Hazard(
        title="Wind Advisory", severity="moderate", area="Central Puget Sound",
        until=at.replace(minute=0) + timedelta(hours=5),
        impact="Gusts up to 40 mph can disrupt the Bainbridge crossing and affect nearby ferry alternatives.",
        source_url="https://www.weather.gov/sew/",
    )] if windy else []
    return forecasts, hazards
