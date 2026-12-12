import { createElement as h, useId, useState } from "https://esm.sh/react@19.2.9?target=es2022";
import { eventTone, venueIcon } from "./events.js";

const places = {
  clinton: [272, 57, "Clinton"],
  mukilteo: [343, 75, "Mukilteo"],
  kingston: [226, 126, "Kingston"],
  edmonds: [316, 122, "Edmonds"],
  bainbridge: [218, 211, "Bainbridge", "bainbridge island", "winslow"],
  bremerton: [163, 246, "Bremerton"],
  seattle: [302, 231, "Seattle", "downtown seattle", "colman dock", "coleman dock", "pier 50", "seattle ferry terminal"],
  slu: [319, 206, "", "south lake union", "slu", "westlake station", "westlake"],
  pioneer: [312, 240, "", "pioneer square", "king street station", "international district", "chinatown"],
  fauntleroy: [267, 287, "Fauntleroy", "west seattle"],
  vashon: [230, 293, "Vashon", "vashon island"],
  southworth: [193, 279, "Southworth"],
  tahlequah: [224, 354, "", "tahlequah"],
  tacoma: [225, 376, "Tacoma", "point defiance"],
  redmond: [437, 179, "Redmond", "redmond technology", "downtown redmond", "overlake"],
  bellevue: [414, 229, "Bellevue", "downtown bellevue", "bellevue downtown", "south bellevue"],
  mercer: [379, 263, "", "mercer island"],
  sr520: [373, 199, "SR 520", "520", "sr520", "sr 520 bridge", "520 bridge"],
  i90: [369, 249, "I-90", "i90", "interstate 90"],
  seatac: [307, 343, "", "seatac", "sea tac", "sea tac airport"],
  anglelake: [304, 361, "", "angle lake"],
  northgate: [327, 168, "", "northgate"],
  lynnwood: [340, 118, "", "lynnwood"],
  lumen: [315, 249, "Lumen Field"],
  tmobile: [326, 278, "T-Mobile Park"],
  climatepledge: [294, 205, "Climate Pledge Arena"],
  husky: [347, 178, "Husky Stadium"],
};

const venueStops = ["lumen", "tmobile", "climatepledge", "husky"];

const crossings = [
  ["clinton", "mukilteo"], ["kingston", "edmonds"], ["bainbridge", "seattle"],
  ["bremerton", "seattle"], ["southworth", "vashon", "fauntleroy"], ["tahlequah", "tacoma"],
  ["slu", "sr520", "redmond"], ["pioneer", "i90", "mercer", "bellevue"],
];
const coastlines = [
  "M0 11H128L130 35 147 50 153 66 138 81 113 85 104 99 131 113 159 98 186 98 204 109 226 126 220 141 200 142 188 156 197 172 181 192 165 194 148 218 156 237 163 246 134 253 120 243 100 244 89 261 128 268 157 268 179 271 193 279 183 295 170 307 184 329 169 352 174 367 190 379 193 398H0Z",
  "M191 0H278L284 24 282 42 272 57 257 61 245 46 246 31 224 27 217 15Z",
  "M372 0H480V398H208L213 386 225 376 243 365 254 358 268 358 271 338 284 325 282 305 267 287 269 266 283 250 291 249 291 238 302 231 299 217 287 210 290 198 302 187 305 169 315 152 313 136 316 122 332 102 335 88 343 75 348 55 363 45 361 25Z",
  "M201 169 215 166 227 179 221 193 226 204 218 211 202 219 195 208 200 199 193 188Z",
  "M227 281 236 284 230 293 236 307 229 322 235 335 227 345 224 354 215 349 215 335 207 318 214 304 213 292Z",
];
const lake = "M367 143 378 148 383 168 380 189 387 208 385 226 394 243 389 257 392 273 382 292 371 310 364 295 368 278 361 266 365 249 359 229 365 211 360 194 367 182 363 168Z";
const mapLabels = {
  clinton: [260, 54, "end"], mukilteo: [355, 74], kingston: [213, 121, "end"],
  edmonds: [328, 121], bainbridge: [223, 189], bremerton: [152, 233, "end"],
  seattle: [317, 225], fauntleroy: [278, 285], vashon: [238, 320],
  southworth: [180, 290, "end"], tacoma: [243, 379],
  redmond: [462, 167, "end"], bellevue: [422, 230],
  sr520: [375, 186, "middle"], i90: [343, 257, "middle"],
};
const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const aliases = Object.entries(places).flatMap(([id, [, , title, ...names]]) =>
  [title, ...names].filter(Boolean).map((name) => ({ id, name: normalize(name) })))
  .sort((a, b) => b.name.length - a.name.length);

function mapPlaces(text) {
  const words = ` ${normalize(text)} `;
  const matches = [];
  const seen = new Set();
  const occupied = [];
  for (const { id, name } of aliases) {
    const start = words.indexOf(` ${name} `);
    const end = start + name.length + 1;
    if (start < 0 || occupied.some(([from, to]) => start < to && from < end)) continue;
    occupied.push([start, end]);
    if (!seen.has(id)) matches.push({ id, start });
    seen.add(id);
  }
  return matches.sort((a, b) => a.start - b.start).map(({ id }) => id);
}

function routePath(stops) {
  if (stops.length < 2) return "";
  return stops.map((stop, i) => `${i ? "L" : "M"}${places[stop].slice(0, 2).join(" ")}`).join(" ");
}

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
