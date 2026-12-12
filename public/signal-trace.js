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
  const writer = document.getElementById("signal-writer");
  const tavily = document.getElementById("signal-tavily");
  const status = document.getElementById("signal-status");
  const capabilityBadges = document.getElementById("signal-capabilities");
  const stages = Array.from(paths.querySelectorAll("[data-signal-stage]"), (track) => ({
    track,
    pulse: paths.querySelector(`#signal-pulse-${track.dataset.signalStage} animateTransform`),
  }));
  const [fromSources, fromTavily, toBrief] = stages;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const sources = new Map();
  const capabilities = new Set();

  function fire({ track, pulse }, delay = 0) {
    track.setAttribute("data-reached", "");
    if (!motion.matches) pulse?.beginElementAt?.(delay);
  }

  function finishBeam(demo) {
    writer.textContent = demo ? "Demo" : "Claude";
    if (!toBrief.track.hasAttribute("data-reached")) fire(toBrief);
  }

  function labelWriter(demo) {
    nodeLabel.textContent = demo ? "Preparing your demo brief" : "Claude is writing your brief";
  }

  function reset(sample, demo) {
    sources.clear();
    for (const { track } of stages) track.removeAttribute("data-reached");
    log.replaceChildren();
    capabilities.clear();
    tavily.hidden = true;
    node.removeAttribute("data-complete");
    node.closest(".signal-scope").hidden = sample;
    capabilityBadges.replaceChildren();
    status.closest(".signal-trace").hidden = sample;
    labelWriter(demo);
    writer.textContent = demo ? "Demo" : "Claude";
    status.textContent = "Waiting for tool activity…";
  }

  function record(step) {
    const capability = { "tavily.search": "Search", "tavily.extract": "Extract" }[step.tool];
    if (capability) {
      capabilities.add(capability);
      addTavilyBadge(capabilityBadges, capability, step.simulated);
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
    if (capability) {
      fire(fromSources);
      fire(fromTavily, .14);
    } else if (step.tool === "claude tool_use" && step.context === "submit_brief") {
      finishBeam(step.simulated);
    }
    log.append(card);
    log.scrollLeft = log.scrollWidth;
  }

  function complete(demo) {
    finishBeam(demo);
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
    const more = summary.closest("#brief-details");
    for (const { id, source, rect, left } of transfers) {
      const target = targets.get(id)?.get(source.url);
      if (!target) continue;
      const destination = !more.open ? more.querySelector("summary")
        : summary.parentElement.open ? target : summary;
      const end = destination.getBoundingClientRect();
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
