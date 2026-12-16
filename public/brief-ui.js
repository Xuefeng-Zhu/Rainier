// OpenUI Lang 1.3.0 supports progressive rendering, custom component libraries, typed
// action callbacks, reactive $variables, conditional expressions and bound form inputs.
// Tabs and dusk-glass theming come from our components and CSS. The host sends follow-ups
// to Claude and uses mergeStatements to apply edits to the mounted renderer.
// https://www.openui.com/docs/openui-lang/interactivity
// https://github.com/thesysdev/openui/blob/fa0fc41/packages/react-lang/src/exports.ts
import { createContext, createElement as h, Fragment, useContext, useEffect, useId, useState } from "https://esm.sh/react@19.2.9?target=es2022";
import { createRoot } from "https://esm.sh/react-dom@19.2.9/client?target=es2022&deps=react@19.2.9";
import { createLibrary, createParser, defineAction, defineComponent, mergeStatements, reactive, Renderer, useIsStreaming, useStateField, useTriggerAction } from "https://esm.sh/@openuidev/react-lang@1.3.0?target=es2022&deps=react@19.2.9,react-dom@19.2.9,zod@4.1.12,@openuidev/lang-core@1.3.0";
import { z } from "https://esm.sh/zod@4.1.12/v4?target=es2022";

import { SoundMapView } from "./sound-map.js";
import { hazardCard, weatherStrip } from "./weather.js";
import { eventCard } from "./events.js";
import { firstOffset, lastOffset, offsetStep } from "./what-if.js";
import "./number-ticker.js";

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
const BriefContext = createContext(null);
const allowedOffsets = [15, 30];
const sliderOffsets = Array.from({ length: (lastOffset - firstOffset) / offsetStep + 1 },
  (_, index) => firstOffset + index * offsetStep);
const tabs = [["map", "Map"], ["timeline", "Timeline"], ["sources", "Sources"]];
const BriefAction = defineAction({
  name: "BriefAction",
  params: z.object({ kind: z.enum(Object.keys(actionLabels)), index: z.number().int().min(0).max(11) }),
});

function CoverageRing({ feeds, available, streaming, onClick }) {
  return h("button", { type: "button", className: "generated-gauge", onClick, "aria-disabled": streaming,
    "aria-label": `View sources. ${available} of ${feeds.length} official pages available` },
    h("svg", { viewBox: "0 0 160 160", "aria-hidden": true },
      feeds.map(({ id, ok }, i) => h("circle", { key: id, cx: 80, cy: 80, r: 65, pathLength: 100,
        className: ok ? "coverage-available" : "coverage-missing", strokeDasharray: "20 80",
        transform: `rotate(${-81 + 90 * i} 80 80)` }))),
    h("span", { className: "generated-gauge-readout", "aria-hidden": true },
      h("strong", { className: "generated-coverage-number" }, h("number-ticker", { value: available }), "/", feeds.length),
      h("span", { className: "mono" }, "Official pages")));
}

function briefBindings({ brief, sources = [], trip = "", snapshot = {}, demo_sample: sample, monid_trace = [] }, citations) {
  const [verdict, tone] = verdicts[brief.status];
  const plan = brief.status === "clear" ? null : brief.plan_b;
  const departure = tripDeparture(trip);
  const offsets = allowedOffsets.filter((minutes) => departure && departure[1] + minutes < 1440);
  const checkedDeparture = Date.parse(brief.departure);
  const feeds = officialFeeds.map(([id, name]) => ({
    id, name, ok: sources.some((source) => source.id === id && source.ok),
  }));
  const available = feeds.filter(({ ok }) => ok).length;
  const missing = feeds.filter(({ ok }) => !ok).map(({ name }) => name);
  const monidByUrl = new Map(sources.filter((source) => source.monid_provider)
    .flatMap((source) => source.urls.map((url) => [url, source.monid_provider])));
  const citation = (url, text, label, provider = monidByUrl.get(url)) => {
    const href = citations.get(url);
    const link = href && h("a", { href, target: "_blank", rel: "noopener noreferrer", "aria-label": label }, text);
    return link && (provider ? h(Fragment, null, link, monidAttribution(provider)) : link);
  };
  const incidents = (indexes) => [...new Set(indexes)].flatMap((i) =>
    brief.disruptions[i] ? [{ ...brief.disruptions[i], index: i }] : []);
  return { brief, sources, trip, snapshot, sample, verdict, tone, plan, departure, offsets, checkedDeparture,
    feeds, available, missing, citation, incidents, monid_trace };
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 12,
});

