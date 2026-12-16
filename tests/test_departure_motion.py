"""Mobile browser checks. Run with Playwright and its WebKit browser installed."""

import json
import struct
from copy import deepcopy
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import urlopen

import pytest
from fastapi.testclient import TestClient

from api.index import app
from api.radar import DEMO_TRIP, demo_disruption

playwright = pytest.importorskip("playwright.sync_api")
PUBLIC = Path(__file__).resolve().parents[1] / "public"
ORIGIN = "https://sound-check.test"


@pytest.fixture(scope="module")
def webkit():
    with playwright.sync_playwright() as browser_tools:
        engine = browser_tools.webkit
        if not Path(engine.executable_path).exists():
            pytest.skip("Install the Playwright WebKit browser to run the mobile checks")
        browser = engine.launch()
        yield browser
        browser.close()


def test_openui_patches_keep_existing_components_mounted(webkit, monkeypatch):
    monkeypatch.setenv("RADAR_FAKE_LLM", "1")
    monkeypatch.setenv("RATE_LIMIT_DISABLED", "1")
    result = demo_disruption()
    refreshed = deepcopy(result)
    refreshed["brief"].update(headline="Updated checked headline", weather=[])
    refreshed["monitor"] = {"changed_count": 1, "sources": []}
    radars = iter([result, refreshed, refreshed])
    requests = []
    modules, cdn_errors = {}, []
    page = webkit.new_page(viewport={"width": 390, "height": 844}, reduced_motion="reduce")

    def cdn(route):
        url = route.request.url
        if url not in modules:
            try:
                with urlopen(url, timeout=10) as response:
                    modules[url] = response.read()
            except (URLError, TimeoutError) as error:
                cdn_errors.append(f"{url}: {error}")
                route.abort()
                return
        route.fulfill(body=modules[url], content_type="text/javascript", headers={"Access-Control-Allow-Origin": "*"})

    def layout(route):
        path = urlsplit(route.request.url).path
        requests.append(path)
        if path.endswith("/patch") and requests.count(path) == 2:
            events = [
                {"text": 'map = SoundMap(["Unverified", "Seattle"], ["ferry"], [0], $route)\n'},
                {"done": True},
            ]
            route.fulfill(content_type="text/event-stream",
                          body="".join(f"data: {json.dumps(event)}\n\n" for event in events))
            return
        response = client.post(path, json=route.request.post_data_json)
        route.fulfill(status=response.status_code, content_type=response.headers["content-type"], body=response.content)

    page.route("https://esm.sh/**", cdn)
    page.route("https://fonts.*/**", lambda route: route.abort())
    page.route(f"{ORIGIN}/**", lambda route: route.fulfill(
        path=PUBLIC / (route.request.url.removeprefix(ORIGIN).strip("/") or "index.html"),
    ))
    page.route(f"{ORIGIN}/api/health", lambda route: route.fulfill(json={"demo_mode": True, "demo_trip": DEMO_TRIP}))
    page.route(f"{ORIGIN}/api/radar", lambda route: route.fulfill(json=next(radars)))
    page.route(f"{ORIGIN}/api/brief-ui**", layout)
    try:
        with TestClient(app) as client:
            page.goto(ORIGIN, wait_until="domcontentloaded")
            page.locator("#demo-trip").click()
            try:
                playwright.expect(page.locator("#dashboard-edit")).to_be_visible(timeout=20000)
            except AssertionError:
                if cdn_errors:
                    pytest.skip(f"OpenUI renderer CDN unavailable: {cdn_errors[0]}")
                raise
            sound_map = page.locator(".sound-map")
            status_ring = page.locator(".generated-status-ring")
            map_node = sound_map.element_handle()
            ring_node = status_ring.element_handle()

            page.get_by_role("button", name="Leave 30 min later").click()
            playwright.expect(page.locator("#dashboard-patch pre")).to_have_text("$offset = 30")
            playwright.expect(page.locator("#departure-offset")).to_have_value("30")
            playwright.expect(page.locator("#dashboard-update")).to_have_text("Updated by Claude · 1 statement")
            assert sound_map.evaluate("(node, before) => node === before", map_node)

            page.locator("#recheck").click()
            playwright.expect(page.locator("#dashboard-patch pre")).to_contain_text("root = Card(")
            playwright.expect(status_ring).to_contain_text("Updated checked headline")
            playwright.expect(page.locator("#departure-offset")).to_have_value("30")
            playwright.expect(page.locator(".generated-panel-slot[data-panel='WeatherStrip']")).to_have_count(0)
            assert sound_map.evaluate("(node, before) => node === before", map_node)
            assert status_ring.evaluate("(node, before) => node === before", ring_node)
            assert requests == ["/api/brief-ui", "/api/brief-ui/edit", "/api/brief-ui/patch"]

            with page.expect_response(f"{ORIGIN}/api/brief-ui", timeout=10000):
                page.locator("#recheck").click()
            playwright.expect(page.locator("#dashboard-patch")).to_be_hidden()
            playwright.expect(page.locator("#generative-status")).to_be_hidden(timeout=10000)
            assert requests[-2:] == ["/api/brief-ui/patch", "/api/brief-ui"]
            assert sound_map.evaluate("(node, before) => node === before", map_node)
    finally:
        page.close()


