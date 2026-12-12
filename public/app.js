import { renderConditions } from "./weather.js";
import { createWeatherScene } from "./weather-scene.js";
import { mountLanding } from "./landing.js";
import { addTavilyBadge, createSignalTrace, readTripResponse } from "./signal-trace.js";
import { createDepartureScenarios, departureLabel, firstOffset, lastOffset, statusLabels } from "./what-if.js";
import { setupSoundEffects } from "./sound-effects.js";
import { shareBriefCard } from "./share-card.js";
import { numberTicker } from "./number-ticker.js";

const $ = (id) => document.getElementById(id);
const form = $("trip-form");
const tripInput = $("trip");
const submitButton = $("submit");
const presets = Array.from(form.querySelectorAll("[data-trip]"));
const demoTripButton = $("demo-trip");
const controls = [tripInput, submitButton, demoTripButton, ...presets];
const snapshotKey = "seattle-ferry-bridge-radar.snapshot";
const generativeView = $("generative-view");
const generativeStatus = $("generative-status");
const generativeContent = $("generative-content");
const generativeRetry = $("generative-retry");
const verdict = $("verdict");
const hero = verdict.closest(".hero");
const loading = $("loading");
const ferry = $("sailing-ferry");
const departureBoard = $("departure-board");
const generativeProgram = $("generative-program");
const generativeAnnouncement = $("generative-announcement");
const showTripWeather = createWeatherScene($("weather-scene"));
const pushIn = mountLanding(document.querySelector(".screen"));
const signals = createSignalTrace(element, safeUrl);
const departureOffset = $("departure-offset");
const sounds = setupSoundEffects($("sound-toggle"));
const tripBrief = $("trip-brief");
const borderBeam = tripBrief.querySelector(".border-beam");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

const verdicts = {
  clear: ["Clear", "ok"],
  watch: ["Watch", "warn"],
  disrupted: ["Disrupted", "cancel"],
};
const alertStyles = {
  NEW: ["warn", "works"],
  CANCELLED: ["cancel", "cancel"],
  RESOLVED: ["ok", "check"],
  "HEADS UP": ["warn", "works"],
  CLEAR: ["ok", "check"],
};
const modeIcons = { ferry: "ferry", bus: "bus", weather: "weather" };
const traceTools = {
  check_official_sources: ["Checked official sources", "shield"],
  check_weather: ["Checked NWS forecasts and alerts", "weather"],
  search_hazards: ["Searched official commute hazards", "search"],
  search_events: ["Checked Seattle event schedules", "search"],
  search_local_news: ["Searched local news", "search"],
  extract_page: ["Read a source page", "page"],
  find_alternatives: ["Looked for alternate routes", "search"],
  submit_brief: ["Prepared trip brief", "check"],
};
const resolved = /\b(?:back (?:on schedule|in service|to normal)|resumed|reopened|(?:alert|delay|closure|issue) (?:has been )?(?:cleared|resolved))\b/i;
const cancelled = /\b(?:cancel(?:l)?(?:ed|ation)|will not (?:sail|run|operate))\b/i;
const delayed = /\b(?:delays?|delayed|running (?:late|behind)|behind schedule)\b/i;
const severity = { major: 2, minor: 1, info: 0 };
const departureStatuses = {
  "ON TIME": "ok",
  "WATCH": "warn",
  "DELAYED": "warn",
  "DISRUPTED": "cancel",
  "CANCELED": "cancel",
  "PLAN B": "alt",
};

let snapshot = {};
let lastRequestedTrip = "";
let lastRequestedSample = false;
let previousDisruptions = new Set();
let previousTrip = "";
let checking = false;
let receivedBrief = false;
let latestResult = null;
let generativeRequest = null;
let deepDiveRequest = null;
let deepDiveResume = null;
let generativeReady = false;
let departureScenarios;
let currentScenario;
let checkedEntries;
let borderFlash;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  svg.classList.add("icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#icon-" + name);
  svg.append(use);
  return svg;
}

function safeUrl(url) {
  try {
    const destination = new URL(url);
    if (["https:", "http:"].includes(destination.protocol)) return destination.href;
  } catch {
    // A source without a usable URL is displayed as text.
  }
  return "";
}

