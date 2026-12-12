const filename = "rainier-brief.png";

function drawCard({ route, status, time, advice, plan, weather, tone }) {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  const styles = getComputedStyle(document.documentElement);
  const token = (name) => styles.getPropertyValue(name).trim();
  const surface = token("--surface");
  const ink = token("--ink");
  const muted = token("--muted");
  const accent = token("--route-light");
  const raised = token("--palette-raised");
  const panel = token("--palette-panel");
  const control = token("--palette-control");
  const displayFont = token("--font-display");
  const uiFont = token("--font-ui");
  const monoFont = token("--font-mono");
  ctx.textBaseline = "middle";

  function box(x, y, width, height, fill, radius = 0) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    if (radius) ctx.roundRect(x, y, width, height, radius);
    else ctx.rect(x, y, width, height);
    ctx.fill();
  }

  function text(value, x, y, size, fill, family = uiFont, weight = 600) {
    ctx.fillStyle = fill;
    ctx.font = `${weight} ${size}px ${family}`;
    ctx.fillText(value, x, y);
  }

  function wrapped(value, x, y, size, fill, limit, family = uiFont, weight = 600) {
    const width = 864;
    ctx.font = `${weight} ${size}px ${family}`;
    const lines = [""];
    let consumed = 0;
    const content = value.replace(/\s+/g, " ").trim();
    for (const word of content.split(" ")) {
      const current = lines.length - 1;
      const joined = lines[current] ? `${lines[current]} ${word}` : word;
      if (ctx.measureText(joined).width <= width) {
        lines[current] = joined;
        consumed += word.length + 1;
      } else if (lines.length < limit && ctx.measureText(word).width <= width) {
        lines.push(word);
        consumed += word.length + 1;
      } else {
        if (!lines[current]) lines[current] = word.slice(0, Math.floor(width / size));
        break;
      }
    }
    if (consumed < content.length) {
      const last = lines.length - 1;
      while (ctx.measureText(lines[last] + "…").width > width) lines[last] = lines[last].slice(0, -1);
      lines[last] += "…";
    }
    lines.forEach((line, i) => text(line, x, y + i * size * 1.15, size, fill, family, weight));
  }

  box(0, 0, 1080, 1350, surface);
  box(48, 48, 984, 1254, panel, 24);
  box(66, 66, 948, 1218, control, 16);
  box(88, 88, 904, 72, accent, 8);
  text("RAINIER  /  DEPARTURE BOARD", 108, 124, 31, surface, monoFont, 700);
  wrapped(route, 108, 216, 45, ink, 3, displayFont, 700);

  const letters = Array.from(status.toUpperCase());
  letters.forEach((letter, i) => {
    const x = 108 + i * 66;
    box(x, 365, 60, 80, surface, 6);
    box(x + 2, 367, 56, 38, raised, 4);
    box(x + 2, 407, 56, 36, panel, 4);
    text(letter, x + 15, 407, 49, token(`--${tone}`), monoFont, 700);
    box(x + 2, 405, 56, 2, surface);
  });
  text(time ? `DEPARTURE · ${time.toUpperCase()}` : "TRIP BRIEF", 108, 489, 27, muted, monoFont, 700);

  const sections = [
    ["LEAVE-BY ADVICE", advice],
    ["PLAN B", plan || "No alternate route in this brief."],
    ["DEPARTURE WEATHER", weather || "Forecast unavailable for this departure."],
  ];
  sections.forEach(([label, value], i) => {
    const y = 542 + i * 211;
    box(88, y, 904, 197, panel, 8);
    text(label, 108, y + 34, 26, accent, displayFont, 700);
    wrapped(value, 108, y + 85, 32, ink, 3);
  });
  text("via Rainier", 108, 1235, 29, muted);

  const png = atob(canvas.toDataURL("image/png").split(",")[1]);
  return new File([Uint8Array.from(png, (byte) => byte.charCodeAt(0))], filename, { type: "image/png" });
}

export async function shareBriefCard(card) {
  const file = drawCard(card);
  const text = `Running late? Rainier says: ${card.status} for ${card.route.slice(0, 100)}${card.time ? ` · ${card.time}` : ""}.`;
  if (typeof navigator.share === "function" &&
      (typeof navigator.canShare !== "function" || navigator.canShare({ files: [file] }))) {
    try {
      await navigator.share({ files: [file], text });
      return "shared";
    } catch (error) {
      if (error.name === "AbortError") return "canceled";
    }
  }

  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return "downloaded";
}
