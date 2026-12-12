import { createElement as h, useEffect, useState } from "https://esm.sh/react@19.2.9?target=es2022";
import { createRoot } from "https://esm.sh/react-dom@19.2.9/client?target=es2022&deps=react@19.2.9";
import { createLibrary, createParser, defineComponent, Renderer } from "https://esm.sh/@openuidev/react-lang@1.3.0?target=es2022&deps=react@19.2.9,react-dom@19.2.9,zod@4.1.12,@openuidev/lang-core@1.3.0";
import { z } from "https://esm.sh/zod@4.1.12/v4?target=es2022";

import { SoundMapView, useReducedMotion } from "./sound-map.js";
import { hazardCard, weatherStrip } from "./weather.js";

const verdicts = {
  clear: ["Clear", "ok", .33], watch: ["Watch", "warn", .66], disrupted: ["Disrupted", "cancel", 1],
};
const severityLevels = {
  info: ["Info", "info"], minor: ["Minor", "warn"], major: ["Major", "cancel"],
};
const travelModes = ["ferry", "bridge", "road", "rail", "bus", "walk", "unspecified"];
const clockPattern = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?\s*m\.?\b\.?/gi;

function clockMinutes(match) {
  return (Number(match[1]) % 12 + (match[3].toLowerCase() === "p" ? 12 : 0)) * 60 + Number(match[2] ?? 0);
}

function tripDeparture(trip) {
  const clocks = [...trip.matchAll(clockPattern)];
  if (clocks.length !== 1) return null;
  const clock = clocks[0];
  const before = trip.slice(0, clock.index);
  if (/\barriv\w*\b/i.test(before) || /\b(?:by|before|after|between)\s*$/i.test(before)) return null;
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
  if (!text || text.length <= max) return text;
  const clipped = text.slice(0, max - 1).trimEnd();
  const boundary = clipped.lastIndexOf(" ");
  return (boundary > max * .75 ? clipped.slice(0, boundary) : clipped) + "…";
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

const pacificClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", hour12: true,
});

function offsetFrom(minutes, center) {
  return ((minutes - center + 2160) % 1440) - 720;
}

function formatClock(minutes) {
  const clock = (minutes + 1440) % 1440;
  return `${Math.floor(clock / 60) % 12 || 12}:${String(clock % 60).padStart(2, "0")} ${clock < 720 ? "AM" : "PM"}`;
}

function TimeAxis({ departure, timed }) {
  const [now, setNow] = useState(() => pacificClock.format(new Date()));
  useEffect(() => {
    const id = setInterval(() => setNow(pacificClock.format(new Date())), 15000);
    return () => clearInterval(id);
  }, []);
  const center = departure?.[1] ?? incidentClock(now);
  const radius = Math.min(720, Math.max(60,
    ...timed.map(({ time }) => Math.ceil(Math.abs(offsetFrom(time, center)) / 30) * 30)));
  const nowOffset = offsetFrom(incidentClock(now), center);
  const position = (offset) => `${50 + 46 * Math.max(-1, Math.min(1, offset / radius))}%`;
  const displayTimes = [...new Set(timed.map(({ time }) => time))];
  return h("div", { className: "generated-time-axis" },
    h("div", { className: "generated-time-key" },
      h("span", null, h("i", { className: "generated-now-pin" }), `Now · ${now} PT`),
      departure && h("span", null, h("i", { className: "generated-departure-pin" }), `Departure · ${departure[0]}`)),
    h("div", { className: "generated-axis-plot", "aria-hidden": true },
      h("div", { className: "generated-axis-line" }),
      h("i", { className: "generated-now-pin", style: { left: position(nowOffset) },
        "data-outside": nowOffset < -radius ? "before" : nowOffset > radius ? "after" : undefined }),
      departure && h("i", { className: "generated-departure-pin", style: { left: "50%" } }),
      displayTimes.map((time, index) => {
        const group = timed.filter((item) => item.time === time);
        const severity = ["major", "minor", "info"].find((level) => group.some((item) => item.severity === level));
        return h("i", { key: time, className: "generated-axis-incident tone-" + severityLevels[severity][1],
          style: { left: position(offsetFrom(time, center)), "--pin-delay": `${index * 120}ms` },
          title: group.map((item) => label(item.title, 130)).join(" · ") });
      })),
    h("div", { className: "generated-axis-times mono", "aria-hidden": true },
      h("span", null, formatClock(center - radius)), h("span", null, formatClock(center + radius))));
}