function sourceLink(url, label) {
  const href = safeUrl(url);
  if (!href) return element("span", "", label);
  const link = element("a", "", label);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function rateLimitMessage(response) {
  const seconds = Number(response.headers.get("Retry-After"));
  if (!Number.isFinite(seconds) || seconds <= 0) return "Wait a moment, then try again.";
  const minutes = Math.ceil(seconds / 60);
  const wait = minutes === 1 ? "a minute" : `${minutes} minutes`;
  return `Try again in about ${wait}.`;
}

function resetGenerativeView() {
  generativeRequest?.abort();
  generativeRequest = null;
  generativeReady = false;
  generativeStatus.hidden = true;
  generativeAnnouncement.textContent = "";
  generativeProgram.hidden = true;
  generativeProgram.open = false;
  generativeProgram.querySelector("pre").textContent = "";
  generativeRetry.hidden = true;
  generativeView.removeAttribute("data-state");
  generativeView.removeAttribute("data-composing");
}

async function generateBrief() {
  if (!generativeView.open || !latestResult || generativeRequest) return;
  const result = latestResult;
  const request = new AbortController();
  generativeRequest = request;
  generativeRetry.hidden = true;
  const author = result.demo_mode ? "Demo layout" : "Claude";
  const start = (message) => {
    generativeView.dataset.state = "loading";
    generativeStatus.textContent = message;
    generativeStatus.hidden = false;
    generativeAnnouncement.textContent = message;
  };
  const unavailable = (error, message) => {
    generativeView.dataset.state = "error";
    const response = error?.cause;
    generativeStatus.textContent = response?.status === 429
      ? "Too many requests from this connection. " + rateLimitMessage(response)
      : message;
    generativeAnnouncement.textContent = generativeStatus.textContent;
    generativeStatus.hidden = false;
  };
  generativeView.setAttribute("data-composing", "");
  start(`${author} · Building your brief…`);

  const fallback = (error) => {
    if (generativeRequest !== request) return;
    resetGenerativeView();
    unavailable(error, "The generated brief is temporarily unavailable. Your trip advice is above.");
    generativeRetry.hidden = false;
  };

  try {
    const { renderBriefUI } = await import("/brief-ui.js");
    const urls = [
      ...result.sources.map(({ url }) => url).filter(Boolean),
      ...result.brief.disruptions.map(({ source_url }) => source_url),
      ...(result.brief.weather ?? []).map(({ source_url }) => source_url),
      ...(result.brief.hazards ?? []).map(({ source_url }) => source_url),
      ...(result.brief.events ?? []).map(({ source_url }) => source_url),
      ...(result.brief.plan_b?.citations ?? []),
    ];
    const citations = new Map(urls.map((url) => [url, safeUrl(url)]));
    await renderBriefUI(generativeContent, result, citations, request.signal, {
      onFailure: fallback,
      onFollowUpStart: () => start(`${author} · Updating your brief…`),
      onFollowUpError: (error) => unavailable(error, "Couldn’t update this brief. Try the action again."),
      onProgress: ({ count, component }) => {
        generativeStatus.textContent = [author, `${count} statement${count === 1 ? "" : "s"}`, component]
          .filter(Boolean).join(" · ");
      },
      onComplete: (program) => {
        if (generativeRequest !== request) return;
        generativeReady = true;
        generativeProgram.querySelector("pre").textContent = program.trim();
        generativeProgram.hidden = false;
        generativeView.removeAttribute("data-state");
        generativeView.removeAttribute("data-composing");
        generativeStatus.hidden = true;
        generativeAnnouncement.textContent = "Generated brief ready.";
      },
    });
  } catch (error) {
    fallback(error);
  }
}

generativeView.addEventListener("toggle", () => {
  if (generativeView.open) generateBrief();
  else if (!generativeReady) resetGenerativeView();
});

generativeRetry.addEventListener("click", () => {
  generativeView.querySelector("summary").focus();
  generateBrief();
});

function loadSnapshot() {
  try {
    const saved = JSON.parse(localStorage.getItem(snapshotKey));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      return Object.fromEntries(Object.entries(saved).filter(([, hash]) => typeof hash === "string"));
    }
  } catch {
    // Keep monitoring in the current tab if storage is unavailable.
  }
  return snapshot;
}

function saveSnapshot(next) {
  snapshot = next;
  try {
    localStorage.setItem(snapshotKey, JSON.stringify(next));
  } catch {
    // Keep the in-memory copy for the next check.
  }
}

function disruptionKey(item) {
  return JSON.stringify([item.source_url, item.title.trim().toLowerCase()]);
}

function disruptionTag(item, changedSources, repeatedTrip) {
  if (resolved.test(item.title)) return "RESOLVED";
  if (cancelled.test(item.title)) return "CANCELLED";
  if (repeatedTrip && (item.changed || changedSources.has(item.source_id))
      && !previousDisruptions.has(disruptionKey(item))) return "NEW";
  return "HEADS UP";
}

