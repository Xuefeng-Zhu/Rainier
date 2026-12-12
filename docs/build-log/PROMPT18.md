# Round 18: README + docs polish for Rainier (hackathon judges read this)
Product is now named Rainier (repo github.com/Xuefeng-Zhu/Rainier, live https://rainier-commute.vercel.app (also sound-check-eta.vercel.app)). Built at Claude Community x Tavily Build Day Seattle, track "Ready for Anything". Judging: local impact, it works, real Claude + Tavily use, demo clarity.
Rewrite README.md to be judge-ready and skimmable:
- Title + one-line tagline, live demo link, 2-3 sentence pitch (Seattle commuters: ferries, bridges, light rail, buses, weather, stadium events -> one cited go/no-go brief).
- "Why Seattle" local impact section (WSF, SR 520/I-90, Sound Transit, KC Metro, Lumen/Climate Pledge events, atmospheric rivers).
- How it works: mermaid diagram of trip -> Tavily Extract (official pages) + Tavily Search sweeps -> change detection -> Claude tool-use loop -> cited JSON brief -> OpenUI generative view. Name exact Tavily features used (Search, Extract, with params) and Claude usage (model, tool use, structured output, OpenUI Lang) accurately from the code.
- Features list reflecting the actual current code (read the code; don't invent): departure board, ferry loader, weather scene, events, what-if slider, sound, share card, cinematic landing, live trace, SoundMap, etc.
- Quickstart (env vars ANTHROPIC_API_KEY, TAVILY_API_KEY, RADAR_MODEL, RADAR_FAKE_LLM=1 offline mode), run locally, run tests, deploy to Vercel.
- API reference table for endpoints in api/index.py.
- Safety/limits: rate limit, citations required, caveats (best-effort, not official guidance).
- Project structure, credits, license line.
Also add docs/ARCHITECTURE.md (deeper data flow, prompt/tool design, caching/diff, failure modes) and docs/DEMO.md (2-minute demo script with timestamps). Update CLAUDE.md if stale. Fix any stale "Sound Check" product naming in docs (keep URLs). Verify every claim against code. Do NOT change app code. Commit with git -c user.name="Frank Zhu" -c user.email=frankzhu94@gmail.com, no trailers, no push. Be fast (~8 min).
- Tidy the repo root: git mv all PROMPT*.md, REVIEW_PROMPT.md, BRAINSTORM.md, IDEAS.md into docs/build-log/ (add a short docs/build-log/README.md explaining these are the AI build prompts used during the hackathon). Leave untracked design/ alone.