@pytest.mark.parametrize("motion", ["no-preference", "reduce"])
def test_mobile_mountain_loader_and_result_order(webkit, motion):
    page = webkit.new_page(
        viewport={"width": 390, "height": 740}, is_mobile=True, has_touch=True,
        reduced_motion=motion,
    )
    pending = []
    page.route(f"{ORIGIN}/**", lambda route: route.fulfill(
        path=PUBLIC / (route.request.url.removeprefix(ORIGIN).strip("/") or "index.html"),
    ))
    page.route(f"{ORIGIN}/api/health", lambda route: route.fulfill(json={"ok": True}))
    page.route(f"{ORIGIN}/api/radar", lambda route: pending.append(route))
    page.route(f"{ORIGIN}/api/brief-ui", lambda route: route.fulfill(status=503))
    response = {
        "checked_at": "7:30 AM PT",
        "brief": {
            "status": "disrupted", "headline": "Review your trip", "advice": ["Check schedules."],
            "departure_is_night": False,
            "weather": [{
                "label": "Bainbridge", "time": "2026-12-12T07:00:00-08:00", "temp_f": 46,
                "wind_mph": 12, "gust_mph": None, "precip_pct": 80, "summary": "Rain",
                "source_url": "https://weather.gov",
            }],
            "disruptions": [
                {
                    "where": place, "title": title, "affects_user": affects_user, "on_route": on_route,
                    "mode": "ferry", "severity": "major",
                    "source_id": "wsf", "source_url": "https://wsdot.wa.gov",
                }
                for place, title, affects_user, on_route in [
                    ("Bainbridge", "Sailing canceled", True, True),
                    ("Seattle", "Sailing running late", True, True),
                    ("Seattle", "Service advisory", True, True),
                    ("Southworth", "Service resumed", True, True),
                    ("Bainbridge", "Evening maintenance", False, True),
                    ("Vashon", "Terminal advisory", False, False),
                ]
            ],
            "plan_b": {
                "route": "Kingston–Edmonds", "why": "The ferry bypasses the delay.",
                "leave_by": None, "steps": ["Take the Kingston ferry."], "citations": [],
            },
        },
        "sources": [{"id": "wsf", "name": "WSF service alerts", "url": "https://wsdot.wa.gov", "ok": True}],
        "trace": [{"tool": "submit_brief", "ms": 123, "result_count": 1}],
        "changed": [], "snapshot": {}, "first_check": True,
    }

    try:
        page.goto(ORIGIN)
        body = page.locator("body")
        playwright.expect(body).to_have_attribute("data-weather", "overcast")
        playwright.expect(page.get_by_role("heading", name="Is the mountain out for your commute?")).to_be_visible()
        playwright.expect(page.locator("#opening-chart")).to_be_hidden()
        playwright.expect(page.locator("#weather-scene")).to_be_hidden()
        hero = page.locator(".cinematic-hero")
        assert hero.bounding_box()["height"] == 740
        assert page.locator(".hero-image").evaluate("el => getComputedStyle(el).animationName") == (
            "none" if motion == "reduce" else "rainier-pan"
        )
        assert page.evaluate("document.documentElement.scrollWidth") == 390
        page.locator("#trip").fill("Bainbridge to Seattle, 7:55 am")
        page.locator("#submit").click()
        ferry = page.locator("#sailing-ferry")
        playwright.expect(ferry).to_be_visible()
        scene = ferry.locator("svg#rainier-loader-scene")
        playwright.expect(scene).to_be_visible()
        assert scene.bounding_box()["height"] == 150
        assert scene.locator(".rainier-cloud").first.evaluate("el => getComputedStyle(el).opacity") == (
            "0" if motion == "reduce" else "1"
        )
        assert scene.locator(".ferry-vessel").evaluate("el => getComputedStyle(el).animationName") == (
            "none" if motion == "reduce" else "ferry-glide"
        )
        progress_bar = page.locator("#checking-progress")
        playwright.expect(progress_bar).to_have_js_property("value", 0)
        playwright.expect(page.locator("#ferry-step-count")).to_have_text("0 / 5")
        playwright.expect(page.locator(".ferry-route > span")).to_have_text(["Bainbridge", "Seattle"])
        assert scene.locator(".rainier-wave-near").evaluate("el => getComputedStyle(el).animationName") == (
            "none" if motion == "reduce" else "rainier-wave-drift"
        )
        playwright.expect(page.locator("#signal-status")).to_be_visible()
        playwright.expect(page.locator("#results")).to_be_hidden()
        page.wait_for_function("document.querySelector('#checking-time').textContent !== '0 s elapsed'")
        assert page.evaluate("document.documentElement.scrollWidth") == 390
        progress = {
            "tool": "monid.run", "endpoint": "/free/fetch", "context": "Bainbridge ferry bulletin",
            "sources": [{"source_id": "wsf", "url": "https://wsdot.wa.gov", "title": "Ferry bulletin"}],
        }
        page.evaluate("""() => {
            window.sourceTransfers = 0;
            window.alpenglowPulses = 0;
            window.observedRainBlend = false;
            new MutationObserver(() => {
                const opacity = Number(document.querySelector('[data-scene="rain"]')?.style.opacity);
                if (opacity > 0 && opacity < 1 && document.querySelector('[data-scene="overcast"]')) {
                    window.observedRainBlend = true;
                }
            }).observe(document.querySelector('#weather-scene'), {
                subtree: true, attributeFilter: ['style'],
            });
            document.querySelector('.rainier-alpenglow').addEventListener('animationstart', () => {
                window.alpenglowPulses++;
            });
            new MutationObserver(records => {
                for (const record of records) {
                    for (const node of record.addedNodes) {
                        if (node.classList?.contains('signal-transfer')) sourceTransfers++;
                    }
                }
            }).observe(document.body, { childList: true });
        }""")
        pending.pop().fulfill(
            content_type="text/event-stream",
            body=f"event: progress\ndata: {json.dumps(progress)}\n\nevent: result\ndata: {json.dumps(response)}\n\n",
        )

        playwright.expect(page.locator("#verdict")).to_have_text("WAIT")
        assert page.evaluate("window.alpenglowPulses") == (0 if motion == "reduce" else 1)
        playwright.expect(page.locator("#headline")).to_have_text("Review your trip")
        playwright.expect(page.locator("#trip-brief #advice")).to_have_text("Check schedules.")
        assert page.locator("#results > *").evaluate_all("nodes => nodes.map(node => node.id || node.className)") == [
            "trip-brief", "plan-b", "explore-route", "updates frosted", "sources", "deep-dive",
        ]
        playwright.expect(page.locator("#departure-board, #brief-details")).to_have_count(0)
        assert page.locator("#results").evaluate("el => getComputedStyle(el).rowGap") == "16px"
        stats = page.locator(".verdict-card > #hero-stats")
        playwright.expect(stats.locator("li")).to_have_text(["Ferries · 3 advisories", "46°F · Rain"])
        playwright.expect(page.locator("#updates-list")).to_contain_text("major impact")
        playwright.expect(page.locator("#updates-list")).not_to_contain_text("Service resumed")
        playwright.expect(page.locator("#elsewhere-list")).to_contain_text("Evening maintenance")
        playwright.expect(page.locator("#elsewhere-list")).to_contain_text("Terminal advisory")
        playwright.expect(page.locator("#elsewhere-list")).to_contain_text("Service resumed")
        playwright.expect(page.locator("#elsewhere")).to_have_js_property("open", False)
        playwright.expect(page.locator("#plan-b-route")).to_be_visible()
        playwright.expect(page.locator("#plan-b-why")).to_be_hidden()
        playwright.expect(body).to_have_attribute("data-weather", "rain")
        rain = page.locator('.weather-sky[data-scene="rain"]')
        page.wait_for_function("window.observedRainBlend")
        playwright.expect(page.locator("#loading")).to_be_hidden()
        playwright.expect(progress_bar).to_have_js_property("value", 5)
        playwright.expect(page.locator("#ferry-step-count")).to_have_text("5 / 5")
        playwright.expect(page.locator(".signal-trace")).to_be_hidden()
        playwright.expect(page.locator("#signal-log li")).to_contain_text("monid.run")
        playwright.expect(page.locator("#source-list a")).to_have_attribute("href", "https://wsdot.wa.gov/")
        assert page.evaluate("sourceTransfers") == 1
        page.wait_for_function("document.querySelector('#trip-output').getBoundingClientRect().top <= 25")
        assert page.evaluate("document.documentElement.scrollWidth") == 390
        page.locator("#plan-b-details > summary").click()
        playwright.expect(page.locator("#plan-b-why")).to_be_visible()
        sources = page.locator("#sources")
        playwright.expect(sources).to_have_js_property("open", False)
        source_check = page.locator("#source-check-link")
        playwright.expect(source_check).to_have_text("Claude + Monid · 1 source checked · 7:30 AM PT")
        source_check.click()
        playwright.expect(source_check).to_have_attribute("aria-expanded", "true")
        playwright.expect(sources.locator("summary")).to_be_focused()
        playwright.expect(page.locator("#source-list a")).to_be_visible()
        playwright.expect(page.locator("#trace-steps")).to_contain_text("Prepared trip brief")

        response["brief"].update(status="clear", disruptions=[], plan_b=None)
        response["brief"]["hazards"] = [{
            "title": "Wind Advisory", "severity": "moderate", "area": "Puget Sound",
            "impact": "Rough crossings", "until": None, "source_url": "https://weather.gov",
        }]
        response["brief"]["departure_is_night"] = True
        response["sources"][0]["ok"] = False
        page.locator("#recheck").click()
        playwright.expect(page.locator("#results")).to_be_hidden()
        page.wait_for_function("!document.querySelector('#loading').hidden")
        playwright.expect(progress_bar).to_have_js_property("value", 0)
        pending.pop().fulfill(json=response)
        playwright.expect(page.locator("#verdict")).to_have_text("GO")
        playwright.expect(page.locator("#source-gaps")).to_have_text("1 source was unavailable.")
        playwright.expect(sources).to_have_js_property("open", False)
        playwright.expect(page.locator("#plan-b")).to_be_hidden()
        playwright.expect(body).to_have_attribute("data-weather", "wind")
        playwright.expect(body).to_have_attribute("data-weather-night", "")
        page.locator("#weather-layer").scroll_into_view_if_needed()
        playwright.expect(rain).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth") == 390
    finally:
        page.close()


