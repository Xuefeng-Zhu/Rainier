# Round 7: beautiful "checking" animation

While a trip check is running (after "Check trip" until the brief arrives, typically 10-20 s), replace the current plain loading state with a polished animation that fits the dusk-glass design.

Requirements:
- A radar/sonar sweep: a glass circle with a rotating sweep gradient and expanding ping rings, small dots "lighting up" as sources are checked. Pure CSS/SVG + a little JS, no new dependencies.
- Under it, a live step list that advances so the wait feels purposeful: "Reading ferry bulletins (WSF)", "Checking Sound Transit & Metro alerts", "Scanning local news with Tavily", "Claude is writing your brief". If the API already exposes trace steps or streaming, drive the steps from real progress; otherwise advance on a timer (about 3-4 s per step, last step holds until done) and mark all steps done when the result arrives.
- Smooth transition: the animation fades/scales out and the result card fades in. Error state stops the sweep and shows the error cleanly.
- Respect `prefers-reduced-motion` (static state with the step list only).
- Must look good at 390 px and 1440 px. Keep the Check trip button disabled with a subtle shimmer while running.
- Do not change backend behavior. Keep all tests passing (`python -m pytest -q`); add a light test only if it fits existing test style.
- Commit locally with author "Frank Zhu <frankzhu94@gmail.com>": `git -c user.name="Frank Zhu" -c user.email=frankzhu94@gmail.com commit -m "Checking animation: radar sweep with live steps"`. Do not push.