function alertRow(tag, title, details, iconName) {
  const [tone, defaultIcon] = alertStyles[tag];
  const row = element("li", "alert tone-" + tone);
  const marker = element("span", "alert-icon");
  marker.append(icon(iconName || defaultIcon));
  row.append(marker, element("h3", "", title), details, element("span", "badge", tag));
  return row;
}

function renderUpdates(result, entries, liveDeparture) {
  const { brief, changed, first_check: firstCheck, sources } = result;
  const sourceNames = new Map(sources.map((source) => [source.id, source.name]));
  const onRoute = ({ item, tag }) => item.affects_user || tag === "NEW";
  const buildRow = ({ item, tag }, compact) => {
    const details = element("div", "alert-meta");
    const source = element("p");
    const mode = item.mode[0].toUpperCase() + item.mode.slice(1);
    source.append(mode + " · ", sourceLink(item.source_url, sourceNames.get(item.source_id) || "Source"));
    if (item.affects_user) source.append(" · Affects your trip");
    details.append(source);
    const timing = [item.where, compact ? "" : item.when].filter(Boolean).join(" · ");
    if (timing) details.append(element("p", "", timing));
    if (!compact && item.summary && item.summary !== item.title) details.append(element("p", "alert-summary", item.summary));
    if (item.alternative) details.append(element("p", "", "Alternative · " + item.alternative));
    const modeIcon = ["RESOLVED", "CANCELLED"].includes(tag) ? null : modeIcons[item.mode];
    return alertRow(tag, item.title, details, modeIcon);
  };
  const rows = entries.filter(onRoute).map((entry) => buildRow(entry, false));
  const others = entries.filter((entry) => !onRoute(entry));
  const elsewhere = others.map((entry) => buildRow(entry, true));
  $("elsewhere-list").replaceChildren(...elsewhere);
  $("elsewhere").hidden = !others.length;
  const otherLabel = others.some(({ item }) => item.on_route) ? "Other advisories" : "Elsewhere on the system";
  $("elsewhere-title").textContent = `${otherLabel} (${others.length})`;

  const clear = brief.status === "clear" || brief.status === "ok";
  if (clear && !entries.some(({ item, tag }) => item.affects_user && tag !== "RESOLVED")) {
    rows.push(alertRow("CLEAR", "No active disruptions reported for your trip",
      element("p", "alert-meta", "Based on the sources checked.")));
  }
  if (!rows.length) {
    rows.push(element("li", "empty", others.length
      ? "Nothing reported for your route. Unrelated alerts are listed below."
      : "No disruptions to display from this check."));
  }
  $("updates-list").replaceChildren(...rows);

  const gaps = sources.filter((source) => !source.ok).length;
  $("source-gaps").textContent = `${gaps} ${gaps === 1 ? "source was" : "sources were"} unavailable.`;
  $("source-gaps").hidden = !gaps;

  const stats = [];
  const appendStat = (tone, ...parts) => {
    const stat = element("li", "stat" + (tone ? " tone-" + tone : ""));
    stat.append(...parts);
    stats.push(stat);
  };
  const count = (value) => liveDeparture ? String(value) : numberTicker(value);
  const mine = entries.filter(onRoute).length;
  const hazards = brief.hazards?.length ?? 0;
  const impactfulEvents = (brief.events ?? []).filter(({ impact }) => impact !== "low");
  if (mine) appendStat(brief.status === "disrupted" ? "cancel" : "warn", count(mine), " on your route");
  else if (clear && !hazards && !impactfulEvents.length) appendStat("ok", "Route looks clean");
  if (hazards) appendStat(brief.hazards.some(({ severity }) => severity === "severe") ? "cancel" : "warn",
    count(hazards), hazards === 1 ? " trip hazard" : " trip hazards");
  if (impactfulEvents.length) appendStat(impactfulEvents.some(({ impact }) => impact === "high") ? "cancel" : "warn",
    count(impactfulEvents.length), impactfulEvents.length === 1 ? " event affecting travel" : " events affecting travel");
  if (others.length) appendStat("", count(others.length), " elsewhere");
  const live = sources.filter((source) => source.ok).length;
  appendStat(live === sources.length ? "" : "warn", count(live), "/", String(sources.length),
    result.demo_mode ? " sources in demo" : " sources available");
  if (!firstCheck && changed.length) appendStat("warn", count(changed.length), " changed");
  $("hero-stats").replaceChildren(...stats);
  $("hero-stats").hidden = false;
}

