const eventDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric",
});
const eventTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});

const stadium = "M3 10c0-2 4-4 9-4s9 2 9 4-4 4-9 4-9-2-9-4Zm0 0v5c0 2 4 4 9 4s9-2 9-4v-5M8 14v4m8-4v4";
const venueIcons = {
  "Lumen Field": stadium,
  "Husky Stadium": stadium,
  "Climate Pledge Arena": "M3 11 12 5l9 6M5 11h14v8H5zM10 19v-5h4v5",
  "T-Mobile Park": "m12 3 9 9-9 9-9-9ZM8 13l4-4 4 4m-5 3h2",
};

export const eventTone = { high: "cancel", medium: "warn", low: "info" };

export function venueIcon(h, venue) {
  return h("svg", { className: "venue-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
    h("path", { d: venueIcons[venue] || stadium }));
}

export function eventCard(h, events, citation, heading = "h2") {
  if (!events?.length) return null;
  return h("section", { className: "trip-events" },
    h(heading, null, "Events"),
    h("ul", { className: "event-list", role: "list" }, events.map((event) => {
      const start = new Date(event.start);
      const end = new Date(event.est_end);
      const startDay = eventDate.format(start);
      const endDay = eventDate.format(end);
      return h("li", { key: JSON.stringify([event.venue, event.start, event.name]), className: "event-row" },
        h("div", { className: "event-venue" }, venueIcon(h, event.venue), event.venue,
          h("span", { className: "event-chip tone-" + eventTone[event.impact] }, event.impact + " impact")),
        h("strong", null, event.name),
        h("p", { className: "event-time" },
          h("time", { dateTime: event.start }, `${startDay}, ${eventTime.format(start)}`), " · Est. end ",
          h("time", { dateTime: event.est_end }, endDay === startDay ? eventTime.format(end)
            : `${endDay}, ${eventTime.format(end)}`)),
        h("p", { className: "event-advice" }, event.advice),
        citation(event.source_url, "Event source", `Source for ${event.name}`));
    })));
}
