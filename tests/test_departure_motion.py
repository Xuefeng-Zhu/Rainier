"""Mobile browser checks. Run with Playwright and its WebKit browser installed."""

import json
from pathlib import Path

import pytest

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


@pytest.mark.parametrize("motion", ["no-preference", "reduce"])
def test_mobile_sailing_and_departure_board(webkit, motion):
    page = webkit.new_page(
        viewport={"width": 390, "height": 740}, is_mobile=True, has_touch=True,
        reduced_motion=motion,
    )
    pending = []
    page.route(f"{ORIGIN}/**", lambda route: route.fulfill(
        path=PUBLIC / (route.request.url.removeprefix(ORIGIN).strip("/") or "index.html"),
    ))
    page.route(f"{ORIGIN}/api/health", lambda route: route.fulfill(json={"ok": True}))
    page.route(f"{ORIGIN}/api/radar", pending.append)
    response = {
        "checked_at": "7:30 AM PT",
        "brief": {
            "status": "disrupted", "headline": "Review your trip", "advice": ["Check schedules."],
            "disruptions": [
                {
                    "where": place, "title": title, "affects_user": True,
                    "mode": "ferry", "severity": "major",
                    "source_id": "wsf", "source_url": "https://wsdot.wa.gov",
                }
                for place, title in [
                    ("Bainbridge", "Sailing canceled"),
                    ("Seattle", "Sailing running late"),
                    ("Seattle", "Service advisory"),
                    ("Southworth", "Service resumed"),
                ]
            ],
            "plan_b": {
                "route": "Kingston–Edmonds", "why": "The ferry bypasses the delay.",
                "leave_by": None, "steps": ["Take the Kingston ferry."], "citations": [],
            },
        },
        "sources": [{"id": "wsf", "name": "WSF service alerts", "url": "https://wsdot.wa.gov", "ok": True}],
        "changed": [], "snapshot": {}, "first_check": True,
    }

    try:
        page.goto(ORIGIN)
        playwright.expect(page.get_by_role("heading", name="Sound Check")).to_be_visible()
        boats = page.locator(".opening-ferry")
        playwright.expect(boats).to_have_count(5)
        boat = boats.first
        before = boat.evaluate("(boat) => boat.getBoundingClientRect().x")
        page.wait_for_function("""(before) =>
            Math.abs(document.querySelector('.opening-ferry').getBoundingClientRect().x - before) > 1
        """, arg=before)
        assert page.evaluate("document.documentElement.scrollWidth") == 390
        page.locator("#trip").fill("Bainbridge to Seattle, 7:55 am")
        page.locator("#submit").click()
        playwright.expect(page.locator('[data-route="bainbridge-seattle"]')).to_have_attribute("data-active", "")
        playwright.expect(page.locator(".sailing-scene")).to_be_visible()
        playwright.expect(page.locator("#departure-board")).to_be_hidden()
        page.evaluate("""() => {
            const ferry = document.querySelector('#sailing-ferry');
            const loading = document.querySelector('#loading');
            window.ferryX = () => new DOMMatrix(getComputedStyle(ferry).transform).m41;
            window.startX = ferryX();
            window.dockPhases = [];
            new MutationObserver(() => {
                if (!loading.hidden) dockPhases.push(
                    [loading.classList.contains('checking-complete'), ferryX()]
                );
            }).observe(loading, { attributeFilter: ['class'] });
        }""")
        page.wait_for_function("ferryX() > startX + 4")
        page.wait_for_function("document.querySelector('#checking-time').textContent !== '0 s elapsed'")
        assert page.evaluate("document.documentElement.scrollWidth") == 390
        progress = {
            "tool": "tavily.extract", "context": "Bainbridge ferry bulletin",
            "sources": [{"source_id": "wsf", "url": "https://wsdot.wa.gov", "title": "Ferry bulletin"}],
        }
        pending.pop().fulfill(
            content_type="text/event-stream",
            body=f"event: progress\ndata: {json.dumps(progress)}\n\nevent: result\ndata: {json.dumps(response)}\n\n",
        )

        board = page.locator("#departure-board")
        playwright.expect(board).to_be_visible()
        playwright.expect(page.locator("#loading")).to_be_hidden()
        playwright.expect(page.locator("#signal-log li")).to_contain_text("tavily.extract")
        playwright.expect(page.locator("#source-list a")).to_have_attribute("href", "https://wsdot.wa.gov/")
        playwright.expect(page.locator(".signal-transfer")).to_have_count(1)
        phases = page.evaluate("dockPhases")
        assert phases[0][0] is False
        assert phases[-1][0] is True and phases[-1][1] == pytest.approx(298)
        assert board.locator("li .sr-only").all_text_contents() == ["Bainbridge", "Seattle", "Kingston–Edmonds"]
        assert board.locator(".departure-status").all_text_contents() == ["CANCELED", "DELAYED", "PLAN B"]
        first, second = board.locator(".departure-tile > span").evaluate_all("""flaps =>
            flaps.slice(0, 2).map(el => {
                const { delay, duration } = el.getAnimations()[0].effect.getTiming();
                const fold = el.getAnimations()[0].effect.getKeyframes()[1].transform;
                return { delay, duration, fold };
            })
        """)
        assert first["delay"] < second["delay"]
        assert first["fold"] == ("rotateX(-42deg)" if motion == "reduce" else "rotateX(-88deg)")
        assert first["duration"] == (380 if motion == "reduce" else 270)
        assert page.evaluate("document.documentElement.scrollWidth") == 390

        response["brief"].update(status="clear", disruptions=[], plan_b=None)
        page.locator("#recheck").click()
        playwright.expect(board).to_be_hidden()
        page.wait_for_function("!document.querySelector('#loading').hidden")
        pending.pop().fulfill(json=response)
        playwright.expect(board.locator(".departure-status")).to_have_text(["ON TIME"])
        assert board.locator(".sr-only").all_text_contents() == ["Bainbridge to Seattle"]
    finally:
        page.close()
