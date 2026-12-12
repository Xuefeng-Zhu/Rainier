import { mapPlaces, places } from "./sound-geometry.js";

export function addTavilyBadge(container, name, simulated) {
  const label = simulated ? `${name} (demo)` : name;
  if ([...container.children].some((badge) => badge.textContent === label)) return;
  const badge = document.createElement("span");
  badge.className = "badge";
  badge.textContent = label;
  container.append(badge);
}

export async function readTripResponse(response, onProgress) {
  if (!response.ok) throw new Error("Try again in a moment.", { cause: response });
  if (!response.headers.get("Content-Type")?.includes("text/event-stream")) return response.json();

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("The trip check ended before the brief arrived. Try again.");
      buffer += value;
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const type = frame.match(/^event: (.+)$/m)?.[1];
        const data = frame.match(/^data: (.+)$/m)?.[1];
        if (!data) continue;
        const payload = JSON.parse(data);
        if (type === "progress") onProgress(payload);
        if (type === "result") return payload;
        if (type === "error") throw new Error(payload.detail, { cause: { status: payload.status } });
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function createSignalTrace(element, safeUrl) {
  const log = document.getElementById("signal-log");
  const paths = document.getElementById("signal-paths");
  const node = document.getElementById("signal-node");
  const nodeLabel = document.getElementById("signal-node-label");
  const tavily = document.getElementById("signal-tavily");
  const status = document.getElementById("signal-status");
  const ferry = document.getElementById("sailing-ferry");
  const sources = new Map();
  const capabilities = new Set();
  let route = [];

  function labelWriter(demo) {
    nodeLabel.textContent = demo ? "Preparing your demo brief" : "Claude is writing your brief";
  }

  function reset(trip, sample, demo) {
    route = mapPlaces(trip);
    sources.clear();
    paths.replaceChildren();
    log.replaceChildren();
    capabilities.clear();
    tavily.hidden = true;
    node.removeAttribute("data-complete");
    node.closest(".signal-scope").hidden = sample;
    status.closest(".signal-trace").hidden = sample;
    labelWriter(demo);
    status.textContent = "Waiting for tool activity…";
  }

  function record(step) {
    const capability = { "tavily.search": "Search", "tavily.extract": "Extract" }[step.tool];
    if (capability) {
      capabilities.add(capability);
      const label = `Tavily ${[...capabilities].join(" and ")}${step.simulated ? " (demo)" : ""}`;
      tavily.setAttribute("aria-label", label);
      tavily.title = label;
      tavily.hidden = false;
    }
    const sample = step.simulated ? "Demo · " : "";
    const label = sample + step.tool;
    const candidates = step.sources.flatMap((source) => {
      const url = safeUrl(source.url);
      return url ? [{ ...source, url, domain: new URL(url).hostname.replace(/^www\./, "") }] : [];
    });
    const card = element("li", "signal-card");
    const source = candidates[0];
    const detail = source?.title || (step.tool.startsWith("tavily") ? step.context + " · No sources returned" : step.context);
    card.title = detail;
    card.append(
      element("span", "signal-letter", (source?.domain[0] || (step.simulated ? "D" : "C")).toUpperCase()),
      element("strong", "", source ? `${label} · ${source.domain}` : label),
      element("span", "", detail),
    );
    for (const [index, candidate] of candidates.entries()) {
      if (!candidate.source_id) continue;
      const rows = sources.get(candidate.source_id) || new Map();
      rows.set(candidate.url, { ...candidate, card: index === 0 ? card : rows.get(candidate.url)?.card });
      sources.set(candidate.source_id, rows);
    }

    labelWriter(step.simulated);
    status.textContent = `${label} · ${step.context}`;
    const bounds = paths.getBoundingClientRect();
    const target = node.getBoundingClientRect();
    const boat = ferry.getBoundingClientRect();
    const stops = mapPlaces(detail + " " + step.context);
    if (!stops.length && source && !source.domain.startsWith("wsdot.com")) stops.push(...route);
    const [mapX, mapY] = places[stops[0]] || [];
    const x = mapX ? bounds.width * (.18 + .54 * mapX / 480) : boat.x + boat.width / 2 - bounds.x;
    const y = mapY ? bounds.height * (.46 + .35 * mapY / 398) : boat.y + boat.height / 2 - bounds.y;
    const slot = paths.childElementCount % 5;
    const startY = y + slot * 3;
    const dx = target.x + target.width / 2 - bounds.x - x;
    const dy = target.y + target.height / 2 - bounds.y - startY;
    const beam = element("div", "signal-beam");
    beam.style.left = `${x}px`;
    beam.style.top = `${startY}px`;
    beam.style.width = `${Math.hypot(dx, dy)}px`;
    beam.style.setProperty("--signal-angle", `${Math.atan2(dy, dx)}rad`);
    beam.style.setProperty("--signal-delay", `${slot * 38}ms`);
    paths.append(beam);
    beam.addEventListener("animationend", () => beam.remove(), { once: true });
    log.append(card);
    log.scrollLeft = log.scrollWidth;
  }

  function complete() {
    node.dataset.complete = "";
    nodeLabel.textContent = "Your brief is ready";
  }

  function takeTransfers() {
    const clip = log.getBoundingClientRect();
    const transfers = [];
    for (const [id, rows] of sources) {
      for (const source of rows.values()) {
        if (!source.card) continue;
        const rect = source.card.getBoundingClientRect();
        if (rect.width && clip.width) {
          const left = Math.max(clip.left, Math.min(rect.left, clip.right - rect.width));
          transfers.push({ id, source, rect, left });
        }
      }
    }
    return transfers;
  }

  function flyToSources(transfers, targets) {
    const summary = document.querySelector("#sources summary");
    for (const { id, source, rect, left } of transfers) {
      const target = targets.get(id)?.get(source.url);
      if (!target) continue;
      const end = summary.parentElement.open ? target.getBoundingClientRect() : summary.getBoundingClientRect();
      const card = source.card.cloneNode(true);
      card.classList.add("signal-transfer");
      card.setAttribute("aria-hidden", "true");
      Object.assign(card.style, { left: `${left}px`, top: `${rect.top}px`, width: `${rect.width}px` });
      document.body.append(card);
      const x = end.left + Math.min(end.width / 2, 136) - left - rect.width / 2;
      const y = end.top + end.height / 2 - rect.top - rect.height / 2;
      const animation = card.animate([
        { transform: "translate(0, 0) scale(1)", opacity: .94 },
        { transform: `translate(${x}px, ${y}px) scale(.28)`, opacity: 0 },
      ], { duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 950 : 690, easing: "ease-in" });
      animation.finished.then(() => card.remove(), () => card.remove());
    }
  }

  return { reset, record, complete, sources, takeTransfers, flyToSources };
}
