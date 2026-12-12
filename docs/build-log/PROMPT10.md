# Round 10: squeeze every OpenUI feature (把 OpenUI 压榨到极致)

Round 9 added custom visual components (SoundMap, StatusRing, timeline, charts). Now make the generative view showcase *every* capability OpenUI / OpenUI Lang actually has, not just static rendering.

1. Read the OpenUI docs and the @openuidev/react-lang source we load (search the web: openui.com / github openuidev) and list in a short comment at the top of public/brief-ui.js which features exist: streaming/progressive render, component library, custom components, interactive actions/callbacks (buttons that send an action back), state/variables/data binding, forms/inputs, conditional or tabbed layouts, follow-up/conversational regeneration, theming. Use only real features.
2. Implement as many as fit, each visibly in the demo:
   - **Interactive actions**: buttons rendered inside the OpenUI output (e.g. "Show Plan B on map", "What if I leave 30 min later?", "Explain this alert", "Recheck") that send an action back to our backend, which asks Claude to regenerate/patch the UI. The new OpenUI streams in place. Add a `/api/brief-ui` follow-up mode (action + previous brief context), rate-limited like the rest.
   - **Inputs/forms in OpenUI** if supported (e.g. a departure-time slider or chips for "leave earlier/later") that drive the follow-up.
   - **State / tabs**: Map / Timeline / Sources tabs or toggles inside the generated UI if the library supports it.
   - **Theming**: generated UI follows the dusk-glass tokens and the status color.
   - **Streaming showcase**: keep the staggered entrance; show a small live token/line counter while streaming.
3. Claude prompt (api/brief_ui.py): document the actions and components so Claude chooses them; for Disrupted include at least 3 actions. Fake mode (RADAR_FAKE_LLM=1) must support the follow-up actions deterministically so the demo works offline.
4. Safety: whitelist actions and components, cap lengths, graceful fallback.
5. Verify in headless Chromium in fake mode: initial render, click one action, confirm the UI restreams (screenshots /tmp/r10-*.png at 390 and 1440). No mid-word wraps, overflow, or low contrast.
6. Tests green (`python -m pytest -q`) plus a test for the follow-up action endpoint in fake mode. Commit locally: `git -c user.name="Frank Zhu" -c user.email=frankzhu94@gmail.com commit -m "Generative view: interactive OpenUI actions and follow-ups"`. Do not push. Aim for ~15 minutes.
