import { createElement as h } from "https://esm.sh/react@19.2.9?target=es2022";
import { createRoot } from "https://esm.sh/react-dom@19.2.9/client?target=es2022&deps=react@19.2.9";
import { createLibrary, createParser, defineComponent, Renderer } from "https://esm.sh/@openuidev/react-lang@1.3.0?target=es2022&deps=react@19.2.9,react-dom@19.2.9,zod@4.1.12,@openuidev/lang-core@1.3.0";
import { z } from "https://esm.sh/zod@4.1.12/v4?target=es2022";

const verdicts = {
  clear: ["Clear", "ok", "✓"], watch: ["Watch", "warn", "!"], disrupted: ["Disrupted", "cancel", "×"],
};
const severityLevels = {
  info: ["Info", 1, "info"], minor: ["Minor", 2, "warn"], major: ["Major", 3, "cancel"],
};
const travelModes = ["ferry", "bridge", "road", "rail", "bus", "walk", "unspecified"];
const clockPattern = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?\s*m\.?\b\.?/gi;

function clockMinutes(match) {
  return (Number(match[1]) % 12 + (match[3].toLowerCase() === "p" ? 12 : 0)) * 60 + Number(match[2] ?? 0);
}

function tripDeparture(trip) {
  const clocks = [...trip.matchAll(clockPattern)];
  if (clocks.length !== 1 || /\b(?:arriv\w*|by|before|after|between)\b/i.test(trip)) return null;
  const clock = clocks[0];
  return [clock[0], clockMinutes(clock)];
}

function incidentClock(timing) {
  const clock = [...timing.matchAll(clockPattern)][0];
  const remainder = clock && timing.slice(clock.index + clock[0].length).trim();
  return clock?.index === 0 && (!remainder || /^(?:PT|PST|PDT)$/i.test(remainder))
    ? clockMinutes(clock)
    : null;
}

