# Round 3: port the glass UI (Rainier)
Frank chose the GLASS style. Reference: design/v1-glass.html + design/v1-glass.png (main view) and design/v3-trace.html (the "How Claude checked" expanded trace, restyle it to glass/dark). Shared CSS: design/sound-check.css.
- Rebuild public/index.html, styles.css, app.js to match v1-glass: dark Puget Sound hero (keep public/puget-sound-ferry.webp or CSS illustration), big verdict headline driven by brief.status (ok -> "Good to go.", watch -> "Heads up.", disrupted -> "Plan B."), route line, heads-up pill for the top disruption, "Your crossing" card, "What changed" list with NEW/CANCELLED/RESOLVED/HEADS UP/CLEAR tags from the monitor diff + disruptions, footer "Checked live by Claude with Tavily Search + Extract", collapsible "How Claude checked" timeline rendering the API `trace` field (tool name, short arg, count, ms).
- Keep the trip input form (compact, glass), loading state that feels live (step list), error state, and mobile-first 390px layout that also looks good at desktop width.
- Real data only from the API; no hard-coded alerts. Citations remain clickable.
- Do not change backend behaviour except what's needed for UI fields. Keep tests green (pytest). No headless browser runs (low RAM); verify with pytest + curl of / and /api/radar in RADAR_FAKE_LLM=1.
- Commit locally with a clear message. No push.
