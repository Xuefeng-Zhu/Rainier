import { mapPlaces, places } from "./sound-geometry.js";

const claudeStages = {
  check_official_sources: "Checking official travel advisories…",
  search_local_news: "Looking for local travel updates…",
  find_alternatives: "Looking for alternate routes…",
  extract_page: "Reading a travel update…",
  submit_brief: "Preparing your trip brief…",
};

export function ferryStageLabel({ tool, endpoint, context }) {
  if (tool === "claude tool_use") return claudeStages[context];
  if (tool !== "monid.run") return;
  if (endpoint === "/free/fetch") {
    return context === "Official travel advisories" ? "Reading official travel advisories…" : "Reading a travel update…";
  }
  if (endpoint === "/google/events") return "Checking Seattle event schedules…";
  if (context === "Official commute hazards") return "Scanning Puget Sound bridges…";
  if (context === "Plan B search") return claudeStages.find_alternatives;
  return claudeStages.search_local_news;
}

export function createFerryProgress(visual) {
  const route = visual.querySelector(".ferry-route");
  const stops = [route.firstElementChild, route.lastElementChild];
  const marker = route.querySelector(".ferry-route-marker");
  const fill = route.querySelector(".ferry-route-fill");
  const labels = [...visual.querySelectorAll("#checking-stage span")];
  const count = visual.querySelector("#ferry-step-count");
  const progress = visual.querySelector("#checking-progress");
  const seenStages = new Set();
  let active = 0;

  function show(label, value) {
    if (label !== labels[active].textContent) {
      labels[active].setAttribute("aria-hidden", "true");
      active = 1 - active;
      labels[active].textContent = label;
      labels[active].removeAttribute("aria-hidden");
    }
    progress.value = value;
    count.textContent = `${value} / ${progress.max}`;
    const fraction = value / progress.max;
    fill.style.transform = `scaleX(${fraction})`;
    marker.style.transform = `translateX(${100 * fraction}%)`;
    visual.style.setProperty("--mountain-reveal", fraction);
  }

  return {
    reset(trip, sample) {
      const points = mapPlaces(trip).filter((id) => id !== "sr520" && id !== "i90");
      const endpoints = points.length < 2 ? ["bainbridge", "seattle"] : [points[0], points.at(-1)];
      stops.forEach((stop, index) => {
        const [, , title, alias] = places[endpoints[index]];
        stop.textContent = title || alias.replace(/\b\w/g, (letter) => letter.toUpperCase());
      });
      seenStages.clear();
      show(sample ? "Preparing your Puget Sound demo…" : "Checking WSF sailings…", 0);
    },
    record(step) {
      const label = ferryStageLabel(step);
      if (!label || progress.value >= progress.max - 1) return;
      const claudeTool = step.tool === "claude tool_use" && step.context;
      if (claudeTool === "submit_brief") {
        show(label, progress.max - 1);
      } else if (claudeTool === "check_official_sources") {
        show(label, progress.value);
      } else {
        // Parallel lookups and repeat searches share the same route milestones.
        seenStages.add(label);
        show(label, Math.min(seenStages.size, progress.max - 2));
      }
    },
    complete() {
      show("Trip brief ready", progress.max);
    },
  };
}
