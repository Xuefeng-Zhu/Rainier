# Round 6: Plan B (alternate route when Watch/Disrupted)
Rainier is live and demoed in ~1 hour. Add a "Plan B" feature. Keep scope tight, the glass UI, API contracts (add fields only), and fake mode working.
Backend (api/radar.py):
- Extend the Brief schema (submit_brief) with optional `plan_b`: {route: str, why: str, leave_by: str|null, steps: [str] (<=4), citations: [url]} — null when status is clear.
- Add a Claude tool `find_alternatives(trip, problem)` backed by Tavily Search (time_range month, Puget Sound domains: wsdot.wa.gov, wsdot.com, soundtransit.org, kingcounty.gov, kitsaptransit.com, + local news) that looks for alternate ferries/routes/transit (e.g. Bainbridge→Kingston–Edmonds, Bremerton fast ferry, Kitsap Fast Ferry, drive via Tacoma Narrows, Link light rail instead of SR 520). Record it in the trace like the other tools. System prompt: when status is watch or disrupted, call find_alternatives once and fill plan_b with cited, concrete, local options; never invent schedules — say "check the schedule" if unknown. Respect the CLAUDE_BUDGET_SECONDS budget.
- Validate plan_b citations against tool results like the rest.
- Fake mode: rule-based plan_b for common routes (Bainbridge, Fauntleroy/Vashon, Bremerton, Edmonds/Kingston, SR 520) so the demo works without a key.
Frontend (public/): a "Plan B" glass card directly under "What to do" when plan_b exists: route as title, why, leave-by chip, numbered steps, source links (safeUrl/textContent). Hidden when null. Mobile 390px friendly. Add Plan B to the OpenUI fake document / system prompt if cheap.
Tests: fake-mode test that a disrupted/watch trip returns plan_b with route + steps; clear returns null; citation filtering. Keep all tests green (`python -m pytest -q`). Curl-check one real run (keys injected on the wire) with "Bainbridge to Seattle 7:55am ferry".
README: one bullet under How it works. Commit locally (author configured as Frank Zhu). No push.