function renderSources(sources, changed) {
  const targets = new Map();
  const disclosure = $("sources");
  disclosure.hidden = !sources.length;
  $("source-list").replaceChildren(...sources.map((source) => {
    const row = element("li");
    const label = source.url ? sourceLink(source.url, source.name) : element("span", "", source.name);
    row.append(label, element("span", source.ok ? "badge tone-ok" : "badge tone-cancel",
      source.ok ? "Available" : "Unavailable"));
    if (changed.includes(source.id)) row.append(element("span", "badge tone-warn", "Updated"));
    const returned = signals.sources.get(source.id);
    if (returned?.size) {
      const links = element("div", "signal-source-links");
      const byUrl = new Map();
      for (const [url, item] of returned) {
        if (safeUrl(source.url) === url) {
          byUrl.set(url, label);
        } else {
          const link = sourceLink(url, item.title);
          byUrl.set(url, link);
          links.append(link);
        }
      }
      if (links.childElementCount) row.append(links);
      targets.set(source.id, byUrl);
    }
    return row;
  }));
  if (targets.size) disclosure.open = true;
  return targets;
}

function renderTrace({ trace: steps = [], tavily_capabilities: capabilities = [], monitor, demo_mode: demo }) {
  const trace = $("trace");
  trace.hidden = !steps.length && !capabilities.length;
  trace.open = false;
  $("trace-capabilities").replaceChildren();
  for (const name of capabilities) addTavilyBadge($("trace-capabilities"), name, demo);

  const monitorSources = monitor?.sources ?? [];
  const monitorStatus = {
    baseline: ["Baseline saved", "info"], changed: ["Changed", "warn"],
    unchanged: ["Unchanged", "ok"], unavailable: ["Unavailable", "cancel"],
  };
  $("monitor-sources").hidden = !monitorSources.length;
  $("monitor-sources").replaceChildren(...monitorSources.map((source) => {
    const row = element("li");
    const [label, tone] = monitorStatus[source.status];
    row.append(element("span", "", source.name), element("span", "badge tone-" + tone, label));
    return row;
  }));

  const summary = {
    check_official_sources: (n) => `${n}/4 official pages`,
    search_local_news: (n) => `News search (${n})`,
    extract_page: (n) => `Read page (${n})`,
    find_alternatives: (n) => `Alternate search (${n})`,
    submit_brief: () => "Claude brief",
  };
  $("trace-summary").textContent = steps.map((step) =>
    summary[step.tool]?.(step.result_count) ?? step.tool).join(" → ");
  $("trace-steps").replaceChildren(...steps.map((step) => {
    const row = element("li");
    const marker = element("span", "timeline-icon");
    const [label, iconName] = traceTools[step.tool] || [step.tool, "trace"];
    marker.append(icon(iconName));
    const detail = element("div");
    const heading = element("div", "step-heading");
    heading.append(element("strong", "", label), element("span", "mono", `${step.ms} ms`));
    const count = step.result_count;
    const activity = element("p");
    if (step.args_summary) activity.append(step.args_summary, " · ");
    activity.append(numberTicker(count), count === 1 ? " result" : " results");
    detail.append(heading, activity);
    row.append(marker, detail);
    return row;
  }));
}

function resetDeepDive() {
  deepDiveRequest?.abort();
  deepDiveRequest = null;
  deepDiveResume = null;
  $("deep-dive-button").disabled = false;
  $("deep-dive-button").textContent = "Deep dive (Tavily Research)";
  $("deep-dive-status").textContent = "";
  for (const id of ["deep-dive-findings", "deep-dive-report"]) {
    $(id).replaceChildren();
    $(id).hidden = true;
  }
}

