const minute = 60_000;
export const firstOffset = -120;
export const lastOffset = 240;
export const offsetStep = 15;

const pacific = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", weekday: "short", hour: "numeric",
  minute: "2-digit", timeZoneName: "short",
});
const wallClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const clock = "(?:(1[0-2]|0?[1-9])(?::([0-5]\\d))?\\s*([ap])\\.?\\s*m\\.?|([01]?\\d|2[0-3]):([0-5]\\d))";
const zone = "(?:\\s+(?:PT|PST|PDT))?";

export const statusLabels = ["clear", "watch", "disrupted"];
export const departureLabel = (time) => pacific.format(time);

function timestamp(value) {
  return typeof value === "string" && /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
    ? Date.parse(value) : NaN;
}

function clockTime(value, base) {
  const match = typeof value === "string" && value.trim().match(new RegExp(`^${clock}${zone}$`, "i"));
  if (!match) return NaN;
  const [, hour, mins, meridian, hour24, mins24] = match;
  const target = meridian
    ? (Number(hour) % 12 + (meridian.toLowerCase() === "p" ? 12 : 0)) * 60 + Number(mins ?? 0)
    : Number(hour24) * 60 + Number(mins24);
  const minutesAt = (time) => {
    const [h, m] = wallClock.format(time).split(":").map(Number);
    return h * 60 + m;
  };
  const nearestDelta = (from) => (target - minutesAt(from) + 2160) % 1440 - 720;
  const candidate = Math.floor(base / minute) * minute + nearestDelta(base) * minute;
  const adjusted = candidate + nearestDelta(candidate) * minute;
  return minutesAt(adjusted) === target ? adjusted : NaN;
}

function timing(value, base) {
  const iso = timestamp(value);
  return Number.isFinite(iso) ? iso : clockTime(value, base);
}

function incidentWindow(item, tag, base) {
  const start = timestamp(item.starts_at);
  const end = timestamp(item.ends_at);
  if (start >= end) return null;
  if (tag === "CANCELLED" && !Number.isFinite(end)) {
    const clock = timing(item.when, base);
    const exact = Number.isFinite(start) && Number.isFinite(clock) ? start : clock;
    if (Number.isFinite(exact)) return { start: exact, end: exact + minute };
  }
  if (Number.isFinite(start) || Number.isFinite(end)) return { start, end };
  const text = (item.when ?? "").trim();
  const bound = text.match(/^(until|from|starting)\s+(.+)$/i);
  if (bound) {
    const time = timing(bound[2], base);
    if (Number.isFinite(time)) return bound[1].toLowerCase() === "until" ? { end: time } : { start: time };
  }
  const range = text.match(new RegExp(`^(?:from\\s+)?(${clock}${zone})\\s*(?:–|—|-|to)\\s*(${clock}${zone})$`, "i"));
  if (range) {
    const start = clockTime(range[1], base), end = clockTime(range[7], base);
    if (start < end) return { start, end };
  }
  return null;
}

function overlaps({ start, end }, time) {
  return (!Number.isFinite(start) || start <= time) && (!Number.isFinite(end) || time < end);
}

function weatherRisk(point) {
  const { gust_mph: gust, wind_mph: wind, precip_pct: precip, summary = "" } = point;
  return (gust ?? 0) >= 35 || (wind ?? 0) >= 25 || (precip ?? 0) >= 80
    || /\b(?:freezing|ice|snow|sleet|fog|thunderstorms?)\b/i.test(summary) ? 1 : 0;
}

