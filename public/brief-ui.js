// OpenUI Lang 1.3.0 supports progressive rendering, custom component libraries, typed
// action callbacks, reactive $variables, conditional expressions and bound form inputs.
// Tabs and dusk-glass theming come from our components and CSS. The host sends follow-ups
// to Claude and uses mergeStatements to apply edits to the mounted renderer.
// https://www.openui.com/docs/openui-lang/interactivity
// https://github.com/thesysdev/openui/blob/fa0fc41/packages/react-lang/src/exports.ts
import { createContext, createElement as h, useContext, useEffect, useId, useState } from "https://esm.sh/react@19.2.9?target=es2022";
import { createRoot } from "https://esm.sh/react-dom@19.2.9/client?target=es2022&deps=react@19.2.9";
import { createLibrary, createParser, defineAction, defineComponent, mergeStatements, reactive, Renderer, useIsStreaming, useStateField, useTriggerAction } from "https://esm.sh/@openuidev/react-lang@1.3.0?target=es2022&deps=react@19.2.9,react-dom@19.2.9,zod@4.1.12,@openuidev/lang-core@1.3.0";
import { z } from "https://esm.sh/zod@4.1.12/v4?target=es2022";

import { SoundMapView } from "./sound-map.js";
import { hazardCard, weatherStrip } from "./weather.js";
import { eventCard } from "./events.js";

const verdicts = {
  clear: ["Clear", "ok"], watch: ["Watch", "warn"], disrupted: ["Disrupted", "cancel"],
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

function TimeAxis({ departure, timed, sample }) {
  const [now, setNow] = useState(() => sample ? "7:30 AM" : pacificClock.format(new Date()));
  useEffect(() => {
    if (sample) return;
    const id = setInterval(() => setNow(pacificClock.format(new Date())), 15000);
    return () => clearInterval(id);
  }, [sample]);
  const center = departure?.[1] ?? incidentClock(now);
  const radius = Math.min(720, Math.max(60,
    ...timed.map(({ time }) => Math.ceil(Math.abs(offsetFrom(time, center)) / 30) * 30)));
  const nowOffset = offsetFrom(incidentClock(now), center);
  const position = (offset) => `${50 + 46 * Math.max(-1, Math.min(1, offset / radius))}%`;
  const displayTimes = [...new Set(timed.map(({ time }) => time))];
  return h("div", { className: "generated-time-axis" },
    h("div", { className: "generated-time-key" },
      h("span", null, h("i", { className: "generated-now-pin" }), `${sample ? "Sample check" : "Now"} · ${now} PT`),
      departure && h("span", null, h("i", { className: "generated-departure-pin" }), `Departure · ${departure[0]}`)),
    h("div", { className: "generated-axis-plot", "aria-hidden": true },
      h("div", { className: "generated-axis-line" }),
      h("i", { className: "generated-now-pin", style: { left: position(nowOffset) },
        "data-outside": nowOffset < -radius ? "before" : nowOffset > radius ? "after" : undefined }),
      departure && h("i", { className: "generated-departure-pin", style: { left: "50%" } }),
      displayTimes.map((time) => {
        const group = timed.filter((item) => item.time === time);
        const severity = ["major", "minor", "info"].find((level) => group.some((item) => item.severity === level));
        return h("i", { key: time, className: "generated-axis-incident tone-" + severityLevels[severity][1],
          style: { left: position(offsetFrom(time, center)) },
          title: group.map((item) => label(item.title, 130)).join(" · ") });
      })),
    h("div", { className: "generated-axis-times mono", "aria-hidden": true },
      h("span", null, formatClock(center - radius)), h("span", null, formatClock(center + radius))));
}

const officialFeeds = [
  ["wsf", "WSF"], ["soundtransit", "Sound Transit"], ["metro", "Metro"], ["wsdot_news", "WSDOT"],
];
const actionLabels = {
  plan: "Review Plan B", departure: "Review later departure",
  explain: "Explain this alert", coverage: "Review source checks",
};
const detailKinds = {
  plan: ["route", "directions"], departure: ["departure", "advice"],
  explain: ["incident", "timing"], coverage: ["official", "sources"],
};
const FollowUpContext = createContext(null);
const allowedOffsets = [15, 30];
const tabs = [["map", "Map"], ["timeline", "Timeline"], ["sources", "Sources"]];
const BriefAction = defineAction({
  name: "BriefAction",
  params: z.object({ kind: z.enum(Object.keys(actionLabels)), index: z.number().int().min(0).max(11) }),
});

// Counts the ring readout up from 0 on mount; skipped entirely under reduced motion.
function CountUp({ to, total }) {
  const [value, setValue] = useState(to);
  useEffect(() => {
    if (!to || matchMedia("(prefers-reduced-motion: reduce)").matches) { setValue(to); return undefined; }
    let frame;
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start - 250) / 700);
      setValue(Math.round(to * (1 - (1 - Math.max(0, t)) ** 3)));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    setValue(0);
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [to]);
  return `${value}/${total}`;
}