let deepDiveAutoResumes = 0;
$("deep-dive-button").addEventListener("click", async () => {
  if (!latestResult || deepDiveRequest) return;
  const resumeToken = deepDiveResume;
  resetDeepDive();
  const { trip, brief } = latestResult;
  const controller = new AbortController();
  deepDiveRequest = controller;
  const button = $("deep-dive-button");
  const status = $("deep-dive-status");
  button.disabled = true;
  status.textContent = "Researching your trip…";
  try {
    const response = await fetch("/api/deep-dive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({ trip, brief, departure: brief.departure, resume_token: resumeToken }),
    });
    const result = await response.json();
    if (deepDiveRequest !== controller) return;
    if (!response.ok) {
      deepDiveResume = response.headers.get("X-Radar-Research-Resume") || (response.status === 429 && resumeToken);
      if (deepDiveResume && response.status === 504 && (deepDiveAutoResumes = (deepDiveAutoResumes || 0) + 1) <= 2) {
        deepDiveRequest = null; button.disabled = false;
        status.textContent = "Tavily Research is still digging. Continuing…";
        setTimeout(() => $("deep-dive-button").click(), 300);
        return;
      }
      if (deepDiveResume) {
        button.textContent = "Continue deep dive (Tavily Research)";
        addTavilyBadge($("trace-capabilities"), "Research", false);
        $("trace").hidden = false;
      }
      throw new Error(response.status === 429 ? rateLimitMessage(response) : result.detail);
    }
    deepDiveAutoResumes = 0;
    const sources = new Map(result.sources.map((source) => [source.number, source]));
    const citation = (number) => {
      const source = sources.get(number);
      const link = sourceLink(source.url, `[${number}]`);
      link.setAttribute("aria-label", `Source ${number}, ${source.title}`);
      return link;
    };
    const findings = $("deep-dive-findings");
    findings.replaceChildren(...result.bullets.map((bullet) => {
      const row = element("li", "", bullet.text);
      for (const number of new Set(bullet.citations)) row.append(" ", citation(number));
      return row;
    }));
    findings.hidden = !result.bullets.length;
    status.textContent = result.simulated ? "Demo research findings."
      : result.bullets.length ? "Deep dive complete." : "Tavily Research report. The brief summary is unavailable.";
    if (!result.bullets.length) {
      const report = $("deep-dive-report");
      report.append(element("p", "research-text", result.report));
      const links = element("ul");
      for (const source of sources.values()) {
        const row = element("li");
        row.append(sourceLink(source.url, `[${source.number}] ${source.title}`));
        links.append(row);
      }
      report.append(links);
      report.hidden = false;
    }
    addTavilyBadge($("trace-capabilities"), "Research", result.simulated);
    $("trace").hidden = false;
  } catch (error) {
    if (deepDiveRequest === controller) {
      status.textContent = error instanceof TypeError || error instanceof SyntaxError
        ? "The deep dive could not load. Try again." : error.message || "Try the deep dive again.";
    }
  } finally {
    if (deepDiveRequest === controller) {
      deepDiveRequest = null;
      button.disabled = false;
    }
  }
});

function renderPlanB(plan) {
  $("plan-b").hidden = !plan;
  if (!plan) return;

  $("plan-b-route").textContent = plan.route;
  $("plan-b-why").textContent = plan.why;
  $("plan-b-leave-by").hidden = !plan.leave_by;
  $("plan-b-leave-by").textContent = plan.leave_by ? `Leave by ${plan.leave_by}` : "";
  $("plan-b-steps").replaceChildren(...plan.steps.map((step) => element("li", "", step)));
  const urls = plan.citations.map(safeUrl).filter(Boolean);
  $("plan-b-sources").hidden = !urls.length;
  $("plan-b-sources").replaceChildren(...urls.map((url, index) => {
    const item = element("li");
    const host = new URL(url).hostname.replace(/^www\./, "");
    item.append(sourceLink(url, `Source ${index + 1} · ${host}`));
    return item;
  }));
}

function routeLabel(brief, trip) {
  return brief.weather?.length === 2
    ? brief.weather.map(({ label }) => label).join(" → ")
    : trip.split(/,\s*(?=\d|at\b)|\s+at\s+(?=\d)/i, 1)[0].trim();
}

function departureRows(brief, trip, { status, entries, recommendPlan }) {
  const defaultStatus = { clear: "ON TIME", watch: "WATCH", disrupted: "DISRUPTED" }[status];
  const route = routeLabel(brief, trip);
  const rows = new Map();
  const priority = ["ON TIME", "WATCH", "DISRUPTED", "DELAYED", "CANCELED"];
  const add = (name, status) => {
    const title = name.replace(/\s+/g, " ").trim();
    const key = title.toUpperCase();
    const previous = rows.get(key);
    if (!previous || priority.indexOf(status) > priority.indexOf(previous.status)) {
      rows.set(key, { title, status });
    }
  };
  for (const { item, tag } of entries) {
    if (!item.affects_user || tag === "RESOLVED") continue;
    const status = tag === "CANCELLED" ? "CANCELED"
      : delayed.test(item.title) ? "DELAYED" : defaultStatus;
    add(item.where?.trim() || route, status);
  }
  if (!rows.size) add(route, defaultStatus);
  const departures = [...rows.values()];
  if (brief.plan_b?.route?.trim()) {
    departures.push({ title: brief.plan_b.route.trim(), status: "PLAN B", recommended: recommendPlan });
  }
  return departures;
}

