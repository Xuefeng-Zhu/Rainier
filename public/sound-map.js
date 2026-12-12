import { createElement as h, useId, useState } from "https://esm.sh/react@19.2.9?target=es2022";
import { eventTone, venueIcon } from "./events.js";

import { places, crossings, coastlines, lake, mapLabels, mapPlaces, routePath } from "./sound-geometry.js";

const venueStops = ["lumen", "tmobile", "climatepledge", "husky"];

function alternateStops(route) {
  const stops = mapPlaces(route);
  const explicitCrossings = crossings.filter((line) =>
    line.some((stop) => ["i90", "sr520"].includes(stop) && stops.includes(stop)) ||
    line.every((stop) => stops.includes(stop)));
  if (explicitCrossings.length === 1) return explicitCrossings[0];
  if (stops.length === 1 && stops[0] === "bremerton" && /fast ferry/i.test(route)) return ["bremerton", "seattle"];
  return [];
}

function markIncidents(incidents) {
  const markers = new Map();
  for (const item of incidents) {
    const locality = mapPlaces(item.where);
    const headline = mapPlaces(item.title);
    // A vessel name in a headline can match a different city than the affected route.
    const specific = headline.length === 1 && locality.includes(headline[0]);
    const locations = specific ? headline : locality.length ? locality : headline;
    if (!locations.length) continue;
    const bridge = locations.find((stop) => stop === "sr520" || stop === "i90");
    const points = (bridge ? [bridge] : locations).map((stop) => places[stop]);
    const point = [0, 1].map((i) => Math.round(points.reduce((sum, p) => sum + p[i], 0) / points.length));
    const key = point.join(",");
    if (!markers.has(key)) markers.set(key, { x: point[0], y: point[1], items: [] });
    markers.get(key).items.push(item);
  }
  return [...markers.values()];
}

function markEvents(events) {
  return venueStops.flatMap((stop) => {
    const [x, y, venue] = places[stop];
    const items = events.filter((event) => event.venue === venue);
    if (!items.length) return [];
    const impact = items.some((event) => event.impact === "high") ? "high"
      : items.some((event) => event.impact === "medium") ? "medium" : "low";
    return [{ x, y, items, venue, tone: eventTone[impact] }];
  });
}

const hoverPointer = matchMedia("(hover: hover) and (pointer: fine)");

function mapHazards(hazards) {
  const areas = new Map();
  for (const hazard of hazards) {
    const locations = mapPlaces(hazard.area);
    let bounds;
    if (/\b(?:central puget sound|puget sound and hood canal)\b/i.test(hazard.area)) {
      bounds = [246, 209, 92, 60];
    } else if (/\bpuget sound\b/i.test(hazard.area)) {
      bounds = [248, 207, 102, 157];
    } else if (locations.length) {
      const xs = locations.map((place) => places[place][0]);
      const ys = locations.map((place) => places[place][1]);
      bounds = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2,
        (Math.max(...xs) - Math.min(...xs)) / 2 + 25, (Math.max(...ys) - Math.min(...ys)) / 2 + 20];
    }
    if (!bounds) continue;
    const key = bounds.join(",");
    if (!areas.has(key)) areas.set(key, { hazard, bounds });
    if (areas.size === 3) break;
  }
  return [...areas.values()];
}