function monidAttribution(provider) {
  return h("span", { className: "monid-attribution" }, "via Monid · ", provider);
}

function monidPrice(price) {
  const amount = price?.amount?.value ?? price?.amount;
  const currency = price?.amount?.currency ?? price?.currency ?? "USD";
  const unit = { PER_CALL: "call", PER_RESULT: "result", PER_UNIT: "unit", TIERED: "tiered" }[price?.type];
  if (!unit || currency !== "USD" || amount == null || !Number.isFinite(Number(amount))) return null;
  return usd.format(Number(amount)) + " / " + unit;
}

const monidStatuses = {
  completed: ["Completed", "ok"], cached: ["Cached", "info"], simulated: ["Simulated", "info"], skipped: ["Skipped", "warn"],
  timeout: ["Timed out", "warn"], insufficient_balance: ["Insufficient balance", "warn"],
  unauthorized: ["Authorization failed", "cancel"], unavailable: ["Unavailable", "cancel"],
  invalid_response: ["Invalid response", "cancel"], failed: ["Failed", "cancel"],
};

function briefLibrary() {
  const define = (name, schema, component) => defineComponent({
    name, props: z.object(schema), description: name, component,
  });
  const incidentIndexes = z.array(z.number().int().min(0).max(11)).max(6);

  const SoundMap = define("SoundMap", {
    stops: z.array(z.string().trim().min(1).max(100)).max(5),
    modes: z.array(z.enum(travelModes)).max(4),
    indexes: incidentIndexes,
    route: reactive(z.enum(["primary", "plan"])),
  }, ({ props }) => {
    const { trip, incidents, brief, plan, citation } = useContext(BriefContext);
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
    const { verdict, tone, feeds, available, missing, brief } = useContext(BriefContext);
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
    const { incidents, departure, sample, citation } = useContext(BriefContext);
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
              offset === 0 ? "Departure time" : [
                offset > 0 ? "+" : "−", h("number-ticker", { key: "minutes", value: Math.abs(offset) }), " min",
              ])),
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
    const { incidents } = useContext(BriefContext);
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
          h("span", { className: "generated-bar-count" }, h("number-ticker", { value: total })),
          total > 0 && h("span", { className: "sr-only" },
            levels.filter(({ count }) => count).map(({ count, severity }) => `${count} ${severity}`).join(", "))))));
  });

  const AdviceSteps = define("AdviceSteps", {}, () => {
    const { brief } = useContext(BriefContext);
    return panel("generated-advice", "Next steps", stepList(brief.advice));
  });

  const WeatherStrip = define("WeatherStrip", {}, () => {
    const { brief, citation } = useContext(BriefContext);
    return weatherStrip(h, brief.weather, citation, "h4");
  });
  const HazardCard = define("HazardCard", {}, () => {
    const { brief, citation } = useContext(BriefContext);
    return hazardCard(h, brief.hazards, citation, "h4");
  });
  const EventCard = define("EventCard", {}, () => {
    const { brief, citation } = useContext(BriefContext);
    return eventCard(h, brief.events, citation, "h4");
  });

  const PlanSteps = define("PlanSteps", {}, () => {
    const { plan, citation } = useContext(BriefContext);
    return plan && panel("generated-plan", "Plan B",
    h("strong", { className: "generated-plan-route" }, label(plan.route, 150)),
    h("p", null, label(plan.why, 220)),
    plan.leave_by && chip("Leave by " + label(plan.leave_by, 70), "warn"),
    stepList(plan.steps),
    h("div", { className: "generated-links" }, [...new Set(plan.citations)].map((url, index) =>
      h("span", { key: url }, citation(url, `Plan B source ${index + 1} ↗`)))));
  });

  const MonidTrace = define("MonidTrace", {}, () => {
    const { monid_trace: trace } = useContext(BriefContext);
    if (!trace.length) return null;
    const spent = trace.reduce((total, row) => total + (row.spent_usd ?? 0), 0);
    const possible = trace.reduce((total, row) => total + (row.possibly_billed_usd ?? 0), 0);
    const simulated = trace.every((row) => row.status === "simulated");
    const steps = { discover: "Discover", inspect: "Inspect", run: "Run" };
    return h("section", { className: "generated-panel monid-trace", "aria-label": "Monid live data" },
      h("div", { className: "monid-trace-heading" },
        h("h4", null, "Monid live data"),
        h("span", { className: "monid-total" }, usd.format(spent), simulated ? " spent in preview" : " spent",
          possible > 0 && ` · up to ${usd.format(possible)} possibly billed`)),
      h("ol", { className: "monid-steps", role: "list", "aria-live": "polite" }, trace.map((row, i) => {
        const [status, tone] = monidStatuses[row.status] ?? ["Unavailable", "warn"];
        const price = monidPrice(row.price);
        return h("li", { key: i, style: { "--monid-step": i } },
          h("div", { className: "monid-step-heading" },
            h("strong", null, steps[row.step]), chip(status, tone),
            price && h("span", { className: "monid-price" }, price),
            h("span", { className: "monid-latency" }, `${row.ms} ms`)),
          row.query && h("p", null, row.query),
          row.provider && h("p", null, h("strong", null, row.provider, " ", row.endpoint)),
          row.chosen && row.reason && h("p", { className: "monid-reason" }, row.reason),
          row.step === "run" && h("p", null, usd.format(row.spent_usd ?? 0), " spent",
            row.polls > 0 && ` · ${row.polls} status checks`,
            row.possibly_billed_usd > 0 && ` · up to ${usd.format(row.possibly_billed_usd)} possibly billed`),
          row.skipped_reason && h("p", null, row.skipped_reason),
          row.summary && h("p", { className: row.step === "run" ? "monid-result" : undefined }, row.summary),
          row.candidates?.length > 0 && h("ul", { className: "monid-candidates", role: "list" },
            row.candidates.map((candidate, index) => {
              const selected = trace.some((choice) => choice.chosen && choice.provider === candidate.provider &&
                choice.endpoint === candidate.endpoint);
              return h("li", { key: index, "data-chosen": selected || undefined },
                candidate.providerName || candidate.provider, " ", candidate.endpoint,
                selected && chip("Selected", "info"));
            })));
      })));
  });

  const SourceGrid = define("SourceGrid", {}, () => {
    const { brief, sources, snapshot, plan, citation } = useContext(BriefContext);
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
      feeds.length > 0 && h("p", { className: "generated-caption" },
        h("number-ticker", { value: live }), " of ", feeds.length, " checks available"),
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
            citation(source.url, name, undefined, source.monid_provider ?? false) ??
              h(Fragment, null, h("span", { title: name }, title),
                source.monid_provider && monidAttribution(source.monid_provider)),
            !source.ok && Object.hasOwn(snapshot, source.id) && h("span", null, "Unavailable now"));
        }),
        Array.from(extra, ([url, name]) => {
          const link = citation(url, name);
          return link && h("li", { key: url },
            h("span", { className: "generated-source-state mono" }, "Citation"), link);
        })),
      !feeds.length && !extra.size && h("p", { className: "generated-caption" }, "No sources in this brief."));
  });

  const ActionButton = define("ActionButton", { action: BriefAction.ref }, ({ props, statementId }) => {
    const { offsets, plan, brief, pulse } = useContext(BriefContext);
    const offset = useStateField("$offset", 30);
    const streaming = useIsStreaming();
    const trigger = useTriggerAction();
    const { kind, index } = props.action?.steps?.[0]?.params ?? {};
    if (!Object.hasOwn(actionLabels, kind) ||
        (kind === "departure" && (!offsets.length || (offset.value !== 0 && !allowedOffsets.includes(offset.value)))) ||
        (kind === "plan" && !plan) || (kind === "explain" && !brief.disruptions[index])) return null;
    return h("button", { type: "button", "aria-disabled": streaming, "data-patch-pulse": pulse(statementId),
      onClick: () => { if (!streaming) trigger(actionLabels[kind], undefined, props.action); } },
      actionLabels[kind]);
  });

  const Detail = define("Detail", { kind: z.enum(Object.values(detailKinds).flat()) }, ({ props }) => {
    const { brief, plan, departure, citation, feeds, available, missing } = useContext(BriefContext);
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
    WeatherStrip, HazardCard, EventCard, MonidTrace];
  const Card = define("Card", {
    children: z.array(z.union(children.map((child) => child.ref))).max(11),
    buttons: z.array(ActionButton.ref).max(4),
    pane: reactive(z.enum(["map", "timeline", "sources"])),
    offset: reactive(z.number().int().min(firstOffset).max(lastOffset).multipleOf(offsetStep)),
    reply: FollowUpResult.ref,
  }, ({ props, renderNode }) => {
    const { tone, brief, offsets, checkedDeparture, departure, pulse } = useContext(BriefContext);
    const id = useId();
    const pane = useStateField("pane", props.pane);
    const offset = useStateField("offset", props.offset);
    const streaming = useIsStreaming();
    const busy = streaming && props.pane == null;
    const choices = Number.isFinite(checkedDeparture) ? sliderOffsets : offsets;
    const minutes = choices.includes(offset.value) ? offset.value : choices[0];
    const inPane = (node, key) => key === "sources" ? node.typeName === "SourceGrid"
      : key === "timeline" ? ["IncidentTimeline", "ImpactChart"].includes(node.typeName)
        : ["SoundMap", "PlanSteps", "AdviceSteps", "HazardCard", "WeatherStrip", "EventCard", "MonidTrace"].includes(node.typeName);
    const visibleTabs = tabs.filter(([key]) => key !== "timeline" || props.children?.some((node) => inPane(node, key)));
    const active = visibleTabs.some(([key]) => key === pane.value) ? pane.value : "map";
    return h("div", { className: "generated-card tone-" + tone, "data-verdict": brief.status },
      !busy && h("div", { className: "generated-controls" },
        h("div", { className: "generated-tabs", role: "tablist", "aria-label": "Trip details",
          "data-patch-pulse": pulse("$pane"),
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
        choices.length > 0 && props.offset != null && h("label", { className: "generated-offset-input",
          "data-patch-pulse": pulse("$offset") },
          "Try another departure", h("select", { value: minutes, disabled: streaming, onChange: (event) => offset.setValue(Number(event.target.value)) },
            choices.map((n) => h("option", { key: n, value: n }, `${Number.isFinite(checkedDeparture)
              ? pacificClock.format(checkedDeparture + n * 60000) : formatClock(departure[1] + n)} (${n > 0 ? "+" : ""}${n} min)`)))),
        props.buttons?.length > 0 && h("div", { className: "generated-actions", role: "group", "aria-label": "Ask about this trip" },
          props.buttons.map((node) => h(Fragment, { key: node.statementId }, renderNode(node))))),
      props.reply && renderNode(props.reply),
      (props.children ?? []).filter((node) => node.typeName === "StatusRing").map((node) =>
        h("div", { key: node.statementId, className: "generated-verdict-slot",
          "data-patch-pulse": pulse(node.statementId) }, renderNode(node))),
      visibleTabs.map(([key]) => h("div", { key, className: `generated-pane generated-pane-${key}`,
        role: "tabpanel", id: `${id}-pane-${key}`, "aria-labelledby": `${id}-tab-${key}`, hidden: active !== key },
        (props.children ?? []).filter((node) => inPane(node, key)).map((node) =>
          h("div", { key: node.statementId, className: "generated-panel-slot", "data-panel": node.typeName,
            "data-patch-pulse": pulse(node.statementId, node.typeName === "SoundMap" ? "$route" : null) },
          renderNode(node))))));
  });
  return createLibrary({ root: "Card", components: [Card, ...children, ActionButton, FollowUpResult, Detail],
    actions: [BriefAction] });
}

async function* briefEvents(path, body, signal) {
  const response = await fetch(path, {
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
const visualRefs = "(?:map|status|events|hazards|weather|alternate|timeline|impact|advice|monid|sources)";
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
  monid: /^MonidTrace\(\)$/,
  plan: /^ActionButton\(@BriefAction\("plan",\s*0\)\)$/,
  later: /^ActionButton\(@BriefAction\("departure",\s*0\)\)$/,
  explain: /^ActionButton\(@BriefAction\("explain",\s*(?:[0-9]|1[01])\)\)$/,
  coverage: /^ActionButton\(@BriefAction\("coverage",\s*0\)\)$/,
  reply: /^FollowUpResult\(\[\]\)$/,
};
const patchRules = {
  ...initialRules,
  "$pane": /^"(map|timeline|sources)"$/,
  "$offset": new RegExp(`^(?:${sliderOffsets.join("|")})$`),
  "$route": /^"(primary|plan)"$/,
};
const editRules = Object.fromEntries(Object.entries(patchRules).filter(([name]) => name !== "reply"));
const committedRules = {
  ...patchRules,
  reply: /^FollowUpResult\(\[(?:lead,\s*support)?\]\)$/,
  lead: /^Detail\("[a-z]+"\)$/,
  support: /^Detail\("[a-z]+"\)$/,
};
const stateNames = ["$pane", "$offset", "$route"];

function checkedStatements(text, rules, first) {
  const entries = new Map();
  for (const line of text.trim().split("\n")) {
    if (!line.trim()) continue;
    const match = /^(\$?[a-z]+)\s*=\s*(.+)$/.exec(line.trim());
    if (!match || !Object.hasOwn(rules, match[1]) || !rules[match[1]].test(match[2]) ||
        entries.has(match[1]) || (first && entries.size === 0 && match[1] !== first)) {
      throw new Error("OpenUI statement is outside the registered layout");
    }
    entries.set(match[1], match[2]);
  }
  return entries;
}

function mapArguments(statement) {
  return JSON.parse(`[${statement.slice("SoundMap(".length, statement.lastIndexOf(","))}]`);
}

function checkPatch(text, result, previous, editing) {
  const statements = checkedStatements(text, editing ? editRules : patchRules);
  if (statements.has("map")) {
    const [stops, modes, indexes] = mapArguments(statements.get("map"));
    const priorRoute = previous && mapArguments(previous).slice(0, 2);
    if (stops.length > 5 || stops.some((stop) => !stop.trim() || stop.length > 100 ||
        !result.trip.toLowerCase().includes(stop.toLowerCase())) ||
        (stops.length ? stops.length < 2 || stops.length !== modes.length + 1 : modes.length > 0) ||
        modes.some((mode) => !travelModes.includes(mode)) ||
        (priorRoute && JSON.stringify([stops, modes]) !== JSON.stringify(priorRoute)) ||
        indexes.some((index) => !result.brief.disruptions[index])) {
      throw new Error("OpenUI map is outside the checked trip");
    }
  }
  return statements;
}

function checkLayout(card, statements, result, editing = false) {
  const { brief } = result;
  const children = card.props.children.map(({ statementId }) => statementId);
  const buttons = card.props.buttons?.map(({ statementId }) => statementId) ?? [];
  const visible = [...children, ...buttons];
  const conditions = { events: brief.events, hazards: brief.hazards, weather: brief.weather };
  const plan = brief.status !== "clear" && brief.plan_b;
  const required = ["map", "status", "sources"];
  if (result.monid_trace?.length) required.push("monid");
  if (!editing) {
    required.push("later", "coverage");
    for (const [name, items] of Object.entries(conditions)) if (items?.length) required.push(name);
    if (brief.status !== "clear") {
      required.push("timeline", "advice");
      if (brief.disruptions.length) required.push("impact");
    }
    if (brief.disruptions.length) required.push("explain");
    if (plan) required.push("alternate", "plan");
  }
  const unavailablePanel = Object.entries(conditions).some(([name, items]) => !items?.length && children.includes(name));
  const invalidIndexes = card.props.children.some(({ props }) => props.indexes &&
    (new Set(props.indexes).size !== props.indexes.length || props.indexes.some((i) => !brief.disruptions[i])));
  const explain = statements.get("explain")?.match(/(\d+)\)\)$/);
  if (!["reply", ...stateNames].every((name) => statements.has(name)) ||
      required.some((name) => !visible.includes(name)) ||
      new Set(visible).size !== visible.length || unavailablePanel || invalidIndexes ||
      (!result.monid_trace?.length && children.includes("monid")) ||
      (explain && !brief.disruptions[Number(explain[1])]) ||
      (!plan && (visible.includes("alternate") || visible.includes("plan")))) {
    throw new Error("OpenUI brief is missing required content or references unavailable evidence");
  }
}

function changedEvidence(previous, next) {
  const data = ({ brief, sources, snapshot, trip, monid_trace }) => ({
    monid: monid_trace,
    map: [trip, brief.disruptions, brief.hazards, brief.events, brief.plan_b],
    status: [brief.status, brief.headline, sources, brief.status === "clear" && brief.advice],
    timeline: [trip, brief.disruptions],
    impact: brief.disruptions,
    advice: brief.advice,
    alternate: brief.plan_b,
    weather: brief.weather,
    hazards: brief.hazards,
    events: brief.events,
    sources: [sources, snapshot, brief.disruptions, brief.weather, brief.hazards, brief.events, brief.plan_b],
  });
  const before = data(previous);
  return Object.entries(data(next)).filter(([name, value]) =>
    JSON.stringify(before[name]) !== JSON.stringify(value)).map(([name]) => name);
}

export async function renderBriefUI(container, result, citations, signal, callbacks) {
  signal.throwIfAborted();
  const library = briefLibrary();
  const parser = createParser(library.toJSONSchema(), library.root);
  const fail = () => queueMicrotask(callbacks.onFailure);
  const root = createRoot(container, { onCaughtError: fail, onUncaughtError: fail });
  signal.addEventListener("abort", () => root.unmount(), { once: true });

  let base = "";
  let committed = "";
  let committedAction = null;
  let pending = null;
  let sequence = 0;
  let state = {};
  let initialState;
  let highlights = new Set();
  let pulseTimer;
  signal.addEventListener("abort", () => clearTimeout(pulseTimer), { once: true });
  const pulse = (...names) => names.some((name) => highlights.has(name)) ? "" : undefined;

  function render(response, isStreaming, action = null) {
    root.render(h(BriefContext.Provider, { value: { ...briefBindings(result, citations), pulse } },
      h(FollowUpContext.Provider, { value: action },
      h(Renderer, {
        response, library, isStreaming, onAction, initialState, publishObservability: false,
        onStateUpdate: (next) => { state = next; },
        onError: (errors) => {
          if (!isStreaming && errors.some((error) => error.severity !== "warning")) fail();
        },
      }))));
  }

  function validate(response) {
    const { root: card, meta } = parser.parse(response);
    if (response.length > MAX_PROGRAM || card?.typeName !== "Card" || !card.props.children?.length ||
        meta.incomplete || meta.unresolved.length || meta.orphaned.length || meta.errors.length) {
      throw new Error("Invalid OpenUI brief");
    }
    return card;
  }

  async function stream(body, onProgram, path = "/api/brief-ui", operationSignal = signal) {
    let buffer = "";
    let streamedLength = 0;
    for await (const text of briefEvents(path, body, operationSignal)) {
      operationSignal.throwIfAborted();
      buffer += text;
      if (buffer.length > MAX_PROGRAM) throw new Error("OpenUI brief is too long");
      const lastLine = buffer.lastIndexOf("\n") + 1;
      if (lastLine > streamedLength) {
        streamedLength = lastLine;
        onProgram(buffer.slice(0, lastLine));
      }
    }
    operationSignal.throwIfAborted();
    return buffer;
  }

  async function onAction({ type, params, formState }) {
    if (type !== "BriefAction" || !committed || pending || signal.aborted) return;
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
    const operation = new AbortController();
    pending = operation;
    callbacks.onFollowUpStart();
    render(committed, true, committedAction);
    try {
      const patch = await stream({ brief: result.brief, trip: result.trip, action }, (program) => {
        const statements = checkedStatements(program, rules, "reply");
        callbacks.onProgress({ count: statements.size, component: statements.size > 1 ? "Detail" : "FollowUpResult" });
        if (statements.size > 1) render(mergeStatements(base, program), true, previewAction);
      }, "/api/brief-ui", AbortSignal.any([signal, operation.signal]));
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
      if (!signal.aborted && !operation.signal.aborted) {
        render(committed, false, committedAction);
        callbacks.onFollowUpError(error);
      }
    } finally {
      if (pending === operation) pending = null;
    }
  }

  async function generate(next, operationSignal, progressive) {
    const program = await stream({ brief: next.brief, trip: next.trip, monid_trace: next.monid_trace }, (partial) => {
      const statements = checkedStatements(partial, initialRules, "root");
      const parsed = parser.parse(partial);
      const last = Array.from(statements.values()).at(-1);
      callbacks.onProgress({ count: parsed.meta.statementCount, component: /^([A-Z]\w*)\(/.exec(last)?.[1] });
      if (progressive) render(partial, true);
    }, "/api/brief-ui", operationSignal);
    const statements = checkedStatements(program, initialRules, "root");
    checkLayout(validate(program), statements, next);
    return Number.isFinite(Date.parse(next.brief.departure))
      ? mergeStatements(program, "$offset = 0")
      : program;
  }

  function pause() {
    pending?.abort();
    pending = null;
    render(committed, true, committedAction);
  }

  function liveProgram() {
    const prior = parser.parse(committed).stateDeclarations;
    return mergeStatements(committed, stateNames.map((name) =>
      `${name} = ${JSON.stringify(state[name] ?? prior[name])}`).join("\n"));
  }

  function readEdit(text) {
    if (!text.trimStart().startsWith("RECHECK:")) return null;
    const match = /^RECHECK: ("(?:[^"\\]|\\.)*")$/.exec(text.trim());
    const trip = match ? JSON.parse(match[1]).trim() : "";
    if (!trip || trip.length > 500 || /[\x00-\x1f]/.test(trip)) throw new Error("Invalid edited trip");
    return trip;
  }

  async function applyPatch(next, nextCitations, request) {
    const editing = request !== undefined;
    if (pending || signal.aborted) return;
    const operation = new AbortController();
    pending = operation;
    const operationSignal = AbortSignal.any([signal, operation.signal]);
    callbacks.onPatchStart(editing);
    clearTimeout(pulseTimer);
    highlights = new Set();
    render(committed, true, committedAction);

    try {
      const program = liveProgram();
      const previous = checkedStatements(program, committedRules);
      const previousMap = result.trip === next.trip ? previous.get("map") : null;
      const body = { program, brief: next.brief, trip: next.trip, departure: next.brief.departure ?? null,
        monid_trace: next.monid_trace };
      const path = editing ? "/api/brief-ui/edit" : "/api/brief-ui/patch";
      let updated, statements, editedTrip;

      try {
        const patch = await stream(editing ? { ...body, request } : { ...body, previous_trip: result.trip }, (text) => {
          if (editing && readEdit(text)) return callbacks.onPatchText(text);
          checkPatch(text, next, previousMap, editing);
          callbacks.onPatchText(text);
        }, path, operationSignal);
        editedTrip = editing && readEdit(patch);
        if (editedTrip) {
          callbacks.onPatchText(patch);
        } else {
          statements = checkPatch(patch, next, previousMap, editing);
          updated = mergeStatements(program, patch);
          const card = validate(updated);
          const merged = checkedStatements(updated, committedRules);
          if ([...statements].some(([name, value]) => !merged.has(name) || previous.get(name) === value)) {
            throw new Error("OpenUI patch contains an unused or unchanged statement");
          }
          if (!editing && merged.get("reply") !== "FollowUpResult([])") {
            throw new Error("OpenUI recheck retained an old follow-up");
          }
          const { stateDeclarations: nextState } = parser.parse(updated);
          const pane = merged.has("timeline") || merged.has("impact");
          const plan = next.brief.status !== "clear" && next.brief.plan_b;
          const offset = nextState.$offset;
          const bindings = briefBindings(next, nextCitations);
          const usableOffset = offset === 0 || Number.isFinite(bindings.checkedDeparture) || bindings.offsets.includes(offset);
          if ((nextState.$pane === "timeline" && !pane) || (nextState.$route === "plan" && !plan) ||
              (!usableOffset && (statements.has("$offset") || !editing)) ||
              (!editing && next.trip !== result.trip && offset !== 0)) {
            throw new Error("OpenUI patch selected an unavailable view");
          }
          checkLayout(card, merged, next, editing);
          callbacks.onPatchText(patch);
        }
      } catch (error) {
        if (editing || operationSignal.aborted) throw error;
        callbacks.onPatchFallback();
        updated = await generate(next, operationSignal, false);
        statements = null;
      }

      if (editedTrip) {
        if (editedTrip === result.trip) throw new Error("The trip input is unchanged");
        callbacks.onRecheck(editedTrip);
        return;
      }

      const parsed = parser.parse(updated);
      highlights = new Set(statements?.keys());
      if (!editing) for (const name of changedEvidence(result, next)) highlights.add(name);
      if (statements?.has("root")) {
        const prior = parser.parse(program).root.props;
        for (const field of ["children", "buttons"]) {
          const before = (prior[field] ?? []).map(({ statementId }) => statementId);
          const after = (parsed.root.props[field] ?? []).map(({ statementId }) => statementId);
          const kept = before.filter((name) => after.includes(name));
          const order = after.filter((name) => before.includes(name));
          after.forEach((name) => {
            if (!before.includes(name) || kept.indexOf(name) !== order.indexOf(name)) highlights.add(name);
          });
        }
      }
      initialState = state = parsed.stateDeclarations;
      result = next;
      citations = nextCitations;
      committed = updated;
      if (!editing) committedAction = null;
      base = mergeStatements(updated, "reply = FollowUpResult([])");
      render(committed, false, committedAction);
      if (highlights.size) {
        pulseTimer = setTimeout(() => {
          highlights = new Set();
          if (!pending) render(committed, false, committedAction);
        }, 720);
      }
      callbacks.onComplete(committed);
      callbacks.onPatchComplete(statements?.size, editing && statements?.has("$offset") ? initialState.$offset : undefined, editing);
    } catch (error) {
      if (!operationSignal.aborted) {
        render(committed, false, committedAction);
        if (editing) callbacks.onPatchError(error);
        else throw error;
      }
    } finally {
      if (pending === operation) pending = null;
    }
  }

  if (Number.isFinite(Date.parse(result.brief.departure))) initialState = state = { $offset: 0 };
  base = committed = await generate(result, signal, true);
  render(committed, false);
  callbacks.onComplete(committed);
  return {
    pause,
    recheck: (next, nextCitations) => applyPatch(next, nextCitations),
    edit: (request) => applyPatch(result, citations, request),
  };
}