function renderDepartures(brief, trip, scenario, live) {
  const list = $("departure-rows");
  const previous = live ? [...list.children] : [];
  const existing = new Map(previous.map((row) => [row.dataset.key, row]));
  let clicks = 0;
  const rows = departureRows(brief, trip, scenario).map(({ title, status, recommended }, rowIndex) => {
    const key = JSON.stringify([title, status === "PLAN B"]);
    const current = existing.get(key);
    const badge = element("span", "departure-status mono tone-" + departureStatuses[status], status);
    badge.toggleAttribute("data-recommended", !!recommended);
    if (current) {
      const oldBadge = current.lastElementChild;
      if (oldBadge.textContent !== status) {
        badge.dataset.flipping = "";
        oldBadge.replaceWith(badge);
        clicks += 1;
      } else {
        oldBadge.toggleAttribute("data-recommended", !!recommended);
      }
      return current;
    }
    const row = element("li");
    row.dataset.key = key;
    const letters = element("span", "departure-letters");
    letters.setAttribute("aria-hidden", "true");
    const words = title.toUpperCase().normalize().split(/\s+/).map((word) => Array.from(word));
    const animatedLetters = Math.min(words.flat().length, 40);
    clicks += animatedLetters;
    const stagger = Math.min(37, 720 / Math.max(1, animatedLetters - 1));
    let characterIndex = 0;
    for (const word of words) {
      const wordTiles = element("span", "departure-word");
      for (const letter of word) {
        const tile = element("span", "departure-tile");
        tile.dataset.letter = letter;
        if (characterIndex < animatedLetters) {
          tile.dataset.flipping = "";
          const delay = Math.min(rowIndex * 65, 195) + characterIndex * stagger;
          tile.style.setProperty("--flap-delay", `${delay}ms`);
          tile.append(element("span"));
        }
        characterIndex += 1;
        wordTiles.append(tile);
      }
      letters.append(wordTiles);
    }
    if (live) badge.dataset.flipping = "";
    row.append(element("span", "sr-only", title), letters, badge);
    return row;
  });
  if (rows.length !== previous.length || rows.some((row, i) => row !== previous[i])) {
    list.replaceChildren(...rows);
  }
  departureBoard.hidden = false;
  if (clicks) sounds.flips(clicks);
}

async function dockFerry() {
  const from = getComputedStyle(ferry).transform;
  const styles = getComputedStyle(loading);
  const duration = parseFloat(styles.getPropertyValue("--docking-duration"));
  const easing = styles.getPropertyValue("--ease-out").trim();
  loading.classList.add("checking-docking");
  const docking = ferry.animate([{ transform: from }, { transform: "translateX(298px)" }],
    { duration, easing, fill: "forwards" });
  await docking.finished;
  sounds.dock();
  loading.classList.add("checking-complete");
  await Promise.allSettled(loading.getAnimations().map((animation) => animation.finished));
  loading.hidden = true;
  docking.cancel();
}

function scenarioAdvice(brief, offset, scenario) {
  if (!offset) return { headline: brief.headline, steps: brief.advice };
  const headline = {
    clear: "No known impacts at this departure",
    watch: "Check conditions before leaving",
    disrupted: "Expect a disruption at this departure",
  }[scenario.status];
  const steps = ["Confirm schedules and advisories for this departure with the operator."];
  if (scenario.recommendPlan) steps.push(`Consider ${brief.plan_b.route}.`);
  return { headline, steps };
}

function showDeparture(offset, live = false) {
  const { brief, trip } = latestResult;
  const scenario = departureScenarios.scenarios.get(offset);
  const [label, tone] = verdicts[scenario.status];
  const ring = $("status-ring");
  tripBrief.dataset.verdict = scenario.status;
  if (currentScenario?.status !== scenario.status && !reducedMotion.matches) {
    borderFlash?.cancel();
    borderFlash = borderBeam.animate([{ opacity: 1 }, { opacity: .48 }], {
      duration: 280, easing: getComputedStyle(tripBrief).getPropertyValue("--ease-out").trim(),
    });
  }
  verdict.textContent = label;
  verdict.className = "tone-" + tone;
  ring.setAttribute("class", "tone-" + tone);
  ring.style.setProperty("--ring-fill", 100 - statusLabels.indexOf(scenario.status) * 32);
  ring.removeAttribute("hidden");
  $("verdict-chip").className = "badge tone-" + tone;
  $("verdict-chip").textContent = label;
  if (Number.isFinite(scenario.time)) {
    const time = departureLabel(scenario.time);
    departureOffset.setAttribute("aria-valuetext", time);
    $("departure-time").value = time;
  }
  $("plan-b").toggleAttribute("data-recommended", scenario.recommendPlan);
  $("plan-b-recommended").hidden = !scenario.recommendPlan;

  const { headline, steps } = scenarioAdvice(brief, offset, scenario);
  $("headline").textContent = headline;
  $("advice").replaceChildren(...steps.map((step) => element("li", "", step)));
  renderDepartures(brief, trip, scenario, live);
  const selectedBrief = {
    ...brief, status: scenario.status, weather: scenario.weather, hazards: scenario.hazards, events: scenario.events,
    departure_is_night: scenario.departureIsNight,
  };
  renderConditions($("weather-layer"), selectedBrief, sourceLink);
  showTripWeather(selectedBrief);
  const active = new Set(scenario.entries.map(({ item }) => disruptionKey(item)));
  const entries = offset ? checkedEntries.map(({ item, tag }) => ({
    item: { ...item, on_route: item.on_route ?? item.affects_user, affects_user: active.has(disruptionKey(item)) },
    tag,
  })) : checkedEntries;
  renderUpdates({ ...latestResult, brief: selectedBrief }, entries, live);
  if (!live || (scenario.status === "disrupted" && currentScenario?.status !== scenario.status)) {
    sounds.result(scenario.status === "disrupted", !live);
  }
  currentScenario = scenario;
}