export function createDepartureScenarios(brief, entries) {
  const base = timestamp(brief.departure);
  const originalRisk = Math.max(0, statusLabels.indexOf(brief.status));
  const originalWeather = brief.weather ?? [];
  const hazards = brief.hazards ?? [];
  const originalEvents = brief.events ?? [];
  const original = {
    time: base, status: statusLabels[originalRisk], entries, weather: originalWeather, hazards, events: originalEvents,
    departureIsNight: brief.departure_is_night,
    recommendPlan: !!brief.plan_b && originalRisk > 0,
  };
  if (!Number.isFinite(base)) return { scenarios: new Map([[0, original]]), best: 0 };

  const daylight = (brief.daylight ?? []).map(([start, end]) => [timestamp(start), timestamp(end)])
    .filter(([start, end]) => start < end);
  const incidents = entries.filter(({ item, tag }) =>
    tag !== "RESOLVED" && (item.affects_user || item.on_route === true)).map((entry) => ({
    entry, window: incidentWindow(entry.item, entry.tag, base),
    risk: entry.tag === "CANCELLED" || entry.item.severity === "major" ? 2
      : Number(entry.item.severity !== "info"),
  }));
  const events = originalEvents.filter((event) => event && event.affects_user !== false
    && event.on_route !== false && event.impact !== "low")
    .map((event) => ({
      start: timing(event.start, base), end: timing(event.est_end, base), event,
    }))
    .filter(({ start, end }) => Number.isFinite(start) && start < end);
  const hourlyWeather = brief.weather_hourly ?? [];
  const hourly = [...hourlyWeather, ...originalWeather.filter((point) =>
    !hourlyWeather.some((hour) => hour.label === point.label && hour.time === point.time))]
    .map((point) => {
      const start = timestamp(point.time);
      const end = timestamp(point.end_time);
      return { point, start, end: Number.isFinite(end) ? end : start + 60 * minute };
    }).filter(({ start }) => Number.isFinite(start));
  const deadline = timing(brief.plan_b?.leave_by, base);
  const estimate = (time) => {
    const active = incidents.filter(({ entry, window }) => window ? overlaps(window, time) : entry.item.affects_user);
    const forecasts = new Map();
    for (const period of hourly) {
      if (overlaps(period, time)) forecasts.set(period.point.label, period.point);
    }
    const weather = [...forecasts.values()];
    const activeHazards = hazards.filter((hazard) => overlaps({
      start: timestamp(hazard.starts_at), end: timestamp(hazard.until),
    }, time));
    const activeEvents = events.filter((window) => overlaps(window, time)).map(({ event }) => event);
    const possibleWeather = originalWeather.filter((point) => !forecasts.has(point.label));
    const risk = Math.max(0, ...active.map((incident) => incident.risk),
      ...[...weather, ...possibleWeather].map(weatherRisk),
      activeHazards.length || activeEvents.length ? 1 : 0);
    return { active, weather, hazards: activeHazards, events: activeEvents, risk };
  };

  const baseline = estimate(base);
  // Preserve any part of the checked verdict that the timed evidence cannot explain.
  const eventWatch = originalRisk === 1 && brief.headline?.startsWith("Expect event crowds near ")
    && events.some(({ event }) => event.impact === "high");
  const floor = originalRisk > baseline.risk && !eventWatch ? originalRisk : 0;
  original.recommendPlan &&= !Number.isFinite(deadline) || base <= deadline;
  const scenarios = new Map([[0, original]]);
  for (let offset = firstOffset; offset <= lastOffset; offset += offsetStep) {
    if (offset === 0) continue;
    const time = base + offset * minute;
    const { active, weather, hazards, events, risk } = estimate(time);
    const score = Math.max(floor, risk);
    scenarios.set(offset, {
      time, status: statusLabels[score],
      entries: active.map(({ entry }) => ({
        ...entry, item: { ...entry.item, affects_user: true },
      })),
      weather, hazards, events,
      departureIsNight: daylight.length
        ? !daylight.some(([start, end]) => start <= time && time < end)
        : original.departureIsNight,
      recommendPlan: !!brief.plan_b && score > 0 && (!Number.isFinite(deadline) || time <= deadline),
    });
  }
  const checked = timestamp(brief.checked_time);
  const candidates = [...scenarios].filter(([, scenario]) => !Number.isFinite(checked) || scenario.time >= checked);
  const [best] = candidates.sort(([a, first], [b, second]) =>
    statusLabels.indexOf(first.status) - statusLabels.indexOf(second.status)
    || Math.abs(a) - Math.abs(b) || b - a)[0] ?? [0];
  return { scenarios, best };
}