function CoverageRing({ feeds, available, streaming, onClick }) {
  return h("button", { type: "button", className: "generated-gauge", onClick, "aria-disabled": streaming,
    "aria-label": `View sources. ${available} of ${feeds.length} official pages available` },
    h("svg", { viewBox: "0 0 160 160", "aria-hidden": true },
      feeds.map(({ id, ok }, i) => h("circle", { key: id, cx: 80, cy: 80, r: 65, pathLength: 100,
        className: ok ? "coverage-available" : "coverage-missing", strokeDasharray: "20 80",
        transform: `rotate(${-81 + 90 * i} 80 80)` }))),
    h("span", { className: "generated-gauge-readout", "aria-hidden": true },
      h("strong", { className: "generated-coverage-number" }, h(CountUp, { to: available, total: feeds.length })),
      h("span", { className: "mono" }, "Official pages")));
}

function briefLibrary({ brief, sources = [], trip = "", snapshot = {}, demo_sample: sample }, citations) {
  const [verdict, tone] = verdicts[brief.status];
  const plan = brief.status === "clear" ? null : brief.plan_b;
  const departure = tripDeparture(trip);
  const offsets = allowedOffsets.filter((minutes) => departure && departure[1] + minutes < 1440);
  const feeds = officialFeeds.map(([id, name]) => ({
    id, name, ok: sources.some((source) => source.id === id && source.ok),
  }));
  const available = feeds.filter(({ ok }) => ok).length;
  const missing = feeds.filter(({ ok }) => !ok).map(({ name }) => name);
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
    route: reactive(z.enum(["primary", "plan"])),
  }, ({ props }) => {
    const route = useStateField("route", props.route);
    const tripText = trip.toLowerCase();
    const { stops, modes } = props;
    const valid = stops.length >= 2 && stops.length === modes.length + 1 &&
      stops.every((stop) => tripText.includes(stop.toLowerCase()));
    return h(SoundMapView, { trip, stops: valid ? stops : [],
      incidents: incidents(props.indexes), hazards: brief.hazards, events: brief.events, plan, route, citation, label });
  });

  const StatusRing = define("StatusRing", {
    pane: reactive(z.enum(["map", "timeline", "sources"])),
  }, ({ props }) => {
    const pane = useStateField("pane", props.pane);
    const streaming = useIsStreaming();
    return h("section", { className: "generated-panel generated-status-ring tone-" + tone },
      h(CoverageRing, { feeds, available, streaming, onClick: () => { if (!streaming) pane.setValue("sources"); } }),
      h("div", { className: "generated-ring-copy" },
        h("p", { className: "mono generated-verdict" }, verdict),
        h("h3", null, label(brief.headline)),
        h("p", { className: "generated-caption" }, `${available} of ${feeds.length} official pages available`),
        missing.length > 0 && h("p", { className: "generated-caption" }, `Unavailable: ${missing.join(", ")}`),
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
      h(TimeAxis, { departure, timed, sample }),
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
      h("ul", { className: "generated-bars" }, modes.map(({ mode, levels, total }) =>
        h("li", { key: mode },
          h("span", { className: "mono" }, mode),
          h("div", { className: "generated-bar", "aria-hidden": true },
            h("div", null,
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
  const EventCard = define("EventCard", {}, () => eventCard(h, brief.events, citation, "h4"));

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
    for (const item of brief.weather ?? []) {
      if (!feedUrls.has(item.source_url) && !extra.has(item.source_url))
        extra.set(item.source_url, `Forecast for ${item.label}`);
    }
    for (const item of brief.hazards ?? []) {
      if (!feedUrls.has(item.source_url) && !extra.has(item.source_url))
        extra.set(item.source_url, label(item.title, 100));
    }
    for (const item of brief.events ?? []) {
      if (!feedUrls.has(item.source_url) && !extra.has(item.source_url))
        extra.set(item.source_url, label(item.name, 100));
    }
    for (const url of plan?.citations ?? []) {
      if (!feedUrls.has(url) && !extra.has(url)) extra.set(url, "Plan B source");
    }
    return panel("generated-sources", "Sources",
      feeds.length > 0 && h("p", { className: "generated-caption" }, `${live} of ${feeds.length} checks available`),
      h("ul", { className: "generated-source-grid" },
        feeds.map((source) => {
          const [state, sourceTone] = source.ok ? ["Available", "ok"]
            : Object.hasOwn(snapshot, source.id) ? ["Previously checked", "warn"] : ["Unavailable", "cancel"];
          const name = label(source.name ?? source.id, 110);
          const [title] = name.split(" · ", 1);
          return h("li", { key: source.id, className: "tone-" + sourceTone },
            h("span", { className: "generated-source-state mono" },
              h("i", { className: "generated-dot", "aria-hidden": true }), state,
              source.ok && h("svg", { className: "generated-source-check", viewBox: "0 0 16 16", "aria-hidden": true },
                h("path", { d: "m3 8 3 3 7-7", pathLength: 1 }))),
            citation(source.url, name) ?? h("span", { title: name }, title),
            !source.ok && Object.hasOwn(snapshot, source.id) && h("span", null, "Unavailable now"));
        }),
        Array.from(extra, ([url, name]) => {
          const link = citation(url, name);
          return link && h("li", { key: url },
            h("span", { className: "generated-source-state mono" }, "Citation"), link);
        })),
      !feeds.length && !extra.size && h("p", { className: "generated-caption" }, "No sources in this brief."));
  });

  const ActionButton = define("ActionButton", { action: BriefAction.ref }, ({ props }) => {
    const streaming = useIsStreaming();
    const trigger = useTriggerAction();
    const { kind, index } = props.action?.steps?.[0]?.params ?? {};
    if (!Object.hasOwn(actionLabels, kind) || (kind === "departure" && !offsets.length) ||
        (kind === "plan" && !plan) || (kind === "explain" && !brief.disruptions[index])) return null;
    return h("button", { type: "button", "aria-disabled": streaming,
      onClick: () => { if (!streaming) trigger(actionLabels[kind], undefined, props.action); } },
      actionLabels[kind]);
  });

  const Detail = define("Detail", { kind: z.enum(Object.values(detailKinds).flat()) }, ({ props }) => {
    const action = useContext(FollowUpContext);
    if (!action || !detailKinds[action.kind].includes(props.kind)) return null;
    const incident = brief.disruptions[action.index];
    switch (props.kind) {
      case "route":
        return h("p", null, h("strong", null, label(plan.route, 150)), " ", label(plan.why, 220));
      case "directions":
        return h("div", null, stepList(plan.steps),
          citation(plan.citations[0], "Plan B source ↗"));
      case "departure":
        return h("p", null, h("strong", null, `${departure[0]} → ${formatClock(departure[1] + action.offset)}`),
          " · Preview only. Check the operator for sailing availability.");
      case "advice":
        return h("div", null, h("p", null, "Advice from your original check"), stepList(brief.advice),
          hazardCard(h, brief.hazards, citation, "h4"), weatherStrip(h, brief.weather, citation, "h4"));
      case "incident":
        return h("p", null, h("strong", null, label(incident.title, 130)), " ", label(incident.summary, 220));
      case "timing":
        return h("div", null, h("p", null, [incident.where, incident.when, incident.alternative]
          .filter(Boolean).map((text) => label(text, 130)).join(" · ")), citation(incident.source_url, "Alert source ↗"));
      case "official":
        return h("p", null, `${available} of ${feeds.length} official pages available.`,
          missing.length > 0 && ` Unavailable: ${missing.join(", ")}.`);
      case "sources":
        return h("p", null, "Open Sources to see links and whether each page was available.");
    }
  });

  const FollowUpResult = define("FollowUpResult", { details: z.array(Detail.ref).max(2) },
    ({ props, renderNode }) => {
      const action = useContext(FollowUpContext);
      return action && props.details.length > 0 && panel("generated-reply", actionLabels[action.kind],
        ...props.details.map((detail, i) => h("div", { className: "generated-reply-detail",
          key: `${action.sequence}-${i}` }, renderNode(detail))));
    });

  const children = [SoundMap, StatusRing, IncidentTimeline, ImpactChart, AdviceSteps, PlanSteps, SourceGrid,
    WeatherStrip, HazardCard, EventCard];
  const Card = define("Card", {
    children: z.array(z.union(children.map((child) => child.ref))).max(10),
    buttons: z.array(ActionButton.ref).max(4),
    pane: reactive(z.enum(["map", "timeline", "sources"])),
    offset: reactive(z.union([z.literal(15), z.literal(30)])),
    reply: FollowUpResult.ref,
  }, ({ props, renderNode }) => {
    const id = useId();
    const pane = useStateField("pane", props.pane);
    const offset = useStateField("offset", props.offset);
    const streaming = useIsStreaming();
    const busy = streaming && props.pane == null;
    const active = pane.value ?? "map";
    const minutes = offsets.includes(offset.value) ? offset.value : offsets[0];
    const visibleTabs = tabs.filter(([key]) => key !== "timeline" || brief.status !== "clear");
    const inPane = (node, key) => key === "sources" ? node.typeName === "SourceGrid"
      : key === "timeline" ? ["IncidentTimeline", "ImpactChart"].includes(node.typeName)
        : ["SoundMap", "PlanSteps", "AdviceSteps", "HazardCard", "WeatherStrip", "EventCard"].includes(node.typeName);
    return h("div", { className: "generated-card tone-" + tone, "data-verdict": brief.status },
      !busy && h("div", { className: "generated-controls" },
        h("div", { className: "generated-tabs", role: "tablist", "aria-label": "Trip details",
          onKeyDown: (event) => {
            const position = visibleTabs.findIndex(([key]) => key === active);
            const count = visibleTabs.length;
            const target = { ArrowLeft: (position + count - 1) % count,
              ArrowRight: (position + 1) % count, Home: 0, End: count - 1 }[event.key];
            if (target === undefined) return;
            event.preventDefault();
            pane.setValue(visibleTabs[target][0]);
            document.getElementById(`${id}-tab-${visibleTabs[target][0]}`)?.focus();
          },
        }, visibleTabs.map(([key, title]) => h("button", { key, type: "button", role: "tab",
          id: `${id}-tab-${key}`, "aria-selected": active === key, tabIndex: active === key ? 0 : -1,
          "aria-controls": `${id}-pane-${key}`, onClick: () => pane.setValue(key) }, title))),
        offsets.length > 0 && props.offset != null && h("label", { className: "generated-offset-input" },
          "Try a later departure", h("select", { value: minutes, disabled: streaming, onChange: (event) => offset.setValue(Number(event.target.value)) },
            offsets.map((n) => h("option", { key: n, value: n }, `${formatClock(departure[1] + n)} (+${n} min)`)))),
        props.buttons?.length > 0 && h("div", { className: "generated-actions", role: "group", "aria-label": "Ask about this trip" },
          renderNode(props.buttons))),
      props.reply && renderNode(props.reply),
      (props.children ?? []).filter((node) => node.typeName === "StatusRing").map((node) =>
        h("div", { key: node.typeName, className: "generated-verdict-slot" }, renderNode(node))),
      visibleTabs.map(([key]) => h("div", { key, className: `generated-pane generated-pane-${key}`,
        role: "tabpanel", id: `${id}-pane-${key}`, "aria-labelledby": `${id}-tab-${key}`, hidden: active !== key },
        (props.children ?? []).filter((node) => inPane(node, key)).map((node) =>
          h("div", { key: node.typeName, className: "generated-panel-slot", "data-panel": node.typeName }, renderNode(node))))));
  });
  return createLibrary({ root: "Card", components: [Card, ...children, ActionButton, FollowUpResult, Detail],
    actions: [BriefAction] });
}

async function* briefEvents(body, signal) {
  const response = await fetch("/api/brief-ui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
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
      if (pending.length > 96000) throw new Error("Brief event is too long");
      for (const event of events) {
        if (event.length > 96000 || !event.startsWith("data: ")) throw new Error("Invalid brief event");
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

const MAX_PROGRAM = 16000;
const visualRefs = "(?:map|status|events|hazards|weather|alternate|timeline|impact|advice|sources)";
const buttonRefs = "(?:plan|later|explain|coverage)";
const refs = (name) => String.raw`\[\s*(?:${name}(?:\s*,\s*${name})*)?\s*\]`;
const numbers = refs("(?:[0-9]|1[01])");
const strings = refs(String.raw`"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"`);
const initialRules = {
  root: new RegExp(String.raw`^Card\(${refs(visualRefs)},\s*${refs(buttonRefs)},\s*\$pane,\s*\$offset,\s*reply\)$`),
  map: new RegExp(String.raw`^SoundMap\(${strings},\s*${strings},\s*${numbers},\s*\$route\)$`),
  status: /^StatusRing\(\$pane\)$/,
  hazards: /^HazardCard\(\)$/,
  weather: /^WeatherStrip\(\)$/,
  events: /^EventCard\(\)$/,
  "$pane": /^"map"$/,
  "$offset": /^30$/,
  "$route": /^"primary"$/,
  alternate: /^PlanSteps\(\)$/,
  timeline: new RegExp(String.raw`^IncidentTimeline\(${numbers}\)$`),
  impact: new RegExp(String.raw`^ImpactChart\(${numbers}\)$`),
  advice: /^AdviceSteps\(\)$/,
  sources: /^SourceGrid\(\)$/,
  plan: /^ActionButton\(@BriefAction\("plan",\s*0\)\)$/,
  later: /^ActionButton\(@BriefAction\("departure",\s*0\)\)$/,
  explain: /^ActionButton\(@BriefAction\("explain",\s*(?:[0-9]|1[01])\)\)$/,
  coverage: /^ActionButton\(@BriefAction\("coverage",\s*0\)\)$/,
  reply: /^FollowUpResult\(\[\]\)$/,
};

function checkedStatements(text, rules, first) {
  const entries = new Map();
  for (const line of text.trim().split("\n")) {
    if (!line.trim()) continue;
    const match = /^(\$?[a-z]+)\s*=\s*(.+)$/.exec(line.trim());
    if (!match || !Object.hasOwn(rules, match[1]) || !rules[match[1]].test(match[2]) ||
        entries.has(match[1]) || (entries.size === 0 && match[1] !== first)) {
      throw new Error("OpenUI statement is outside the registered layout");
    }
    entries.set(match[1], match[2]);
  }
  return entries;
}

export async function renderBriefUI(container, result, citations, signal, callbacks) {
  signal.throwIfAborted();
  const library = briefLibrary(result, citations);
  const parser = createParser(library.toJSONSchema(), library.root);
  const fail = () => queueMicrotask(callbacks.onFailure);
  const root = createRoot(container, { onCaughtError: fail, onUncaughtError: fail });
  signal.addEventListener("abort", () => root.unmount(), { once: true });

  let base = "";
  let committed = "";
  let committedAction = null;
  let inFlight = false;
  let sequence = 0;

  function render(response, isStreaming, action = null) {
    root.render(h(FollowUpContext.Provider, { value: action },
      h(Renderer, {
        response, library, isStreaming, onAction, publishObservability: false,
        onError: (errors) => {
          if (!isStreaming && errors.some((error) => error.severity !== "warning")) fail();
        },
      })));
  }

  function validate(response) {
    const { root: card, meta } = parser.parse(response);
    if (response.length > MAX_PROGRAM || card?.typeName !== "Card" || !card.props.children?.length ||
        meta.incomplete || meta.unresolved.length || meta.orphaned.length || meta.errors.length) {
      throw new Error("Invalid OpenUI brief");
    }
    return card;
  }

  async function stream(body, onProgram) {
    let buffer = "";
    let streamedLength = 0;
    for await (const text of briefEvents(body, signal)) {
      signal.throwIfAborted();
      buffer += text;
      if (buffer.length > MAX_PROGRAM) throw new Error("OpenUI brief is too long");
      const lastLine = buffer.lastIndexOf("\n") + 1;
      if (lastLine > streamedLength) {
        streamedLength = lastLine;
        onProgram(buffer.slice(0, lastLine));
      }
    }
    signal.throwIfAborted();
    return buffer;
  }

  async function onAction({ type, params, formState }) {
    if (type !== "BriefAction" || !committed || inFlight || signal.aborted) return;
    const { kind, index } = params;
    if (!Object.hasOwn(actionLabels, kind)) return;
    const action = { kind, previous: committed };
    if (kind === "plan" && (!result.brief.plan_b || result.brief.status === "clear")) return;
    if (kind === "explain") {
      if (!Number.isInteger(index) || index < 0 || !result.brief.disruptions[index]) return;
      action.index = index;
    }
    if (kind === "departure") {
      const departure = tripDeparture(result.trip);
      const offset = formState?.$offset;
      if (!departure) return;
      action.offset = allowedOffsets.includes(offset) && departure[1] + offset < 1440 ? offset : 15;
      if (departure[1] + action.offset >= 1440) return;
    }

    sequence++;
    const previewAction = { kind, index: action.index, offset: action.offset, sequence };
    const detail = new RegExp(`^Detail\\("(${detailKinds[kind].join("|")})"\\)$`);
    const rules = { reply: /^FollowUpResult\(\[lead,\s*support\]\)$/, lead: detail, support: detail };
    inFlight = true;
    callbacks.onFollowUpStart();
    render(committed, true, committedAction);
    try {
      const patch = await stream({ brief: result.brief, trip: result.trip, action }, (program) => {
        const statements = checkedStatements(program, rules, "reply");
        callbacks.onProgress({ count: statements.size, component: statements.size > 1 ? "Detail" : "FollowUpResult" });
        if (statements.size > 1) render(mergeStatements(base, program), true, previewAction);
      });
      const statements = checkedStatements(patch, rules, "reply");
      if (statements.size !== 3 || statements.get("lead") === statements.get("support")) {
        throw new Error("Invalid OpenUI follow-up");
      }
      const updated = mergeStatements(base, patch);
      validate(updated);
      committed = updated;
      committedAction = previewAction;
      render(committed, false, committedAction);
      callbacks.onComplete(committed);
    } catch (error) {
      if (!signal.aborted) {
        render(committed, false, committedAction);
        callbacks.onFollowUpError(error);
      }
    } finally {
      inFlight = false;
    }
  }

  const body = { brief: result.brief, trip: result.trip };
  const program = await stream(body, (partial) => {
    const statements = checkedStatements(partial, initialRules, "root");
    const parsed = parser.parse(partial);
    const last = Array.from(statements.values()).at(-1);
    callbacks.onProgress({ count: parsed.meta.statementCount, component: /^([A-Z]\w*)\(/.exec(last)?.[1] });
    render(partial, true);
  });
  const statements = checkedStatements(program, initialRules, "root");
  const card = validate(program);
  const required = ["map", "status", "sources", "$pane", "$offset", "$route", "reply", "later", "coverage"];
  if (result.brief.status !== "clear") {
    required.push("timeline", "advice");
    if (result.brief.disruptions.length) required.push("impact");
  }
  if (result.brief.status !== "clear" && result.brief.plan_b) required.push("alternate", "plan");
  if (result.brief.disruptions.length) required.push("explain");
  const panels = card.props.children.map(({ typeName }) => typeName);
  const buttons = card.props.buttons?.map(({ statementId }) => statementId) ?? [];
  if (required.some((name) => !statements.has(name)) ||
      Boolean(result.brief.hazards?.length) !== panels.includes("HazardCard") ||
      Boolean(result.brief.weather?.length) !== panels.includes("WeatherStrip") ||
      Boolean(result.brief.events?.length) !== panels.includes("EventCard") ||
      new Set(panels).size !== panels.length ||
      new Set(buttons).size !== buttons.length ||
      statements.has("explain") && !result.brief.disruptions[Number(statements.get("explain").match(/(\d+)\)\)$/)[1])]) {
    throw new Error("OpenUI brief is missing required content or has duplicate controls");
  }
  base = committed = program;
  render(committed, false);
  callbacks.onComplete(committed);
}