function renderBrief(result, trip) {
  const { brief, checked_at: checkedAt, demo_mode: demoMode } = result;
  const [time, date] = checkedAt.split(", ");
  const changedSources = new Set(result.changed);
  checkedEntries = brief.disruptions.map((item) => ({
    item,
    tag: disruptionTag(item, changedSources, !result.demo_sample && trip === previousTrip),
  })).sort((a, b) => Number(a.tag === "RESOLVED") - Number(b.tag === "RESOLVED")
    || Number(b.item.affects_user) - Number(a.item.affects_user)
    || severity[b.item.severity] - severity[a.item.severity]);

  $("demo-mode").textContent = result.demo_sample ? "Simulated trip" : "Demo mode";
  $("demo-mode").hidden = !demoMode;
  $("checked-date").textContent = date || "";
  $("checked-time").textContent = time;
  $("checked-at").hidden = false;
  hero.dataset.state = "result";
  $("trip-copy").textContent = trip;
  renderPlanB(brief.plan_b);
  renderTrace(result);
  const monitorChip = $("monitor");
  const changed = result.monitor?.changed_count ?? 0;
  monitorChip.hidden = !result.monitor;
  monitorChip.className = `badge monitor tone-${changed ? "warn" : "ok"}`;
  monitorChip.replaceChildren("Monitor: ", numberTicker(changed),
    changed === 1 ? " source changed since your last check" : " sources changed since your last check");
  const targets = renderSources(result.sources, result.changed);
  latestResult = { ...result, trip };
  departureScenarios = createDepartureScenarios(brief, checkedEntries);
  const { scenarios, best } = departureScenarios;
  departureOffset.value = 0;
  $("elsewhere").open = false;
  $("share-status").textContent = "";
  if (scenarios.size > 1) {
    $("best-departure").textContent = departureLabel(scenarios.get(best).time);
    $("best-marker").style.setProperty("--best-position", (best - firstOffset) / (lastOffset - firstOffset));
  }
  showDeparture(0);
  if (!result.demo_sample) {
    previousTrip = trip;
    previousDisruptions = new Set(checkedEntries.map(({ item }) => disruptionKey(item)));
  }
  $("what-if").hidden = scenarios.size === 1;
  $("results").hidden = false;
  $("announcement").textContent = "";
  return targets;
}