@pytest.mark.parametrize("motion", ["no-preference", "reduce"])
def test_weather_demo_draws_and_pauses_mobile_particles(webkit, motion):
    page = webkit.new_page(
        viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True,
        has_touch=True, reduced_motion=motion,
    )
    page.route(f"{ORIGIN}/**", lambda route: route.fulfill(
        path=PUBLIC / (urlsplit(route.request.url).path.strip("/") or "index.html"),
    ))
    page.route(f"{ORIGIN}/api/health", lambda route: route.fulfill(json={"ok": True}))
    page.add_init_script("""(() => {
        const ctx = CanvasRenderingContext2D.prototype;
        const { clearRect, stroke } = ctx;
        window.particleCounts = [];
        ctx.clearRect = function (...args) {
            if (this.canvas.closest('#weather-scene')) particleCounts.push(0);
            return clearRect.apply(this, args);
        };
        ctx.stroke = function (...args) {
            if (this.canvas.closest('#weather-scene')) particleCounts[particleCounts.length - 1]++;
            return stroke.apply(this, args);
        };
    })()""")
    try:
        page.goto(f"{ORIGIN}/?weather=rain")
        playwright.expect(page.locator("body")).to_have_attribute("data-weather", "rain")
        page.wait_for_function("particleCounts.length > 2")
        assert page.evaluate("Math.max(...particleCounts)") == (36 if motion == "reduce" else 102)
        sky = page.locator('[data-scene="rain"]')
        assert sky.evaluate("el => parseFloat(getComputedStyle(el, '::before').animationDuration)") == (
            pytest.approx(156.8) if motion == "reduce" else 49
        )
        assert page.evaluate("document.documentElement.scrollWidth") == 390
        page.evaluate("""() => {
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            window.pausedCount = particleCounts.length;
        }""")
        assert sky.evaluate("el => getComputedStyle(el, '::before').animationPlayState") == "paused"
        page.evaluate("() => new Promise(resolve => setTimeout(resolve, 100))")
        assert page.evaluate("particleCounts.length === pausedCount")
        page.evaluate("""() => {
            delete document.hidden;
            document.dispatchEvent(new Event('visibilitychange'));
        }""")
        page.wait_for_function("particleCounts.length > pausedCount")
    finally:
        page.close()


