# Resolve the merge of branch `weather` into `master`
A `git merge weather` is in progress in this repo with conflicts in api/brief_ui.py, api/radar.py, public/app.js, public/brief-ui.js, public/sound-map.js, public/styles.css, tests/test_radar.py.
- master side (HEAD, commit e810c99): interactive OpenUI actions/follow-ups, tabs, later-departure select, statement counter, simulated disruption.
- weather side (22fc5d1): NWS weather + Tavily hazard sweep, brief `weather`/`hazards`, weather strip, hazard chips, OpenUI WeatherStrip/HazardCard, map hazard overlay, fake fixtures.
Keep BOTH features fully working; do not drop either. Make sure follow-up OpenUI actions also have access to weather/hazards, and the component library prompt in brief_ui.py lists all components from both sides.
Then: python -m pytest -q (all tests from both sides must pass, expect ~40). Quickly sanity-check with RADAR_FAKE_LLM=1 on port 8034 that /api/brief and /api/brief-ui respond and index.html loads without JS syntax errors (node --check on each public/*.js). Do NOT launch a browser.
Finish the merge commit with: git -c user.name="Frank Zhu" -c user.email=frankzhu94@gmail.com commit --no-edit . Do not push. Be fast.