function label(text, max = 180) {
  return text?.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

function chip(text, tone) {
  return h("span", { className: "badge tone-" + tone }, text);
}

function panel(className, title, ...children) {
  return h("section", { className: "generated-panel " + className }, h("h4", null, title), ...children);
}

function stepList(steps) {
  return h("ol", { className: "generated-steps" },
    steps.map((step, index) => h("li", { key: index }, label(step, 280))));
}

function briefLibrary({ brief, sources, trip = "", snapshot = {} }, citations) {
  const [verdict, tone, symbol] = verdicts[brief.status];
  const plan = brief.status === "clear" ? null : brief.plan_b;
  const departure = tripDeparture(trip);
  const define = (name, schema, component) => defineComponent({
    name, props: z.object(schema), description: name, component,
  });
  const citation = (url, text) => {
    const href = citations.get(url);
    return href
      ? h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text)
      : null;
  };
  const incidentIndexes = z.array(z.number().int().min(0).max(11)).max(6);
  const incidents = (indexes) => [...new Set(indexes)].flatMap((i) =>
    brief.disruptions[i] ? [{ ...brief.disruptions[i], index: i }] : []);

  const StatusHero = define("StatusHero", {}, () =>
    h("div", { className: "generated-hero tone-" + tone },
      h("span", { className: "generated-signal", "aria-hidden": true }, symbol),
      h("div", null,
        h("p", { className: "mono generated-verdict" }, verdict),
        h("h3", null, label(brief.headline)),
        brief.status === "clear" && stepList(brief.advice))));

  const RouteLine = define("RouteLine", {
    stops: z.array(z.string().trim().min(1).max(100)).max(5),
    modes: z.array(z.enum(travelModes)).max(4),
  }, ({ props }) => {
    const tripText = trip.toLowerCase();
    const { stops, modes } = props;
    const valid = stops.length >= 2 && stops.length === modes.length + 1 &&
      stops.every((stop) => tripText.includes(stop.toLowerCase()));
    if (!valid) return trip ? panel("generated-route", "Requested trip", h("p", null, label(trip))) : null;
    return panel("generated-route", "Route",
      h("ol", { className: "generated-route-stops" }, stops.map((stop, index) => {
        const mode = modes[index - 1];
        const legAlert = mode && brief.disruptions.some((item) =>
          item.mode === mode && item.affects_user);
        const legTone = legAlert || brief.status === "clear" ? tone : "info";
        return h("li", { key: index },
          index > 0 && h("span", { className: "generated-leg mono tone-" + legTone },
            mode === "unspecified" ? "" : mode,
            legAlert && h("span", { className: "generated-dot", role: "img", "aria-label": "Mode advisory" })),
          h("span", { className: "generated-stop" }, stop));
      })));
  });

  const IncidentTimeline = define("IncidentTimeline", { indexes: incidentIndexes }, ({ props }) => {
    const entries = incidents(props.indexes);
    const timed = [];
    const untimed = [];
    for (const item of entries) {
      const time = departure ? incidentClock(item.when) : null;
      if (time === null) untimed.push(item);
      else timed.push({ ...item, time });
    }
    if (departure) timed.push({ time: departure[1], isDeparture: true });
    timed.sort((a, b) => a.time - b.time || Number(!!b.isDeparture) - Number(!!a.isDeparture));

    const row = (item) => {
      if (item.isDeparture) return h("li", { key: "departure", className: "generated-departure" },
        h("span", { className: "mono" }, "Requested departure"),
        h("strong", null, departure[0]));
      const [, , itemTone] = severityLevels[item.severity];
      const offset = item.time === undefined ? null : item.time - departure[1];
      return h("li", { key: item.index, className: "tone-" + itemTone },
        h("div", { className: "generated-meta" },
          h("span", { className: "mono" }, label(item.when, 100),
            offset !== null && h("span", { className: "generated-offset" },
              offset === 0 ? "Departure time" : `${offset > 0 ? "+" : "−"}${Math.abs(offset)} min`)),
          chip(item.affects_user ? "On route" : "Elsewhere", item.affects_user ? itemTone : "info")),
        h("strong", null, label(item.title, 130)),
        item.summary !== item.title && h("p", null, label(item.summary, 220)),
        citation(item.source_url, "Source ↗"));
    };
    return panel("generated-timeline", "Incident timeline",
      timed.length > 1 && h("p", { className: "generated-caption" }, "Ordered by clock time"),
      timed.length > 0 && h("ol", { className: "generated-track" }, timed.map(row)),
      timed.length > 0 && untimed.length > 0 &&
        h("p", { className: "generated-caption" }, "Other incident timing"),
      untimed.length > 0 && h("ul", { className: "generated-track" }, untimed.map(row)),
      !entries.length && h("p", { className: "generated-caption" }, "No incidents in this brief."));
  });

  const ImpactChart = define("ImpactChart", { indexes: incidentIndexes }, ({ props }) => {
    const entries = incidents(props.indexes);
    if (!entries.length) return null;
    return panel("generated-impact", "Incident severity",
      h("ul", { className: "generated-bars" }, entries.map((item) => {
        const [level, width, itemTone] = severityLevels[item.severity];
        return h("li", { key: item.index, className: "tone-" + itemTone },
          h("div", { className: "generated-meta" },
            h("span", { className: "mono" }, item.mode), chip(level, itemTone)),
          h("strong", null, label(item.title, 130)),
          h("div", { className: "generated-bar", "aria-hidden": true },
            [1, 2, 3].map((segment) => h("i", { key: segment, "data-filled": segment <= width }))));
      })));
  });

  const AdviceSteps = define("AdviceSteps", {}, () =>
    panel("generated-advice", "Next steps", stepList(brief.advice)));

  const PlanSteps = define("PlanSteps", {}, () => plan && panel("generated-plan", "Plan B",
    h("strong", { className: "generated-plan-route" }, label(plan.route, 150)),
    h("p", null, label(plan.why, 220)),
    plan.leave_by && chip("Leave by " + label(plan.leave_by, 70), "warn"),
    stepList(plan.steps),
    h("div", { className: "generated-links" }, [...new Set(plan.citations)].map((url, index) =>
      h("span", { key: url }, citation(url, `Plan B source ${index + 1} ↗`))))));

  const SourceGrid = define("SourceGrid", {}, () => {
    const feeds = sources ?? [];
    const live = feeds.filter(({ ok }) => ok).length;
    const feedUrls = new Set(feeds.map(({ url }) => url));
    const extra = new Map();
    for (const item of brief.disruptions) {
      if (!feedUrls.has(item.source_url) && !extra.has(item.source_url))
        extra.set(item.source_url, label(item.title, 100));
    }
    for (const url of plan?.citations ?? []) {
      if (!feedUrls.has(url) && !extra.has(url)) extra.set(url, "Plan B source");
    }
    return panel("generated-sources", "Sources",
      feeds.length > 0 && h("p", { className: "generated-caption" }, `${live} of ${feeds.length} checks available`),
      h("ul", { className: "generated-source-grid" },
        feeds.map((source) => {
          const [state, sourceTone] = source.ok ? ["Checked", "ok"]
            : Object.hasOwn(snapshot, source.id) ? ["Stale", "warn"] : ["Unavailable", "cancel"];
          const name = label(source.name ?? source.id, 110);
          const [title] = name.split(" · ", 1);
          return h("li", { key: source.id, className: "tone-" + sourceTone },
            h("span", { className: "generated-source-state mono" },
              h("i", { className: "generated-dot", "aria-hidden": true }), state),
            citation(source.url, name) ?? h("span", { title: name }, title));
        }),
        Array.from(extra, ([url, name]) => {
          const link = citation(url, name);
          return link && h("li", { key: url },
            h("span", { className: "generated-source-state mono" }, "Citation"), link);
        })),
      !feeds.length && !extra.size && h("p", { className: "generated-caption" }, "No sources in this brief."));
  });

  const children = [StatusHero, RouteLine, IncidentTimeline, ImpactChart, AdviceSteps, PlanSteps, SourceGrid];
  const Card = define("Card", { children: z.array(z.union(children.map((child) => child.ref))).max(7) },
    ({ props, renderNode }) => h("div", { className: "generated-card", "data-verdict": brief.status },
      renderNode(props.children)));
  return createLibrary({ root: "Card", components: [Card, ...children] });
}

