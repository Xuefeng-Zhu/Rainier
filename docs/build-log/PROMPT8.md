# Round 8: Generative view — visuals over plain text, use OpenUI to the max

Frank wants the OpenUI generative view (api/brief_ui.py + the frontend renderer using @openuidev/react-lang) to show as much visualization as possible instead of plain text, and to really show off what OpenUI can do.

1. First read the installed/loaded OpenUI library docs and component library (whatever @openuidev/react-lang / its default component library exposes: charts, tables, cards, callouts, steps, tags, progress, timeline, tabs, accordions, images, etc.). Use only components that actually exist and render. If the library supports registering custom components, add a few small custom ones that fit the glass theme (e.g. RouteLine: origin -> legs -> destination with status color per leg; StatusGauge; SourceGrid of checked sources with live/stale dots; Timeline of incidents vs. departure time).
2. Rewrite the system prompt for the brief-ui call so Claude composes a rich, data-driven layout every time: status hero with color, route diagram, incident timeline relative to the departure time, impact chart (e.g. bar of severity per incident or per mode), sources grid with citations, Plan B as steps when present, and short text only as labels/captions. Prefer charts, tags, steps, tables over paragraphs. Keep it valid OpenUI Lang and streamed.
3. Adapt layout to the situation (Clear = compact green hero + sources grid; Watch/Disrupted = richer: timeline, chart, Plan B steps). That adaptive layout is the point of OpenUI — make it obvious.
4. Fake mode (RADAR_FAKE_LLM=1) must emit an equally rich OpenUI Lang sample so the demo works offline.
5. Keep the existing per-string length caps/safety; reject unknown components gracefully.
6. Look good at 390 px and 1440 px in the dusk-glass style. Verify by rendering in headless Chromium in fake mode (screenshots to /tmp/r8-*.png).
7. Keep all tests passing (`python -m pytest -q`), add a test that the fake brief-ui output uses several visual components.
8. Commit locally: `git -c user.name="Frank Zhu" -c user.email=frankzhu94@gmail.com commit -m "Generative view: rich OpenUI visuals"`. Do not push.