export function SoundMapView({ trip, stops, incidents, hazards = [], events = [], plan, route: routeField, citation, label }) {
  const id = useId();
  const [visitedPlan, setVisitedPlan] = useState(false);
  const [drawAlternate, setDrawAlternate] = useState(false);
  const showingPlan = !!plan && routeField.value === "plan";
  const [hovered, setHovered] = useState(null);
  const [selected, setSelected] = useState(null);
  const active = selected ?? hovered;
  const chosen = stops.map((stop) => mapPlaces(stop)[0]);
  const route = chosen.every(Boolean) ? chosen.filter((stop, i) => stop !== chosen[i - 1]) : [];
  const primary = routePath(route);
  const detour = plan ? alternateStops(plan.route) : [];
  const overlaps = route.join() === detour.join() || route.join() === [...detour].reverse().join();
  const alternate = overlaps && route.length === 2
    ? parallelCrossing(detour)
    : routePath(detour);
  const incidentMarkers = markIncidents(incidents);
  const eventMarkers = markEvents(events);
  const hazardAreas = mapHazards(hazards);
  const count = incidentMarkers.reduce((sum, marker) => sum + marker.items.length, 0);
  const tone = (items) => items.some(({ severity }) => severity === "major") ? "cancel"
    : items.some(({ severity }) => severity === "minor") ? "warn" : "info";

  return h("section", { className: "generated-panel sound-map", "data-plan": showingPlan },
    h("header", { className: "sound-map-heading" },
      h("h4", null, "Puget Sound"),
      h("span", { className: "mono" }, "Schematic map")),
    plan && h("fieldset", { className: "sound-map-switch" },
      h("legend", { className: "sr-only" }, "Crossing"),
      [["primary", "My route"], ["plan", "Plan B"]].map(([value, title]) =>
        h("label", { key: value }, h("input", {
          type: "radio", name: id + "-crossing", value, checked: showingPlan === (value === "plan"),
          onChange: (event) => {
            setDrawAlternate(value === "plan" && !visitedPlan && !event.target.matches(":focus-visible"));
            if (value === "plan") setVisitedPlan(true);
            routeField.setValue(value);
          },
        }), h("span", null, title)))),
    h("div", {
      className: "sound-map-stage",
      onKeyDown: (event) => {
        if (event.key === "Escape" && active !== null) {
          document.getElementById(`${id}-marker-${active}`)?.focus();
          setHovered(null);
          setSelected(null);
        }
      },
    },
      h("svg", { viewBox: "0 0 480 398", role: "img", "aria-label": "Puget Sound and Lake Washington route schematic" },
        h("defs", null,
          h("pattern", { id: id + "-grid", width: 24, height: 24, patternUnits: "userSpaceOnUse" },
            h("path", { d: "M24 0H0V24", stroke: "#83bfd4", strokeOpacity: .19, fill: "none" })),
          h("linearGradient", { id: id + "-land", x2: ".85", y2: "1" },
            h("stop", { stopColor: "#2a3049" }), h("stop", { offset: 1, stopColor: "#192b40" })),
          h("radialGradient", { id: id + "-water", cx: ".51", cy: ".56", r: ".72" },
            h("stop", { stopColor: "#16445b" }), h("stop", { offset: 1, stopColor: "#0c1c30" })),
          showingPlan && drawAlternate && alternate && h("mask", { id: id + "-alternate", maskUnits: "userSpaceOnUse",
            x: 0, y: 0, width: 480, height: 398 },
            h("path", { d: alternate, pathLength: 1, className: "sound-map-reveal",
              fill: "none", stroke: "white", strokeWidth: 12, strokeLinecap: "round" }))),
        h("rect", { width: 480, height: 398, fill: `url(#${id}-water)` }),
        h("g", { fill: `url(#${id}-land)`, stroke: "#6c9ab1", strokeWidth: 1.1 },
          coastlines.map((d) => h("path", { key: d, d }))),
        h("path", { d: lake, fill: `url(#${id}-water)`, stroke: "#6c9ab1", strokeWidth: 1.1 }),
        h("rect", { width: 480, height: 398, fill: `url(#${id}-grid)` }),
        hazardAreas.map(({ hazard, bounds: [cx, cy, rx, ry] }) =>
          h("ellipse", { key: `${cx},${cy},${rx},${ry}`, cx, cy, rx, ry,
            className: `sound-map-hazard hazard-${hazard.severity}` },
            h("title", null, `${hazard.title} · ${hazard.area} (approximate)`))),
        h("g", { className: "sound-map-crossings" },
          crossings.map((line) => h("path", { key: line[0] + line[1], d: routePath(line) }))),
        h("g", { className: "sound-map-compass", transform: "translate(442 42)" },
          h("circle", { r: 16 }), h("path", { d: "M0-10 5 7 0 4-5 7Z" }), h("text", { y: -23 }, "N")),
        h("g", { className: "sound-map-water-labels" },
          h("text", { x: 231, y: 94 }, "PUGET SOUND"),
          h("text", { x: 101, y: 321 }, "KITSAP"),
          h("text", { x: 395, y: 323 }, "LAKE"),
          h("text", { x: 395, y: 337 }, "WASHINGTON")),
        primary && h("path", { className: "sound-map-primary", d: primary, pathLength: 1 }),
        primary && h("g", { className: "sound-map-ferry", "aria-hidden": true,
          style: { offsetPath: `path("${primary}")` } },
          h("path", { d: "M-6 3.2-6-3.2H3L7 0 3 3.2Z" })),
        showingPlan && alternate && h("path", { className: "sound-map-alternate", d: alternate,
          mask: drawAlternate ? `url(#${id}-alternate)` : undefined }),
        h("g", { className: "sound-map-places" }, Object.entries(mapLabels).map(([stop, [x, y, anchor]]) =>
          h("g", { key: stop },
            h("circle", { cx: places[stop][0], cy: places[stop][1], r: route.includes(stop) ? 4 : 2.5,
              "data-route": route.includes(stop) }),
            h("text", { x, y, textAnchor: anchor }, places[stop][2])))),
        h("g", { className: "sound-map-places" }, route.filter((stop) => !mapLabels[stop]).map((stop) =>
          h("circle", { key: stop, cx: places[stop][0], cy: places[stop][1], r: 4, "data-route": true })))),
      [...incidentMarkers, ...eventMarkers].map(({ x, y, items, venue, tone: eventColor }, index) => h("div", {
        key: venue ?? `${x},${y}`,
        className: `sound-map-marker tone-${eventColor ?? tone(items)}${venue ? " sound-map-event" : ""}`,
        style: { left: `${x / 4.8}%`, top: `${y / 3.98}%` },
        onMouseEnter: () => { if (hoverPointer.matches) setHovered(index); },
        onMouseLeave: () => setHovered(null),
        onBlur: (event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setHovered(null);
            setSelected((current) => current === index ? null : current);
          }
        },
      },
        h("button", {
          type: "button", id: `${id}-marker-${index}`, "aria-expanded": active === index,
          "aria-controls": `${id}-marker-details-${index}`,
          "aria-label": venue ? `Events at ${venue}` : items.length === 1 ? label(items[0].title, 130)
            : `${items.length} incidents at ${label(items[0].where, 130)}`,
          onClick: () => {
            setHovered(null);
            setSelected((current) => current === index ? null : index);
          },
        }, h("span", { "aria-hidden": true }, venue ? venueIcon(h, venue) : items.length > 1 ? items.length : "")),
        h("div", { className: "sound-map-tooltip", id: `${id}-marker-details-${index}`, hidden: active !== index,
          style: { "--tooltip-shift": x < 200 ? "0%" : x > 280 ? "-100%" : "-50%" },
          "data-tooltip-above": y > 220 },
          venue && h("div", null, venue),
          items.map((item) => h("div", { key: venue ? JSON.stringify([item.name, item.start]) : item.index },
            h("strong", null, label(venue ? item.name : item.title, 130)),
            citation(item.source_url, "Source ↗"))))))),
    h("div", { className: "sound-map-footer" },
      h("p", { className: "sound-map-trip" }, label(showingPlan ? plan.route : primary ? stops.join(" → ") : trip || "Trip endpoints unavailable")),
      showingPlan && h("div", { className: "sound-map-directions" },
        h("p", null, label(plan.steps[0], 230)),
        citation(plan.citations[0], "Plan B source ↗")),
      h("div", { className: "sound-map-legend" },
        primary ? h("span", { className: "legend-primary" }, "Your route") : h("span", null, "Route unavailable"),
        showingPlan && (alternate ? h("span", { className: "legend-alternate" }, "Plan B")
          : h("span", null, "Plan B directions only")),
        hazardAreas.length > 0 && h("span", { className: "legend-hazard" }, "Approximate hazard area"),
        eventMarkers.length > 0 && h("span", { className: "legend-event" }, "Event venue"),
        count > 0 && h("span", { className: "legend-incident" }, `${count} mapped ${count === 1 ? "incident" : "incidents"}`))));
}

function parallelCrossing([start, end]) {
  const [x1, y1] = places[start];
  const [x2, y2] = places[end];
  const length = Math.hypot(x2 - x1, y2 - y1);
  const bendX = (x1 + x2) / 2 + 15 * (y1 - y2) / length;
  const bendY = (y1 + y2) / 2 + 15 * (x2 - x1) / length;
  return `M${x1} ${y1}Q${bendX} ${bendY} ${x2} ${y2}`;
}
