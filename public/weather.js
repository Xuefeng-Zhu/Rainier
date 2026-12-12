import { eventCard } from "./events.js";

const dateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", weekday: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});

function weatherIcon(h, { summary, gust_mph: gust, wind_mph: wind }) {
  const rain = /rain|drizzle|shower|storm/i.test(summary);
  const windy = /wind|breezy/i.test(summary) || (gust ?? wind) >= 25;
  const snow = /snow|sleet|flurr/i.test(summary);
  const clear = /sunny|clear/i.test(summary) && !/mostly cloudy/i.test(summary);
  return h("svg", { className: "weather-icon", viewBox: "0 0 48 48", "aria-hidden": "true" },
    clear && !rain && !snow
      ? h("path", { d: "M32 20a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM24 7v3m0 20v3M11 20h3m20 0h3M15 11l2 2m14 14 2 2m0-18-2 2M17 27l-2 2" })
      : h("path", { d: "M10 26a6 6 0 0 1 0-12 9 9 0 0 1 17-3 7 7 0 1 1 6 15H10Z" }),
    rain && h("path", { className: "weather-rain", d: "m13 30-3 6m11-6-3 6m11-6-3 6" }),
    snow && h("path", { d: "M12 32h.1m8 3h.1m7-3h.1m-12 6h.1m9 2h.1" }),
    windy && h("path", { className: "weather-wind", d: "M26 30h13a3 3 0 1 0-3-3M22 35h18a2.5 2.5 0 1 1-2.5 2.5M20 40h12" }));
}

export function weatherStrip(h, weather, citation, heading = "h2") {
  if (!weather?.length) return null;
  return h("section", { className: "weather-strip" },
    h(heading, null, "Departure weather"),
    h("ul", { className: "weather-points" }, weather.map((point) =>
      h("li", { key: point.label, className: "weather-point" },
        h("div", { className: "weather-point-header" },
          h("strong", null, point.label), h("time", { dateTime: point.time }, dateTime.format(new Date(point.time)))),
        h("div", { className: "weather-reading" }, weatherIcon(h, point),
          h("span", { className: "weather-temp" }, `${point.temp_f}°F`),
          h("span", { className: "weather-summary" }, point.summary)),
        h("div", { className: "weather-meta" },
          point.wind_mph != null && h("span", null, `Wind ${point.wind_mph} mph`),
          point.gust_mph != null && h("span", null, `Gusts ${point.gust_mph} mph`),
          point.precip_pct != null && h("span", null, `${point.precip_pct}% precip.`)),
        citation(point.source_url, "NWS forecast", `NWS forecast for ${point.label}`)))));
}

export function hazardCard(h, hazards, citation, heading = "h2") {
  if (!hazards?.length) return null;
  return h("section", { className: "weather-hazards" },
    h(heading, null, "Trip hazards"),
    h("ul", { className: "hazard-list" }, hazards.map((hazard) =>
      h("li", { key: hazard.source_url + hazard.title, className: `hazard-row hazard-${hazard.severity}` },
        h("div", { className: "hazard-title" },
          h("strong", null, hazard.title), h("span", { className: "hazard-chip" }, hazard.severity)),
        h("p", { className: "hazard-area" }, hazard.area,
          hazard.until && h("span", null, "Until ", h("time", { dateTime: hazard.until }, dateTime.format(new Date(hazard.until))))),
        h("p", null, hazard.impact),
        citation(hazard.source_url, "Advisory source", `Source for ${hazard.title}`)))));
}

const svgTags = new Set(["svg", "path"]);

function dom(tag, props, ...children) {
  const node = svgTags.has(tag) ? document.createElementNS("http://www.w3.org/2000/svg", tag)
    : document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (key !== "key") node.setAttribute(({ className: "class", dateTime: "datetime" })[key] ?? key, value);
  }
  node.append(...children.flat().filter((child) => child != null && child !== false));
  return node;
}

export function renderConditions(container, brief, sourceLink) {
  const citation = (url, text, title) => {
    const link = sourceLink(url, text);
    link.setAttribute("aria-label", title);
    return link;
  };
  // Departure weather lives in the Explore your route (departure comparison) card.
  const sections = [eventCard(dom, brief.events, citation), hazardCard(dom, brief.hazards, citation)].filter(Boolean);
  container.replaceChildren(...sections);
  container.hidden = !sections.length;
}