async function checkTrip(trip, sample = false) {
  if (checking || !trip) return;

  checking = true;
  latestResult = null;
  resetDeepDive();
  resetGenerativeView();
  generativeView.open = false;
  lastRequestedTrip = trip;
  lastRequestedSample = sample;
  tripInput.blur();
  controls.forEach((control) => { control.disabled = true; });
  $("error").hidden = true;
  $("results").hidden = true;
  $("what-if").hidden = true;
  $("status-ring").setAttribute("hidden", "");
  departureBoard.hidden = true;
  $("hero-stats").hidden = true;
  $("checked-at").hidden = true;
  hero.dataset.state = "checking";
  verdict.className = "";
  verdict.textContent = "Checking your trip…";
  $("trip-copy").textContent = trip;
  const started = performance.now();
  loading.classList.remove("checking-docking", "checking-complete");
  $("announcement").textContent = "Checking your trip.";
  $("checking-time").textContent = "0 s elapsed";
  signals.reset(sample, !$("demo-mode").hidden);
  const progressTimer = setInterval(() => {
    $("checking-time").textContent = `${Math.floor((performance.now() - started) / 1000)} s elapsed`;
  }, 1000);

  try {
    const bufferedSteps = [];
    const request = fetch("/api/radar", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(sample ? { trip, demo_sample: true } : { trip, prev: loadSnapshot() }),
    }).catch(() => {
      throw new Error("Check your connection, then try again.");
    }).then((response) => readTripResponse(response, (step) => {
      if (loading.hidden) bufferedSteps.push(step);
      else signals.record(step);
    })).then((result) => ({ result }), (error) => ({ error }));

    await pushIn(trip);
    hero.hidden = false;
    loading.hidden = false;
    for (const step of bufferedSteps) signals.record(step);
    const { result, error } = await request;
    if (error) throw error;
    if (!sample) signals.complete(result.demo_mode);
    const transfers = signals.takeTransfers();
    await dockFerry();
    const targets = renderBrief(result, trip);
    if (!sample) saveSnapshot(result.snapshot);
    receivedBrief = true;
    verdict.focus({ preventScroll: true });
    if (departureBoard.getBoundingClientRect().top < 0) departureBoard.scrollIntoView();
    signals.flyToSources(transfers, targets);
  } catch (error) {
    loading.hidden = true;
    const response = error.cause;
    const limited = response?.status === 429;
    const unavailable = response?.status === 503;
    hero.hidden = false;
    hero.dataset.state = "error";
    verdict.textContent = "Check unavailable.";
    $("announcement").textContent = "";
    $("error-title").textContent = limited ? "Too many checks" : "We couldn’t check this trip";
    $("error-message").textContent = limited
      ? rateLimitMessage(response)
      : unavailable
        ? "Rainier is temporarily unavailable. Try again in a moment."
        : error instanceof SyntaxError || error instanceof TypeError
          ? "We couldn’t read the trip check. Try again in a moment."
          : error.message;
    $("error").hidden = false;
    $("error").focus();
  } finally {
    clearInterval(progressTimer);
    controls.forEach((control) => { control.disabled = false; });
    checking = false;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const trip = tripInput.value.trim();
  if (!trip) {
    tripInput.value = "";
    tripInput.reportValidity();
    return;
  }
  checkTrip(trip);
});

for (const preset of presets) {
  preset.addEventListener("click", () => {
    tripInput.value = preset.dataset.trip;
    checkTrip(preset.dataset.trip);
  });
}

for (const id of ["recheck", "retry"]) {
  $(id).addEventListener("click", () => {
    tripInput.value = lastRequestedTrip;
    checkTrip(lastRequestedTrip, lastRequestedSample);
  });
}

$("edit-trip").addEventListener("click", (event) => {
  event.preventDefault();
  tripInput.scrollIntoView({ block: "center", behavior: "smooth" });
  tripInput.focus({ preventScroll: true });
  tripInput.select();
});

departureOffset.addEventListener("input", () => showDeparture(Number(departureOffset.value), true));
departureOffset.addEventListener("change", () => {
  $("announcement").textContent = `${departureLabel(currentScenario.time)} · ${verdict.textContent}`;
});

$("share-brief").addEventListener("click", async () => {
  const { brief, trip } = latestResult;
  const { status, time, weather, recommendPlan } = currentScenario;
  const [label, tone] = verdicts[status];
  const offset = Number(departureOffset.value);
  const { steps } = scenarioAdvice(brief, offset, currentScenario);
  const plan = brief.plan_b;
  const { scenarios, best } = departureScenarios;
  const bestTime = scenarios.get(best).time;
  const specificAdvice = steps.find((step) => /\bleave (?:by|before)\b/i.test(step)) ?? steps[0];
  const report = $("share-status");
  report.textContent = "";
  try {
    const outcome = await shareBriefCard({
      route: routeLabel(brief, trip), status: label, tone,
      time: Number.isFinite(time) ? departureLabel(time) : "",
      advice: Number.isFinite(bestTime) && time !== bestTime
        ? `${specificAdvice} Best time to leave from this check is ${departureLabel(bestTime)}.`
        : specificAdvice,
      plan: plan && [plan.route, plan.leave_by && `Leave by ${plan.leave_by}`, recommendPlan && "Recommended"]
        .filter(Boolean).join(" · "),
      weather: weather.map((point) => `${point.label} · ${point.temp_f}°F · ${point.summary}`
        + (point.gust_mph != null ? ` · Gusts ${point.gust_mph} mph` : "")).join(" / "),
    });
    if (outcome === "downloaded") report.textContent = "Trip card downloaded.";
  } catch {
    report.textContent = "Couldn’t create the trip card. Try Share again.";
  }
});

demoTripButton.addEventListener("click", () => {
  const { trip } = demoTripButton.dataset;
  tripInput.value = trip;
  checkTrip(trip, true);
});

fetch("/api/health")
  .then((response) => response.ok ? response.json() : null)
  .then((health) => {
    if (health && !receivedBrief) $("demo-mode").hidden = !health.demo_mode;
    if (health?.demo_trip) {
      demoTripButton.dataset.trip = health.demo_trip;
      demoTripButton.hidden = false;
    }
  })
  .catch(() => { /* A trip check can report a connection error. */ });
