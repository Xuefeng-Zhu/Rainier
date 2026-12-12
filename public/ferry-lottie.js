import { mapPlaces, places } from "./sound-geometry.js";

const claudeStages = {
  check_official_sources: "Checking official travel advisories…",
  search_local_news: "Looking for local travel updates…",
  find_alternatives: "Looking for alternate routes…",
  extract_page: "Reading a travel update…",
  submit_brief: "Preparing your trip brief…",
};

export function ferryStageLabel({ tool, context }) {
  if (tool === "claude tool_use") return claudeStages[context];
  if (tool === "tavily.extract") {
    return context === "Official travel advisories" ? "Reading official travel advisories…" : "Reading a travel update…";
  }
  if (tool === "tavily.search") {
    if (context.startsWith("Puget Sound commute hazards")) return "Scanning Puget Sound bridges…";
    if (context.startsWith("Seattle major home games")) return "Checking Seattle event schedules…";
    return "Looking for local travel updates…";
  }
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
    fill.style.transform = `scaleX(${value / progress.max})`;
    marker.style.transform = `translateX(${100 * value / progress.max}%)`;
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

export function playFerryLoader(visual, motion) {
  let player;
  let canvas;
  let stopped = false;

  function syncMotion() {
    if (!player?.isLoaded) return;
    if (motion.matches) {
      player.pause();
      player.setFrame(0);
    } else {
      player.play();
    }
  }

  function clearCanvas() {
    visual.removeAttribute("data-ready");
    canvas?.remove();
  }

  function destroy() {
    motion.removeEventListener("change", syncMotion);
    const instance = player;
    player = undefined;
    instance?.destroy();
  }

  function fallback() {
    if (!stopped) clearCanvas();
    destroy();
  }

  import("https://esm.sh/@lottiefiles/dotlottie-web@0.77.1").then(({ DotLottie }) => {
    if (stopped) return;
    canvas = document.createElement("canvas");
    canvas.className = "ferry-canvas";
    visual.querySelector(".ferry-vessel").append(canvas);
    player = new DotLottie({
      canvas,
      src: "/ferry-way-rainier.lottie",
      loop: true,
      autoplay: false,
      renderConfig: {
        devicePixelRatio: Math.min(window.devicePixelRatio, 2),
        autoResize: true,
        freezeOnOffscreen: false,
      },
    });
    // WASM can finish initializing after a fast trip has already exited.
    player.addEventListener("ready", () => { if (stopped) destroy(); });
    player.addEventListener("loadError", fallback);
    player.addEventListener("renderError", fallback);
    player.addEventListener("load", () => {
      if (stopped) return;
      syncMotion();
      if (!player) return;
      motion.addEventListener("change", syncMotion);
      visual.setAttribute("data-ready", "");
    });
  }).catch(fallback);

  return () => {
    stopped = true;
    clearCanvas();
    if (player?.isReady) destroy();
  };
}