async function* briefEvents(result, signal) {
  const response = await fetch("/api/brief-ui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(result),
    signal,
  });
  if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
    throw new Error("Brief stream is unavailable", { cause: response });
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Brief stream ended early");
      pending += value;
      const events = pending.split("\n\n");
      pending = events.pop();
      for (const event of events) {
        if (!event.startsWith("data: ")) throw new Error("Invalid brief event");
        const data = JSON.parse(event.slice(6));
        if (data.done === true) return;
        if (typeof data.text !== "string") throw new Error("Invalid brief text");
        yield data.text;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function renderBriefUI(container, result, citations, signal, onFailure) {
  signal.throwIfAborted();
  const library = briefLibrary(result, citations);
  const fail = () => queueMicrotask(onFailure);
  const root = createRoot(container, { onCaughtError: fail, onUncaughtError: fail });
  signal.addEventListener("abort", () => root.unmount(), { once: true });

  let response = "";
  function render(isStreaming) {
    root.render(h(Renderer, {
      response, library, isStreaming,
      onError: (errors) => {
        if (!isStreaming && errors.length) fail();
      },
    }));
  }

  for await (const text of briefEvents(result, signal)) {
    signal.throwIfAborted();
    response += text;
    if (response.length > 16000) throw new Error("OpenUI brief is too long");
    render(true);
  }
  signal.throwIfAborted();
  const { root: card, meta } = createParser(library.toJSONSchema(), library.root).parse(response);
  if (card?.typeName !== "Card" || !card.props.children?.length ||
      meta.incomplete || meta.unresolved.length || meta.orphaned.length || meta.errors.length) {
    throw new Error("Invalid OpenUI brief");
  }
  render(false);
}
