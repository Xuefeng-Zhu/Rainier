import { coastlines, crossings, lake, mapLabels, mapPlaces, places, routePath } from "./sound-geometry.js";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const ferryRoutes = crossings.slice(0, 5);
const sailingPhases = [8, 18, 13, 8, 24];
const roads = [
  ["i5", "M361 0 357 49 348 89 340 118 327 168 322 206 312 240 311 275 311 306 307 343 304 361 275 398"],
  ["sr520", routePath(crossings[6])],
  ["i90", routePath(crossings[7])],
];

function svg(tag, attrs, label) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (label) node.textContent = label;
  return node;
}

function drawChart(group) {
  group.append(
    svg("rect", { width: 480, height: 398, fill: "url(#opening-water)" }),
    ...coastlines.map((d) => svg("path", { d, class: "opening-coast" })),
    svg("path", { d: lake, fill: "url(#opening-water)", stroke: "var(--palette-detail)", "stroke-opacity": .3, "stroke-width": .7 }),
    svg("rect", { width: 480, height: 398, fill: "url(#opening-grid)" }),
    svg("text", { x: 128, y: 170, class: "opening-inlet", "text-anchor": "middle" }, "PUGET SOUND"),
  );

  for (const [id, d] of roads) {
    group.append(svg("path", { d, class: "opening-road-glow" }),
      svg("path", { d, class: id === "i5" ? "opening-road" : "opening-road bridge", "data-route": id }));
  }
  group.append(svg("text", { x: 347, y: 150, class: "opening-road-label" }, "I-5"));

  for (const [index, stops] of ferryRoutes.entries()) {
    const d = routePath(stops);
    const boat = svg("use", { href: "#opening-boat", class: "opening-ferry" });
    const duration = 25 + index * 4;
    boat.style.offsetPath = `path("${d}")`;
    boat.style.setProperty("--crossing-time", `${duration}s`);
    boat.style.setProperty("--crossing-phase", `-${sailingPhases[index]}s`);
    group.append(svg("path", { d, class: "opening-route", "data-route": stops.join("-") }), boat);
  }

  for (const [index, id] of [...new Set(ferryRoutes.flat())].entries()) {
    const [cx, cy] = places[id];
    const pulse = svg("circle", { cx, cy, r: 3.7, class: "opening-halo" });
    pulse.style.setProperty("--phase", `-${index * .41}s`);
    group.append(pulse, svg("circle", { cx, cy, r: id === "seattle" ? 1.8 : 1.35, class: "opening-terminal" }));
  }
  for (const [id, [x, y, anchor = "start"]] of Object.entries(mapLabels)) {
    group.append(svg("text", { x, y, "text-anchor": anchor, class: "opening-place", "data-place": id }, places[id][2]));
  }
}

function locateTrip(text) {
  const stops = mapPlaces(text);
  const bridge = ["sr520", "i90"].find((id) => stops.includes(id));
  if (bridge) return { point: places[bridge], route: bridge };
  if (/\b(?:i[\s-]*5|interstate 5)\b/i.test(text)) {
    return { point: places[stops[0]] || places.northgate, route: "i5" };
  }
  const ferry = ferryRoutes.find((line) => line.filter((id) => stops.includes(id)).length >= 2)
    || ferryRoutes.find((line) => line.some((id) => id !== "seattle" && stops.includes(id)));
  const points = (ferry || stops).map((id) => places[id]);
  const point = points.length
    ? [0, 1].map((axis) => points.reduce((sum, coords) => sum + coords[axis], 0) / points.length)
    : places.seattle;
  return { point, route: ferry?.join("-") };
}

export function mountLanding(screen) {
  const stage = screen.querySelector(".landing-map");
  const chart = stage.querySelector(".landing-chart");
  const camera = stage.querySelector(".landing-camera");
  const map = stage.querySelector("svg");
  const title = screen.querySelector(".landing-title");
  drawChart(map.querySelector("#opening-geography"));
  const listeners = new AbortController();
  const { signal } = listeners;
  let x = 0;
  let y = 0;
  let frame = 0;

  function parallax() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      chart.style.setProperty("--chart-x", `${x}px`);
      chart.style.setProperty("--chart-y", `${y - Math.min(100, window.scrollY) * .16}px`);
    });
  }
  window.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse") return;
    x = (event.clientX / innerWidth - .5) * 20;
    y = (event.clientY / innerHeight - .5) * 16;
    parallax();
  }, { signal });
  window.addEventListener("scroll", parallax, { passive: true, signal });

  function tilt(event) {
    if (event.gamma == null || event.beta == null) return;
    x = Math.max(-11, Math.min(11, event.gamma * .33));
    y = Math.max(-9, Math.min(9, (event.beta - 45) * .25));
    parallax();
  }
  window.addEventListener("deviceorientation", tilt, { signal });
  // iOS grants these sensor readings from a user gesture.
  if (matchMedia("(pointer: coarse)").matches && typeof window.DeviceOrientationEvent?.requestPermission === "function") {
    const tiltToggle = screen.querySelector("#tilt-toggle");
    tiltToggle.hidden = false;
    tiltToggle.addEventListener("click", async () => {
      try {
        const granted = await window.DeviceOrientationEvent.requestPermission() === "granted";
        tiltToggle.textContent = granted ? "Tilt enabled" : "Tilt unavailable";
      } catch {
        tiltToggle.textContent = "Tilt unavailable";
      }
      tiltToggle.disabled = true;
    }, { once: true, signal });
  }

  return async function pushIn(trip) {
    if (!screen.hasAttribute("data-opening")) return;
    listeners.abort();
    cancelAnimationFrame(frame);
    screen.dataset.pushing = "";
    const { point, route } = locateTrip(trip);
    if (route) map.querySelector(`[data-route="${route}"]`)?.setAttribute("data-active", "");
    const destination = new DOMPoint(point[0], point[1]).matrixTransform(map.getScreenCTM());
    const origin = camera.getBoundingClientRect();
    const viewport = stage.getBoundingClientRect();
    const scale = reducedMotion.matches ? 1.24 : 1.68;
    const tx = viewport.left + viewport.width * .5 - origin.left - (destination.x - origin.left) * scale;
    const ty = viewport.top + viewport.height * .46 - origin.top - (destination.y - origin.top) * scale;
    const animation = camera.animate(
      [{ transform: "none" }, { transform: `translate3d(${tx}px, ${ty}px, 0) scale(${scale})` }],
      { duration: reducedMotion.matches ? 1050 : 900, easing: "cubic-bezier(.42, 0, .18, 1)", fill: "forwards" },
    );
    await animation.finished;
    animation.cancel();
    stage.hidden = true;
    title.hidden = true;
    screen.querySelector("#tilt-toggle").hidden = true;
    delete screen.dataset.opening;
    delete screen.dataset.pushing;
  };
}
