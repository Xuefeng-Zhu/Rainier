# Rainier · Would you still head for the dock?

**Lead with one decision.** A Bainbridge rider wants to leave at 7:55 am. Can they stick with that plan, should they change crossings, or is a key bulletin missing? Let the judge tap the evidence, switch crossings on the same map and check a later departure. Those three gestures show where the information came from, what Claude composed and what the rider can do.

**If there are 90 minutes, build #1–4.** They work with today's two requests. The biggest visual payoff is #4, where the original crossing stays on the map as the alternate lights up. The strongest proof of live tool use is #8, which needs a transport change.

## 1. What OpenUI can actually do

Checked 12 December 2026 against the [npm record for `@openuidev/react-lang`](https://registry.npmjs.org/@openuidev/react-lang/1.3.0), [1.3.0 release](https://github.com/thesysdev/openui/releases/tag/%40openuidev%2Freact-lang%401.3.0), [published exports](https://github.com/thesysdev/openui/blob/fa0fc41/packages/react-lang/src/exports.ts) and [React API](https://www.openui.com/docs/api-reference/react-lang). The upstream GitHub repository is [thesysdev/openui](https://github.com/thesysdev/openui). [The browser imports](../../public/brief-ui.js#L1-L6) pin React 19.2.9, Zod 4.1.12 and both OpenUI Lang packages at 1.3.0.

**What ships today.** [Radar](../../api/radar.py#L628-L666) runs Claude's tool loop with Tavily, filters citations and returns one JSON result. [The checking steps](../../public/app.js#L389-L415) currently advance every 3.5 seconds. Opening **Generative view** starts a separate [layout stream](../../api/brief_ui.py#L120-L159). Claude gets the trip, status, whether Plan B exists and compact incident descriptors. The browser supplies the checked facts. The [current prompt](../../api/brief_ui.py#L16-L65) explicitly excludes actions, queries and functions. [Round 9](PROMPT9.md) describes visuals already present. [Round 10](PROMPT10.md) describes interactions still to build.

### Language and runtime available in the pinned module

| Capability | How to show it in Rainier |
| --- | --- |
| [Model-independent language](https://www.openui.com/docs/openui-lang/overview) with named assignments, positional arguments, literals, arrays, objects, nested calls and forward references | Show the real `root = Card([map, status, sources])` from a compact Clear example. In a disruption, show how Claude puts the alternate ahead of the timeline. |
| [Custom libraries](https://www.openui.com/docs/openui-lang/defining-components) with `defineComponent`, Zod props, child `.ref`, `createLibrary`, root, groups, ID and `library.extend()` | Keep our own `Card` and its seven allowed children. Compose `SoundMap`, `StatusRing`, `IncidentTimeline`, `ImpactChart`, `AdviceSteps`, `PlanSteps` and `SourceGrid` via `renderNode` or `useRenderNode`. Add a slot inside the map for a departure control. |
| [Schema and prompt generation](https://www.openui.com/docs/openui-lang/system-prompts) with `toJSONSchema()`, `toSpec()`, `library.prompt()`, `generatePrompt`, `generateSystemPrompt` and [named shared schemas](https://github.com/thesysdev/openui/blob/fa0fc41/packages/lang-core/src/signature.ts#L15-L23) | Name the reusable incident index type with `tagSchemaId`. Compare generated signatures against the Python prompt during rehearsal. Include rules, examples and only needed bindings, functions, tools or edit instructions. FastAPI can keep a reviewed text prompt. |
| [Streaming and one-shot parsing](https://www.openui.com/docs/openui-lang/renderer) with `Renderer`, `response`, `isStreaming`, `useIsStreaming`, `createParser` and `createStreamingParser` | Today's SSE reader submits complete lines. The parser can also consume deltas with `push` or accumulated text with `set`. Unresolved array entries drop out until defined. Reserve space in our own CSS for the map and verdict. There is no `nodePlaceholder` prop. |
| [Parse inspection](https://github.com/thesysdev/openui/blob/fa0fc41/packages/lang-core/src/parser/types.ts#L273-L299) and [structured errors](https://www.openui.com/docs/openui-lang/reliability) | Use `onParseResult` for statement count, partial nodes, unresolved and orphaned references. Inspect state, query and mutation declarations. `onError` distinguishes parse, runtime, render and tool problems, with warnings and hints. Keep the standard brief if the final card fails. A correction call requires host logic. |
| [Reactive state](https://www.openui.com/docs/openui-lang/reactive-state), expressions and conditional layouts | Declare `$route = "primary"`. Bind a control with `reactive(...)` and `useStateField`. Read it in map and instructions. Indexing, field projection, arithmetic, strings, comparisons, logic and ternaries can choose one detail pane. Keep a fixed `Card` root for our validator. |
| [Built-in functions](https://github.com/thesysdev/openui/blob/fa0fc41/packages/lang-core/src/parser/builtins.ts#L46-L211) and [custom functions](https://www.openui.com/docs/openui-lang/functions) | With checked rows exposed, filter and order with `@Filter`, `@Sort`, render rows with `@Each`, find bounds with `@First` and `@Last`. Use `@Count`, `@Sum`, `@Avg`, `@Min`, `@Max` for call statistics and `@Round`, `@Abs`, `@Floor`, `@Ceil` for display. A typed `defineFunction` could format a Pacific clock. Today the rows live in a JS closure. |
| [Inputs, forms and validation](https://www.openui.com/docs/openui-lang/interactivity) | Render native time choices. Scope fields with `FormNameContext` and `useFormName`. Use `useStateField` or `useGetFieldValue`, `useSetFieldValue` and `useSetDefaultValue`. The [validation API](https://www.openui.com/docs/api-reference/react-lang) handles string and structured rules. Register fields with `useCreateFormValidation` and provide `FormValidationContext` so `useFormValidation` can surface errors before submission. |
| [Actions and callbacks](https://www.openui.com/docs/openui-lang/actions) | An `action()` prop and `useTriggerAction()` connect a button to the renderer. `@Set`, `@Reset` and `@Run` execute locally in the runtime. `@ToAssistant` emits `continue_conversation` with optional context. `@OpenUrl` emits `open_url`. The host handles both. `defineAction` gives named events with validated parameters. Restrict slots with action refs and check `onAction` again. |
| [Ordered action plans](https://github.com/thesysdev/openui/blob/fa0fc41/packages/lang-core/src/runtime/renderer/actions.ts#L74-L149) | `Action([...])` can change the selected route and clear an old pin together. A failed mutation stops later steps. A host event can carry a label, parameters, form name and form state. The app owns any subsequent network call. |
| [Queries, mutations and providers](https://www.openui.com/docs/openui-lang/queries-mutations) | A top-level `Query` can load defaults, refetch on changed arguments, refresh on an interval or run again on demand. A `Mutation` waits for `@Run`. A narrow `toolProvider` function map could read the current trace or save a favorite locally. MCP clients are supported too. Keep paid radar calls behind an explicit check. |
| [Query states and renderer slots](https://github.com/thesysdev/openui/blob/fa0fc41/packages/react-lang/src/Renderer.tsx) | If we expose a query, use `Renderer.Root`, `Content` or `DefaultContent`, `QueryLoading`, `QueryError`, `Retry`, `queryLoader`, `useRendererQuery` and `useIsQueryLoading` for a recoverable pane. Our existing SSE fetch still needs its own abort and retry logic. |
| [Provenance](https://github.com/thesysdev/openui/blob/fa0fc41/packages/react-lang/src/hooks/useDataSources.ts) and [DOM inspection](https://github.com/thesysdev/openui/blob/fa0fc41/packages/react-lang/src/provenance.ts) | `statementId`, `bindSource` and `readSourceTarget` can identify the statement and prop behind a clicked panel. `useDataSources` exposes formulas, variables and query dependencies. To identify a WSF bulletin, resolve the actual incident index and `source_id` in our result. |
| [Persistence and message framing](https://www.openui.com/docs/openui-lang/message-protocol) | Keep a rider's selected pane in memory with `onStateUpdate` and restore via `initialState`. `buildMessage` and `parseMessage` store and recover content and context. The host must hydrate context. Keep that state separate from the feed fingerprints. |
| [Conversational editing](https://www.openui.com/docs/openui-lang/incremental-editing) and [inline mode](https://www.openui.com/docs/openui-lang/interactivity) | `editMode` teaches statement patches. Merge completed edits by name with `mergeStatements`, which prunes unreachable statements. `inlineMode` allows fenced UI alongside prose or a text-only turn in a chat host. Use plain Lang for this dashboard. |
| [Expandable previews](https://github.com/thesysdev/openui/blob/fa0fc41/packages/react-lang/src/WithPreviewRenderer.tsx) | `WithPreviewRenderer`, trigger, content, close, controlled open state, metadata and `useRendererPreview` could turn one saved trip into an expandable card. The existing native disclosure is enough for a single trip. |

### Other OpenUI products and where they fit

| Separate capability | Possible showcase and boundary |
| --- | --- |
| [React UI](https://www.openui.com/docs/api-reference/react-ui) | Its general library supplies Stack, Tabs, Carousel, Accordion, Modal, charts, tables and forms. Its chat library supplies Card and follow-ups. AgentInterface supports themes. Here, build Map / Time / Sources with native controls in a custom component and reuse the dusk-glass CSS tokens. Our `Card` is local. |
| [Headless chat](https://www.openui.com/docs/api-reference/react-headless), [integrations](https://www.openui.com/docs/integrations) and [A2UI](https://www.openui.com/docs/api-reference/a2ui) | A future trip thread could retain messages, tool activity and artifacts, use stream adapters or update an A2UI surface. Today's two endpoints supply their own transport. |
| [Cloud dashboards](https://www.openui.com/docs/dashboards), [server SDKs](https://www.openui.com/docs/api-reference/server-python) and [production services](https://www.openui.com/docs) | A saved corridor dashboard could refresh tool data, filter it and compute metrics. Gateway offers provider failover, Autofix repairs generations and monitoring tracks failures. None is configured here. |
| [Other surfaces](https://www.openui.com/docs/surfaces) and [email](https://www.openui.com/docs/api-reference/react-email) | Share a compatible spec with Vue, Svelte, Angular, SwiftUI or Compose. A crew chat alert or morning email would use its own channel library. |
| [CLI](https://www.openui.com/docs/api-reference/cli), [DevTools](https://www.openui.com/docs/openui-lang/developer-tools) and [telemetry](https://www.openui.com/docs/openui-lang/telemetry) | Generate specs, inspect a broken stream and replay it in Debug during development. Keep onstage diagnostics local. The hosted services, development widget and optional runtime telemetry are unnecessary for this demo. |

## 2. Eight ideas ranked by demo impact per minute

Impact is a design estimate out of 10. Award up to 3 for a better local travel decision, 3 for visible Claude or Tavily work, 2 for reliability across live outcomes and 2 for clarity at projector distance. Rank by total divided by minutes. Estimates cover one developer making a demo pass and a quick check, assuming the earlier work is available.

| Rank | Moment | Impact | Minutes | Points/min | Why it earns the time |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | Watch Claude compose the map | 8 | 15 | 0.53 | Proves generation even on a quiet day |
| 2 | Keep the crossing in view | 9 | 20 | 0.45 | Removes simulated progress and surfaces the real trace |
| 3 | Count the checks you can trust | 7 | 20 | 0.35 | Makes a missing ferry feed visible in one glance |
| 4 | Switch crossings under your thumb | 9 | 35 | 0.26 | Turns a supported detour into a spatial decision |
| 5 | Follow one alert to its source | 8 | 40 | 0.20 | Connects a local place, departure and citation |
| 6 | Ask Claude to explain just this alert | 9 | 60 | 0.15 | Shows a genuine second turn while preserving the map |
| 7 | Compare 7:55 with 8:25 | 9 | 70 | 0.13 | Answers a real rider question at the cost of a second check |
| 8 | Light the radar from actual tool events | 8 | 90 | 0.09 | Best live proof, most backend and deployment risk |

**Build boundaries for all eight.** Use the existing esm.sh imports, React `createElement`, native controls, CSS, inline SVG and FastAPI. No new npm dependencies or build step. For every new Lang signature, change [the library](../../public/brief-ui.js#L122-L289), prompt and [deterministic sample](../../api/brief_ui.py#L89-L114) together. Keep the seven-child cap by nesting controls. Validate new actions, indices and lengths in the host and server. Preserve the 16,000-character limit, final parse checks, abort handling and standard brief. Only link checked URLs through the citation map and `safeUrl`. Keep the model away from raw HTML, free-form destinations and arbitrary tools.

### 1. Watch Claude compose the map

**Judge sees** “Claude · 2 statements · SoundMap” above the emerging coastline. The next line adds the verdict. A small **How this was built** disclosure retains the actual assignments after completion. A three-panel Clear view and a fuller Disrupted view make visibly different choices.

**Build** in [`renderBriefUI`](../../public/brief-ui.js#L325-L360). Forward `onParseResult` metadata to [`generateBrief`](../../public/app.js#L109-L148) and take the latest resolved child type from the parsed card. Preserve complete lines as plain text in the disclosure. Use `meta.statementCount`, which includes the root. One SSE delta can span several lines. Report completion only after `done` and validation. Say “Demo layout” in fake mode. Announce start and finish to screen readers, keeping the changing count quiet.

### 2. Keep the crossing in view

**Judge sees** “Bainbridge → downtown Seattle · 7:55 am” stay in place through the check. A neutral sweep and elapsed seconds give way to the verdict, first advice and **Build my map**. A compact row beneath reads, for example, “Tavily Extract · 4/4 pages → Search · 3 URLs → Claude · brief.” Tapping it opens the argument summaries and durations.

**Build** around [`checkTrip`](../../public/app.js#L372-L442) and [`renderTrace`](../../public/app.js#L285-L303). Keep `trip-copy` visible. Replace the timer-driven milestones with elapsed time until a result arrives. Map only returned trace entries to labels, preserving repeats and optional calls. Label the row “Completed checks.” Read verdict and incident totals from the filtered brief. Open the existing disclosure from the hero, reusing its toggle handler. Render immediately and let the outgoing sweep finish independently. On failure retain the trip and Retry.

### 3. Count the checks you can trust

**Judge sees** “Watch” beside “3 of 4 official pages available.” One gap in the ring says **WSF unavailable**. Tapping it explains whether a prior check exists. This still gives the judge something meaningful to inspect on a trip with zero incidents.

**Build** by replacing [`ConfidenceNumber` and the verdict sweep](../../public/brief-ui.js#L103-L170) with four equal SVG segments for [`wsf`, `soundtransit`, `metro` and `wsdot_news`](../../api/radar.py#L35-L45). Today's percentage measures feed availability. It says nothing about the chance of sailing. Fill by `ok`. Label missing results “Unknown.” Count extra page reads and searches separately. Link the ring to [`SourceGrid`](../../public/brief-ui.js#L249-L282), where a failed feed with a retained hash means “Previously checked, unavailable now.” A fingerprint contains no bulletin text. Keep verdict color on the verdict and use words plus distinct marks for availability.

### 4. Switch crossings under your thumb

**Judge sees** a two-way **My route / Plan B** switch. Tap Plan B. The Bainbridge line stays faintly visible as the dashed Kingston–Edmonds crossing draws above it. The first step and its citation appear beside the water. Tap back and the original instructions return instantly. This is a schematic comparison of crossings.

**Build** by adding a trailing `$route` binding to `SoundMap` and a matching read in `PlanSteps`. Use a native radio group with `useStateField`. Pull the first instruction from checked data into the map caption. Reuse [`alternateStops`, `parallelCrossing` and the existing paths](../../public/sound-map.js#L85-L135). Reveal the dashed stroke via a separate solid SVG mask stroke with `pathLength="1"` and dash offset 1 → 0. Use a unique mask ID. If geometry is ambiguous, show directions only. Hide the switch without a plan. No extra request or invented drive legs.

### 5. Follow one alert to its source

**Judge sees** a single tap on a ferry pin select the corresponding timeline entry and highlight its source tile. A caption right below the map reads “On route · [reported time] · [source ↗].” **My trip / All alerts** cuts away unrelated incidents. A clustered pin opens a choice of headlines.

**Build** by sharing `$incident` and `$scope` across the [marker buttons](../../public/sound-map.js#L194-L220), timeline, bars and source grid. Use original `item.index` after sorting and `affects_user` for scope. Join via `source_id` and the exact `source_url`, including search hits whose feed has no URL. Keep untimed incidents in text and unmapped ones selectable in the list. With no alerts, offer the coverage view from #3. Keep focus at the trigger and provide Escape to clear.

### 6. Ask Claude to explain just this alert

**Judge sees** a single timeline entry expand after tapping **Explain this alert**. Claude leads with the location, timing or alternative. “Updating timeline · same check” appears during the follow-up. The selected crossing, timestamp and verdict stay put.

**Build** a typed `@Explain(index)` with `defineAction`. Wire `useTriggerAction` to `Renderer.onAction`. Extend [`BriefUIRequest`](../../api/index.py#L55-L84) with an optional allowlisted action, bounded index and capped prior program. Supply Claude with that incident's timing, summary and alternative as data. Let it compose a focused timeline from registered detail components that read those fields. Keep the existing per-IP limit. Stream the patch into a buffer, merge only at `done`, verify only the selected timeline changed and revalidate the whole card. Reuse the mounted root and library. Keep the previous document on error. Give `fake_document` a fixed patch for that index.

### 7. Compare 7:55 with 8:25

**Judge sees** a hollow 8:25 marker beside the solid 7:55 departure after tapping **+30 min**. The label says “Preview · unchecked.” Only **Check 8:25** runs a new trip check. Two rows then show each requested time, verdict, first advice and checked-at time. Matching results are useful too.

**Build** a bound radio group for 0, 15 or 30 minutes inside the map so Clear also works. Use [`tripDeparture` and `TimeAxis`](../../public/brief-ui.js#L21-L101) for unambiguous departures and a small two-pin caption when the timeline is absent. Offer Edit trip for ambiguous times or date rollover. On an explicit `@CheckLater` action, validate the offset, replace just the matched clock and retain the prior result before `checkTrip` clears it. Submit to `/api/radar`. Hold the first row through failure and offer Retry. Compare the two briefs directly. Reserve “changed since last check” for comparable sources on the same trip. Neither a new sailing nor a delay estimate follows from shifting a clock.

### 8. Light the radar from actual tool events

**Judge sees** a blip land when the official-page batch returns. The next appears only if Claude chooses another tool. A search for alternatives takes its own place on the trail. Each line remains readable, including a zero count. The finished trail becomes #2's summary.

**Build** an opt-in SSE response for [`POST /api/radar`](../../api/index.py#L74-L79), preserving JSON clients and the same limiter. Run the synchronous check in a worker, forward [`TripCheck.record`](../../api/radar.py#L231-L255) through a thread-safe queue and emit bounded step summaries followed by the filtered result or a terminal error. Use a POST fetch reader like [`briefEvents`](../../public/brief-ui.js#L291-L323). Handle disconnects and stale request IDs. One official batch produces one event. Show cache hits only if instrumented. Test through the deployed proxy. If it buffers, use #2's completed trace with no replay delay or duplicate request.

### Motion direction for the eight ideas

The four motion skills affected the ranking. **Motion-design** gives each decision one focal point. **Animate** favors immediate feedback for frequent actions. **Choreograph** keeps the answer available while the loader exits. **SVG-animation** makes #4 affordable by reusing two existing strokes. A longer ferry animation would compete with the departure and could look like vessel tracking.

| Element | Role | Starts | Duration | Motion | Relationship |
| --- | --- | --- | ---: | --- | --- |
| [Radar sweep](../../public/styles.css#L794-L805) | Ambient | Submit | 4 s loop | Existing rotation | Stops on result or error |
| [One radar blip](../../public/index.html#L65-L83) | Support | Actual tool event | 150 ms | Scale .95 → 1 and brighten | Together with its text, only in #8 |
| [Verdict](../../public/app.js#L325-L345) | Lead | Result | 200 ms | Rise 6 px and fade in | Carries the first advice in the same beat |
| [Outgoing loader](../../public/app.js#L409-L415) | Support | Result | 150 ms | Scale to .98 and fade | Overlap verdict out of flow, pointer events off |
| [New panel](../../public/styles.css#L490-L504) | Lead | First valid appearance | 200 ms | Rise 8 px and fade in | Only for a fresh panel. For a burst, start at 0, 45 and 85 ms, then group the rest |
| [Alternate stroke](../../public/sound-map.js#L178-L179) | Lead | First Plan B tap | 250 ms | Draw the mask once | Together with instant caption and primary line dimming |
| [Selected pin](../../public/sound-map.js#L194-L214) | Support | Tap | 150 ms | Scale .95 → 1 on the outline | Together with immediate time and source highlights |

**What stays still.** Keep coastlines fixed for comparison, counts fixed for reading, citations fixed for tapping and the clock fixed to the requested departure. Skip child entrances inside a moving panel. Suppress the existing vehicle pass, gauge count-up and repeated pulses when a comparison or patch takes focus.

**Feel check.** Use the existing gauge curve `cubic-bezier(.15,.71,.27,1)` for short reveals. Prefer CSS transitions on transform and opacity, with a small SVG stroke as the exception. Cancel or retarget on a second tap. Skip movement and delays for keyboard actions and reduced motion, including SMIL via `useReducedMotion`. Gate hover on a fine hover-capable pointer. At 390 px stack the caption immediately below the map. At 1440 px keep it alongside. Scrub a recording at the result handoff and halfway through a rapid A → B → A. Check for a blank frame, reversed stroke, clipped tip, stale response, lost focus or controls that have to wait.

## 3. Three-minute demo script

**Set up once the ideas are built.** Use a real Claude and Tavily session in tab A. Pick a future Pacific departure, adding the date if necessary. The example uses the preset's requested time. In tab B have a clearly labeled, timestamped replay of a prior Bainbridge check with a mapped incident, a cited alternate and its follow-up. If that example is unavailable, use a clearly labeled simulated scenario. `RADAR_FAKE_LLM=1` still calls Tavily and cannot guarantee a disruption or offline playback. Keep a local recording for a network failure.

| Clock | Do | Say |
| --- | --- | --- |
| 0:00–0:12 | Start the Bainbridge → downtown Seattle check immediately. **#2** | “I'm on Bainbridge. I want to leave at 7:55. Before I head for the dock, I need to know whether this crossing still works.” |
| 0:12–0:35 | Point to the trip and the first real event. Expand the trace if it has finished. **#8** | “Claude starts with the official pages. Tavily Extract reads Washington State Ferries, Sound Transit, Metro and WSDOT in one batch. Now watch what Claude asks for next.” Name the actual next call. If Search ran, read the query aloud. |
| 0:35–0:50 | Read the verdict, first advice and Pacific timestamp. Open **Build my map**. **#2** | “The answer for this departure is [verdict]. My next move is [first advice]. Here's what the app used to reach that conclusion.” |
| 0:50–1:08 | Point to the statement count, then expand the actual map assignment. **#1** | “Claude has a second job. It picks the panels and their order. That line just drew my crossing. The app fills in the checked facts, so the links stay tied to the original results.” |
| 1:08–1:20 | Tap the agency ring, then return to the map. **#3** | “We reached [count] of four official pages. If the ferry page fails, I want to see that gap before I leave home.” |
| 1:20–1:32 | Tap **+30 min**, then **Check 8:25** in A. **#7** | “What if I leave half an hour later? The hollow pin is a preview. Now I'm asking Claude to check that departure too.” |
| 1:32–1:51 | Switch to B with its replay or simulation label visible. Tap the pin and its source. **#5** | “While that runs, here's [an earlier check / a simulated example] on the same crossing. This pin is the alert that affects the rider. Here's its timing and the page behind it.” |
| 1:51–2:08 | Show **Explain this alert** and the changed timeline. **#6** | “Watch the timeline. This follow-up reorganizes one alert around what matters for my departure. The map stays put and the original check time stays visible.” |
| 2:08–2:28 | Switch to **Plan B**, point to Kingston–Edmonds and read the first step. **#4** | “Here’s the other crossing, north of my original one. Before making that drive, the first thing I'd do is [first step]. I can open the source right here.” |
| 2:28–2:48 | Return to A and compare both rows. **#7** | “Back to the live trip. At 7:55 I got [verdict]. At 8:25 I got [verdict].” Read the changed advice, or say “The later check gives me the same advice. I have no evidence that waiting helps.” |
| 2:48–3:00 | Leave the live recommendation and source visible. | “For this trip, I'd [action]. That's Rainier. Before you leave for the dock, you can see what matters, check the evidence and choose your next move.” |

**Keep the clock honest.** If A is still waiting at 0:35, identify the replay and use it for the walkthrough. Return to A when ready. If the later check is pending at 2:28, say so and close on the first confirmed result. If a stream fails, show the standard advice, trace and citation. A live Clear result is a successful check. Never manufacture a changed feed, cancellation, sailing time or tool call.

**For the 90-minute build**, use the completed trace during the opening, the existing marker tooltip in B and the standard Recheck button in A. Spend the explanation beat on the original bulletin. Compare available source fingerprints only after a repeat check. Matching Tavily requests may be cached for 60 seconds per worker. Both API routes share the [default limits](../../api/index.py#L21-L54) of five requests per minute and 30 per hour per IP on each instance.
