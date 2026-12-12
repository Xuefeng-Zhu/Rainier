# Round 9: make the Generative view genuinely "wow" (炫酷)

Frank says the OpenUI generative view is still not cool enough. It currently reads as stacked glass cards with text. Make it a showpiece for the demo while keeping it an OpenUI view (Claude composes it from components; custom components are fine and encouraged).

Add / upgrade custom OpenUI components (register them in public/brief-ui.js, document them in the brief-ui system prompt in api/brief_ui.py, and use them in the fake-mode sample too):

1. **SoundMap** — the hero. An inline SVG stylized map of Puget Sound (simplified coastline shapes for Seattle, Bainbridge, Bremerton, Kingston/Edmonds, Vashon/Fauntleroy/Southworth, Mukilteo/Clinton, Seattle–Bellevue/Redmond with I-90 and SR 520 bridges). Draw the user's route as a glowing animated path (stroke-dashoffset draw-in, then a small ferry/car/train glyph moving along it with animateMotion or JS). Incidents are pulsing markers (color by severity) at their location; Plan B route drawn as a dashed alternate path in a different color. Use a fixed lookup of approximate coordinates for known terminals/bridges/stations (no map tiles, no external libs). Tap/hover a marker shows a small glass tooltip with the headline + source link.
2. **StatusRing** — big animated circular gauge (conic-gradient or SVG arc) that sweeps to the status (Clear green / Watch amber / Disrupted red) with a count-up "minutes of risk" or "confidence" number and soft glow.
3. **Timeline** upgrade — horizontal time axis around the departure time with the departure as a glowing pin, incidents as dots that animate in, "now" marker.
4. **Severity chart** upgrade — animated bars/donut by mode (ferry/bridge/rail/bus/road) instead of plain bars.
5. **SourceGrid** upgrade — source tiles with live pulse dots and a small animated check when verified.
6. Staggered entrance as OpenUI streams: each component fades/slides in as its line arrives (this visibly shows OpenUI streaming — call it out with a tiny "streaming from Claude…" shimmer label that disappears when done).
7. Dusk-glass look: subtle neon glows, gradients, depth. Must stay readable and look great at 390 px and 1440 px. Respect prefers-reduced-motion. No new npm deps; CSS/SVG/vanilla JS + the existing OpenUI renderer.

Prompt Claude (brief_ui.py) to always lead with SoundMap + StatusRing, then pick the rest by situation (Clear = compact, Disrupted = everything). Keep length caps/safety and graceful fallback for unknown components.

Verify in headless Chromium in fake mode for Clear, Watch, Disrupted at 390 and 1440 (screenshots /tmp/r9-*.png; also capture one mid-animation frame). Make sure nothing wraps mid-word, overflows, or has low contrast.

Keep tests green (`python -m pytest -q`), add a test that the fake output includes SoundMap and StatusRing. Commit locally: `git -c user.name="Frank Zhu" -c user.email=frankzhu94@gmail.com commit -m "Generative view: Sound map, status ring, animated visuals"`. Do not push. Aim to finish within ~15 minutes.