function ConfidenceNumber({ confidence }) {
  const reducedMotion = useReducedMotion();
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (reducedMotion || !confidence) return;
    const start = performance.now();
    let frame;
    const count = (now) => {
      const progress = Math.min(1, (now - start) / 1050);
      setValue(Math.round(confidence * (1 - (1 - progress) ** 3)));
      if (progress < 1) frame = requestAnimationFrame(count);
    };
    frame = requestAnimationFrame(count);
    return () => cancelAnimationFrame(frame);
  }, [confidence, reducedMotion]);
  return h("strong", { className: "generated-confidence-number", "aria-hidden": true },
    confidence === null ? "—" : `${reducedMotion ? confidence : value}%`);
}

function briefLibrary({ brief, sources = [], trip = "", snapshot = {} }, citations) {
  const [verdict, tone, sweep] = verdicts[brief.status];
  const plan = brief.status === "clear" ? null : brief.plan_b;
  const departure = tripDeparture(trip);
  const define = (name, schema, component) => defineComponent({
    name, props: z.object(schema), description: name, component,
  });
  const citation = (url, text, label) => {
    const href = citations.get(url);
    return href
      ? h("a", { href, target: "_blank", rel: "noopener noreferrer", "aria-label": label }, text)
      : null;
  };
  const incidentIndexes = z.array(z.number().int().min(0).max(11)).max(6);
  const incidents = (indexes) => [...new Set(indexes)].flatMap((i) =>
    brief.disruptions[i] ? [{ ...brief.disruptions[i], index: i }] : []);

  const SoundMap = define("SoundMap", {
    stops: z.array(z.string().trim().min(1).max(100)).max(5),
    modes: z.array(z.enum(travelModes)).max(4),
    indexes: incidentIndexes,
  }, ({ props }) => {
    const tripText = trip.toLowerCase();
    const { stops, modes } = props;
    const valid = stops.length >= 2 && stops.length === modes.length + 1 &&
      stops.every((stop) => tripText.includes(stop.toLowerCase()));
    return h(SoundMapView, { trip, stops: valid ? stops : [], modes: valid ? modes : [],
      incidents: incidents(props.indexes), hazards: brief.hazards ?? [], plan, citation, label });
  });

  const StatusRing = define("StatusRing", {}, () => {
    const available = sources.filter(({ ok }) => ok).length;
    const confidence = sources.length ? Math.round(100 * available / sources.length) : null;
    return h("section", { className: "generated-panel generated-status-ring tone-" + tone },
      h("div", { className: "generated-gauge", style: { "--gauge-end": 100 - 75 * sweep } },
        h("svg", { viewBox: "0 0 160 160", "aria-hidden": true },
          h("circle", { className: "generated-gauge-ticks", cx: 80, cy: 80, r: 76, pathLength: 100 }),
          h("circle", { className: "generated-gauge-track", cx: 80, cy: 80, r: 65, pathLength: 100 }),
          h("circle", { className: "generated-gauge-value", cx: 80, cy: 80, r: 65, pathLength: 100 })),
        h("div", { className: "generated-gauge-readout" },
          h(ConfidenceNumber, { confidence }),
          h("span", { className: "sr-only" }, confidence === null ? "Source confidence unavailable" : `${confidence}% source confidence`),
          h("span", { className: "mono", "aria-hidden": true }, "Source confidence"))),
      h("div", { className: "generated-ring-copy" },
        h("p", { className: "mono generated-verdict" }, verdict),
        h("h3", null, label(brief.headline)),
        h("p", { className: "generated-caption" }, sources.length
          ? `${available} of ${sources.length} source checks available` : "No source checks reported"),
        brief.status === "clear" && stepList(brief.advice)));
  });

  const IncidentTimeline = define("IncidentTimeline", { indexes: incidentIndexes }, ({ props }) => {
    const entries = incidents(props.indexes);
    const timed = [];
    const untimed = [];
    for (const item of entries) {
      const time = incidentClock(item.when);
      if (time === null) untimed.push(item);
      else timed.push({ ...item, time });
    }
    timed.sort((a, b) => departure
      ? offsetFrom(a.time, departure[1]) - offsetFrom(b.time, departure[1])
      : a.time - b.time);

    const row = (item) => {
      const [, itemTone] = severityLevels[item.severity];
      const offset = !departure || item.time === undefined ? null : offsetFrom(item.time, departure[1]);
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
      h(TimeAxis, { departure, timed }),
      timed.length > 0 && h("ol", { className: "generated-track" }, timed.map(row)),
      untimed.length > 0 && h("p", { className: "generated-caption" }, "Other incident timing"),
      untimed.length > 0 && h("ul", { className: "generated-track" }, untimed.map(row)),
      !entries.length && h("p", { className: "generated-caption" }, "No incidents in this brief."));
  });

  const ImpactChart = define("ImpactChart", { indexes: incidentIndexes }, ({ props }) => {
    const entries = incidents(props.indexes);
    if (!entries.length) return null;
    const modes = ["ferry", "bridge", "rail", "bus", "road", "weather"]
      .filter((mode) => mode !== "weather" || entries.some((item) => item.mode === mode))
      .map((mode) => {
        const items = entries.filter((item) => item.mode === mode);
        const levels = ["major", "minor", "info"].map((severity) => ({
          severity, count: items.filter((item) => item.severity === severity).length,
        }));
        return { mode, levels, total: items.length };
      });
    const maximum = Math.max(...modes.map(({ total }) => total));
    return panel("generated-impact", "Severity by mode",
      h("ul", { className: "generated-impact-legend" }, Object.entries(severityLevels).reverse()
        .map(([severity, [title, itemTone]]) => h("li", { key: severity, className: "tone-" + itemTone },
          h("i", { className: "generated-dot", "aria-hidden": true }), title))),
      h("ul", { className: "generated-bars" }, modes.map(({ mode, levels, total }, i) =>
        h("li", { key: mode },
          h("span", { className: "mono" }, mode),
          h("div", { className: "generated-bar", "aria-hidden": true },
            h("div", { style: { "--bar-delay": `${i * 95}ms` } },
              levels.map(({ severity, count }) => count > 0 && h("i", {
                key: severity, className: "tone-" + severityLevels[severity][1],
                style: { flexBasis: `${100 * count / maximum}%` },
              })))),
          h("span", { className: "generated-bar-count" }, total),
          total > 0 && h("span", { className: "sr-only" },
            levels.filter(({ count }) => count).map(({ count, severity }) => `${count} ${severity}`).join(", "))))));
  });

  const AdviceSteps = define("AdviceSteps", {}, () =>
    panel("generated-advice", "Next steps", stepList(brief.advice)));

  const WeatherStrip = define("WeatherStrip", {}, () => weatherStrip(h, brief.weather, citation, "h4"));
  const HazardCard = define("HazardCard", {}, () => hazardCard(h, brief.hazards, citation, "h4"));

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
          const [state, sourceTone] = source.ok ? ["Verified", "ok"]
            : Object.hasOwn(snapshot, source.id) ? ["Stale", "warn"] : ["Unavailable", "cancel"];
          const name = label(source.name ?? source.id, 110);
          const [title] = name.split(" · ", 1);
          return h("li", { key: source.id, className: "tone-" + sourceTone },
            h("span", { className: "generated-source-state mono" },
              h("i", { className: "generated-dot", "aria-hidden": true }), state,
              source.ok && h("svg", { className: "generated-source-check", viewBox: "0 0 16 16", "aria-hidden": true },
                h("path", { d: "m3 8 3 3 7-7", pathLength: 1 }))),
            citation(source.url, name) ?? h("span", { title: name }, title));
        }),
        Array.from(extra, ([url, name]) => {
          const link = citation(url, name);
          return link && h("li", { key: url },
            h("span", { className: "generated-source-state mono" }, "Citation"), link);
        })),
      !feeds.length && !extra.size && h("p", { className: "generated-caption" }, "No sources in this brief."));
  });

  const children = [SoundMap, StatusRing, IncidentTimeline, ImpactChart, AdviceSteps, PlanSteps, SourceGrid,
    WeatherStrip, HazardCard];
  const Card = define("Card", { children: z.array(z.union(children.map((child) => child.ref))).max(9) },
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
  let streamedLength = 0;
  function render(response, isStreaming) {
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
    const lastLine = response.lastIndexOf("\n") + 1;
    if (lastLine > streamedLength) {
      streamedLength = lastLine;
      render(response.slice(0, lastLine), true);
    }
  }
  signal.throwIfAborted();
  const { root: card, meta } = createParser(library.toJSONSchema(), library.root).parse(response);
  if (card?.typeName !== "Card" || !card.props.children?.length ||
      meta.incomplete || meta.unresolved.length || meta.orphaned.length || meta.errors.length) {
    throw new Error("Invalid OpenUI brief");
  }
  render(response, false);
}