def test_mobile_what_if_sound_and_share(webkit):
    page = webkit.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    requests, errors = [], []
    page.on("request", lambda request: requests.append(request.url))
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""(() => {
        window.effects = { notes: [], vibration: [], contexts: 0, shares: [] };
        const gain = () => ({
            connect: (other) => other, disconnect() {},
            gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        });
        window.AudioContext = class {
            constructor() { effects.contexts++; this.state = 'running'; }
            currentTime = 1;
            destination = {};
            createGain = gain;
            createOscillator() {
                return { ...gain(), frequency: {}, start() { effects.notes.push(this.frequency.value); }, stop() {} };
            }
        };
        Object.defineProperties(navigator, {
            vibrate: { value: (pattern) => effects.vibration.push(pattern) },
            canShare: { value: () => !window.downloadInstead },
            share: { value: async ({ text, files: [file] }) => {
                const data = new DataView(await file.arrayBuffer());
                effects.shares.push([text, file.type, data.getUint32(16), data.getUint32(20)]);
            } },
        });
    })()""")
    page.route(f"{ORIGIN}/**", lambda route: route.fulfill(
        path=PUBLIC / (route.request.url.removeprefix(ORIGIN).strip("/") or "index.html"),
    ))
    page.route(f"{ORIGIN}/api/health", lambda route: route.fulfill(json={"ok": True}))
    forecast = {
        "label": "Bainbridge", "time": "2026-12-12T07:00:00-08:00",
        "gust_mph": 40, "temp_f": 46, "summary": "Windy", "source_url": "https://api.weather.gov/forecast",
    }
    event = {
        "name": "Morning match", "venue": "Lumen Field",
        "start": "2026-12-12T08:00:00-08:00", "est_end": "2026-12-12T08:40:00-08:00",
        "impact": "high", "advice": "Allow extra time near the stadium.",
        "source_url": "https://www.lumenfield.com/events-tickets/event-calendar",
    }
    response = {
        "checked_at": "7:55 AM PT",
        "brief": {
            "status": "disrupted", "headline": "Service suspended", "advice": ["Allow extra time."],
            "departure": "2026-12-12T07:55:00-08:00",
            "departure_is_night": True,
            "daylight": [["2026-12-12T08:00:00-08:00", "2026-12-12T16:00:00-08:00"]],
            "checked_time": "2026-12-12T07:55:00-08:00",
            "disruptions": [{
                "where": "Bainbridge", "title": "Service suspended", "affects_user": True,
                "mode": "ferry", "severity": "major",
                "source_id": "wsf", "source_url": "https://wsdot.wa.gov",
                "starts_at": "2026-12-12T07:30:00-08:00", "ends_at": "2026-12-12T08:10:00-08:00",
            }],
            "weather": [forecast],
            "weather_hourly": [forecast, {
                **forecast, "time": "2026-12-12T08:00:00-08:00",
                "gust_mph": 9, "temp_f": 48, "summary": "Mostly cloudy",
            }],
            "events": [
                event,
                {**event, "name": "Community tour", "est_end": "2026-12-12T09:00:00-08:00", "impact": "low"},
            ],
            "plan_b": {"route": "Kingston–Edmonds", "leave_by": "8:10 a.m. PT",
                       "why": "The ferry bypasses the delay.", "steps": ["Take the Kingston ferry."], "citations": []},
        },
        "sources": [], "changed": [], "snapshot": {}, "first_check": True,
    }
    page.route(f"{ORIGIN}/api/radar", lambda route: route.fulfill(json=response))
    page.route(f"{ORIGIN}/brief-ui.js", lambda route: route.fulfill(
        content_type="text/javascript",
        body="""export async function renderBriefUI(container, result, citations, signal, callbacks) {
          container.textContent = "SoundMap";
          signal.addEventListener("abort", () => container.replaceChildren());
          callbacks.onComplete("map = SoundMap()");
        }""",
    ))
    page.route(f"{ORIGIN}/api/deep-dive", lambda route: route.fulfill(json={
        "bullets": [{"text": "Confirm the revised schedule.", "citations": [1]}],
        "sources": [{"number": 1, "title": "WSF", "url": "https://wsdot.wa.gov"}],
    }))

    try:
        page.goto(ORIGIN)
        assert page.title() == "Rainier · Puget Sound commute radar"
        assert page.evaluate("effects.contexts") == 0
        page.locator("#trip").fill("Bainbridge to Seattle, 7:55 am")
        page.locator("#submit").click()
        playwright.expect(page.locator("#verdict-chip")).to_have_text("Disrupted")
        slider = page.locator("#departure-offset")
        research_button = page.locator("#deep-dive-button")
        playwright.expect(slider).to_be_visible()
        playwright.expect(research_button).to_be_hidden()
        playwright.expect(page.locator("#generative-content")).to_have_text("SoundMap")
        playwright.expect(page.locator("#generative-program > summary")).to_be_visible()
        playwright.expect(page.locator("#generative-program")).to_have_js_property("open", False)
        playwright.expect(page.locator("#map-departure")).to_contain_text("7:55 AM")
        playwright.expect(page.locator("#plan-b-leave-by")).to_have_text("Leave by 8:10 a.m. PT")
        playwright.expect(page.locator("body")).to_have_attribute("data-weather", "wind")
        playwright.expect(page.locator("body")).to_have_attribute("data-weather-night", "")
        playwright.expect(page.locator("#status-ring")).to_be_visible()
        playwright.expect(page.locator("#plan-b-recommended")).to_be_visible()
        assert page.locator("#status-ring").evaluate("(el) => el.style.getPropertyValue('--ring-fill')") == "36"
        assert page.evaluate("effects.notes.slice(0, 2)") == [98, 130.8]
        assert page.evaluate("effects.vibration") == [[35, 55, 35]]
        assert "8:40 AM" in page.locator("#best-departure").inner_text()
        playwright.expect(page.locator("#best-marker")).to_be_visible()

        assert [slider.get_attribute(key) for key in ("min", "max", "step")] == ["-120", "240", "15"]
        slider.press("ArrowRight")
        playwright.expect(page.locator("#verdict-chip")).to_have_text("Watch")
        playwright.expect(page.locator("#verdict")).to_have_text("CAUTION")
        playwright.expect(page.locator("#map-departure")).to_contain_text("8:10 AM")
        playwright.expect(page.locator("#map-context")).to_be_visible()
        playwright.expect(page.locator("#trip-copy")).to_contain_text("8:10 AM")
        playwright.expect(page.locator("#plan-b-recommended")).to_be_visible()
        playwright.expect(page.locator("#weather-layer .weather-strip")).to_have_count(0)
        playwright.expect(page.locator("body")).to_have_attribute("data-weather", "overcast")
        playwright.expect(page.locator("body")).not_to_have_attribute("data-weather-night", "")
        playwright.expect(page.locator(".event-row")).to_have_count(1)
        playwright.expect(page.locator(".event-row")).to_contain_text("Morning match")
        slider.press("ArrowRight")
        playwright.expect(page.locator("#plan-b-recommended")).to_be_hidden()
        slider.press("ArrowRight")
        playwright.expect(page.locator("#verdict-chip")).to_have_text("Clear")
        playwright.expect(page.locator("#verdict")).to_have_text("GO")
        playwright.expect(page.locator("#map-departure")).to_contain_text("8:40 AM")
        playwright.expect(page.locator(".event-row")).to_have_count(0)
        assert "8:40 AM" in slider.get_attribute("aria-valuetext")
        assert page.evaluate("document.documentElement.scrollWidth") == 390
        assert [url for url in requests if "/api/" in url] == [f"{ORIGIN}/api/health", f"{ORIGIN}/api/radar"]
        page.locator("#deep-dive > summary").click()
        playwright.expect(research_button).to_be_visible()
        assert not any(url.endswith("/api/deep-dive") for url in requests)
        research_button.click()
        playwright.expect(page.locator("#deep-dive-status")).to_have_text("Deep dive complete.")
        playwright.expect(page.locator("#deep-dive-findings")).to_contain_text("Confirm the revised schedule.")
        playwright.expect(page.locator("#deep-dive-findings a")).to_have_attribute("href", "https://wsdot.wa.gov/")

        page.locator("#share-brief").click()
        page.wait_for_function("effects.shares.length === 1")
        caption, mime, width, height = page.evaluate("effects.shares[0]")
        assert caption.startswith("Running late? Rainier says: Clear") and "8:40 AM" in caption
        assert (mime, width, height) == ("image/png", 1080, 1350)
        page.evaluate("window.downloadInstead = true")
        with page.expect_download() as downloaded:
            page.locator("#share-brief").click()
        download = downloaded.value
        assert download.suggested_filename == "rainier-brief.png"
        assert struct.unpack(">II", download.path().read_bytes()[16:24]) == (1080, 1350)

        page.locator("#sound-toggle").click()
        notes_before = page.evaluate("effects.notes.length")
        slider.press("ArrowLeft")
        slider.press("ArrowLeft")
        slider.press("ArrowLeft")
        playwright.expect(page.locator("#verdict-chip")).to_have_text("Disrupted")
        assert page.evaluate("effects.notes.length") == notes_before
        assert page.evaluate("effects.vibration") == [[35, 55, 35], 0]
        page.reload()
        playwright.expect(page.locator("#sound-toggle")).to_have_attribute("aria-pressed", "false")
        assert page.evaluate("effects.contexts") == 0
        assert not errors
    finally:
        page.close()
