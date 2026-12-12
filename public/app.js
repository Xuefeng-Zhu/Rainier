"use strict";

const $ = (id) => document.getElementById(id);
const form = $("trip-form");
const tripInput = $("trip");
const submitButton = $("submit");
const recheckButton = $("recheck");
const presets = Array.from(form.querySelectorAll("[data-trip]"));

const snapshotKey = "seattle-ferry-bridge-radar.snapshot";
const statuses = { clear: "✓", watch: "!", disrupted: "×" };
const modes = {
  ferry: ["⛴", "Ferry"],
  bridge: ["🌉", "Bridge"],
  road: ["🚘", "Road"],
  rail: ["🚈", "Rail"],
  bus: ["🚌", "Bus"],
  weather: ["🌧", "Weather"],
};
const loadingSteps = [
  "Reading WSF bulletins…",
  "Checking Sound Transit, Metro, and WSDOT alerts…",
  "Searching local news for road, bridge, and weather updates…",
  "Comparing sources with your last check…",
];

let snapshot = {};
let lastRequestedTrip = "";
let checking = false;
let receivedBrief = false;
let demoMode = false;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function sourceLink(url, label, className) {
  let destination;
  try {
    destination = new URL(url);
  } catch {
    return element("span", className, label);
  }
  if (!["https:", "http:"].includes(destination.protocol)) {
    return element("span", className, label);
  }
  const link = element("a", className, label);
  link.href = destination.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function loadSnapshot() {
  try {
    const saved = JSON.parse(localStorage.getItem(snapshotKey));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      return Object.fromEntries(Object.entries(saved).filter(([, hash]) => typeof hash === "string"));
    }
  } catch {
    // The current tab still monitors changes when browser storage is unavailable.
  }
  return snapshot;
}

function saveSnapshot(next) {
  snapshot = next;
  try {
    localStorage.setItem(snapshotKey, JSON.stringify(next));
  } catch {
    // Keep the in-memory copy for the next check in this tab.
  }
}

function showDemoMode(enabled) {
  demoMode = enabled;
  $("demo-mode").hidden = !enabled;
}

function renderSources(sources, changedSources) {
  $("source-list").replaceChildren(...sources.map((source) => {
    const item = element("li");
    const dot = element("span", source.ok ? "dot ok" : "dot");
    dot.setAttribute("aria-hidden", "true");
    item.append(dot, element("span", "sr-only", source.ok ? "Available" : "Unavailable"));
    item.append(source.url ? sourceLink(source.url, source.name) : element("span", "", source.name));
    if (changedSources.includes(source.id)) item.append(element("span", "change-chip", "Updated"));
    return item;
  }));
  $("sources-empty").hidden = true;
  $("source-list").hidden = false;
}

function renderCard(disruption) {
  const card = element("article", "card");
  const chips = element("div", "card-top");
  const [icon, modeLabel] = modes[disruption.mode];
  const mode = element("span", "mode");
  const mark = element("span", "", icon);
  mark.setAttribute("aria-hidden", "true");
  mode.append(mark, modeLabel);
  const severityLabel = disruption.severity;
  const severity = element("span", "severity", severityLabel[0].toUpperCase() + severityLabel.slice(1));
  severity.dataset.severity = severityLabel;
  chips.append(mode, severity);
  if (disruption.changed) chips.append(element("span", "change-chip", "NEW since your last check"));

  card.append(chips, element("h4", "", disruption.title));
  card.append(element("p", "card-meta", [disruption.where, disruption.when].filter(Boolean).join(" · ")));
  card.append(element("p", "card-summary", disruption.summary));
  if (disruption.alternative) {
    const alternative = element("p", "alternative");
    alternative.append(element("strong", "", "Alternative"), " · ", disruption.alternative);
    card.append(alternative);
  }
  card.append(sourceLink(disruption.source_url, "View source ↗", "card-source"));
  return card;
}

function renderGroup(id, disruptions, emptyMessage) {
  const nodes = disruptions.length ? disruptions.map(renderCard) : [element("p", "empty", emptyMessage)];
  $(id).replaceChildren(...nodes);
}

function renderBrief(result, trip) {
  const { brief, checked_at, changed, first_check, sources } = result;
  const gaps = sources.filter((source) => !source.ok).length;

  showDemoMode(result.demo_mode);
  $("checked-trip").textContent = trip;
  $("last-checked").textContent = `Last checked ${checked_at}`;
  $("status-banner").dataset.status = brief.status;
  $("status-icon").textContent = statuses[brief.status];
  $("status-label").textContent = brief.status;
  $("headline").textContent = brief.headline;
  $("advice").replaceChildren(...brief.advice.map((step) => element("li", "", step)));

  let monitorMessage = "";
  if (!first_check) {
    monitorMessage = changed.length
      ? `${changed.length} ${changed.length === 1 ? "source" : "sources"} updated since your last check.`
      : "No source changes detected since your last check.";
  }
  if (gaps) {
    const gapMessage = `${gaps} ${gaps === 1 ? "source was" : "sources were"} unavailable.`;
    monitorMessage = [monitorMessage, gapMessage].filter(Boolean).join(" ");
  }
  $("monitor").textContent = monitorMessage;

  renderGroup("relevant", brief.disruptions.filter((item) => item.affects_user),
    "No trip impacts found in the available sources.");
  renderGroup("elsewhere", brief.disruptions.filter((item) => !item.affects_user),
    "No other disruptions found in the available sources.");
  renderSources(sources, changed);
  $("results").hidden = false;
  $("announcement").textContent = `${brief.status}. ${brief.headline}`;
}

async function checkTrip(trip) {
  if (checking || !trip) return;

  checking = true;
  lastRequestedTrip = trip;
  const controls = [submitButton, recheckButton, tripInput, ...presets];
  controls.forEach((control) => { control.disabled = true; });
  recheckButton.hidden = false;
  $("ready").hidden = true;
  $("error").hidden = true;
  $("results").hidden = true;
  $("announcement").textContent = "";
  $("loading-step").textContent = loadingSteps[0];
  $("loading").hidden = false;

  let step = 0;
  const progress = setInterval(() => {
    step += 1;
    if (step < loadingSteps.length) {
      $("loading-step").textContent = loadingSteps[step];
    } else {
      $("loading-step").textContent = demoMode ? "Building a demo brief…" : "Preparing your trip brief with Claude…";
      clearInterval(progress);
    }
  }, 1800);

  try {
    const response = await fetch("/api/radar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trip, prev: loadSnapshot() }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(typeof result.detail === "string" ? result.detail : "The trip check failed. Try Recheck.");
    }
    renderBrief(result, trip);
    saveSnapshot(result.snapshot);
    receivedBrief = true;
  } catch (error) {
    $("error").textContent = error instanceof SyntaxError
      ? "The radar returned an incomplete response. Try Recheck."
      : error.message;
    $("error").hidden = false;
  } finally {
    clearInterval(progress);
    $("loading").hidden = true;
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

recheckButton.addEventListener("click", () => {
  tripInput.value = lastRequestedTrip;
  checkTrip(lastRequestedTrip);
});

fetch("/api/health")
  .then((response) => response.ok ? response.json() : null)
  .then((health) => {
    if (health && !receivedBrief) showDemoMode(health.demo_mode);
  })
  .catch(() => { /* The radar request can report a connection error if the user runs a check. */ });
