const scenes = {
  overcast: [],
  rain: [["streak", 78], ["drop", 24]],
  wind: [["gust", 106]],
  snow: [["flake", 88]],
  fog: [],
  clear: [["glint", 34]],
  night: [],
};
const demoScenes = new Set(["rain", "wind", "snow", "fog", "clear", "night"]);
const fadeSeconds = .72;
const wrap = (value, size) => ((value % size) + size) % size;

export function tripWeather(brief, isNight) {
  const weather = brief?.weather ?? [];
  const titles = (brief?.hazards ?? []).map(({ title }) => title).join(" ");
  const summary = weather.map((point) => point.summary).join(" ");
  if (/\b(?:wind (?:advisory|warning|watch)|gale|storm force winds?)\b/i.test(titles)
      || /\b(?:windy|strong winds?|high winds?)\b/i.test(summary)
      || weather.some(({ wind_mph: wind, gust_mph: gust }) => wind >= 25 || gust >= 35)) return "wind";
  if (/\b(?:snow|sleet|flurries|blizzard)\b/i.test(summary)) return "snow";
  if (/\b(?:rain|drizzle|showers?|thunderstorms?)\b/i.test(summary)) return "rain";
  if (/\b(?:fog|mist|haze)\b/i.test(summary)) return "fog";
  if (isNight) return "night";
  if (weather.length && weather.every(({ summary }) => /\b(?:sunny|clear)\b/i.test(summary))) return "clear";
  return "overcast";
}

const painters = {
  streak(ctx, p, width, height, time) {
    line(ctx, p, width, height, time, 110, 350, 7, 22, .48);
  },
  gust(ctx, p, width, height, time) {
    line(ctx, p, width, height, time, 470, 220, 35, 16, .49);
  },
  drop(ctx, p, width, height, time) {
    const age = wrap(p.phase + time * (.11 + p.size * .05), 1);
    const x = p.x * width;
    const y = wrap(p.y * height + 38 * age ** 4, height);
    const radius = 1.1 + 2.6 * p.size;
    ctx.globalAlpha *= Math.sin(Math.PI * age) * .72;
    ctx.fillStyle = "#14232d";
    ctx.beginPath();
    ctx.ellipse(x, y, radius, radius * 1.22, -.15, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#bed3da";
    ctx.lineWidth = .8;
    ctx.beginPath();
    ctx.ellipse(x, y, radius, radius * 1.22, -.15, .25, 3.8);
    ctx.stroke();
  },
  flake(ctx, p, width, height, time) {
    const x = wrap(p.x * width + time * 9 + 16 * Math.sin(time * 1.3 + p.phase * 6), width);
    const y = wrap(p.y * height + time * (22 + 35 * p.size), height);
    dot(ctx, x, y, .8 + 2 * p.size, "#f1f8fa", .25 + p.size * .44);
  },
  star(ctx, p, width, height, time) {
    const alpha = .56 + .22 * Math.sin(time * 1.1 + p.phase * 6);
    dot(ctx, p.x * width, (.025 + p.y * .30) * height, .8 + p.size, "#c2e7f2", alpha);
  },
  glint(ctx, p, width, height, time) {
    const phase = time * 1.8 + p.phase * 7;
    const y = (p.y * .25 + .57) * Math.min(height, width < 660 ? 490 : 550);
    const x = wrap(p.x * width + 9 * Math.sin(phase), width);
    ctx.globalAlpha *= .43 * Math.sin(phase) ** 4;
    ctx.fillStyle = p.size < .45 ? "#ffe2b8" : "#a8d6ec";
    ctx.fillRect(x, y, 3 + 14 * p.size, 1);
  },
};

function line(ctx, p, width, height, time, vx, vy, dx, dy, opacity) {
  const speed = .65 + .6 * p.size;
  const x = wrap(p.x * width + time * vx * speed, width + 48) - 24;
  const y = wrap(p.y * height + time * vy * speed, height + 48) - 24;
  ctx.globalAlpha *= opacity * speed;
  ctx.strokeStyle = "#a8d6ec";
  ctx.lineWidth = .7 + p.size * .8;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - dx * speed, y - dy * speed);
  ctx.stroke();
}

function dot(ctx, x, y, radius, color, opacity) {
  ctx.globalAlpha *= opacity;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

export function createWeatherScene(layer) {
  const canvas = layer.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const skies = Array.from(layer.querySelectorAll(".weather-sky"));
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const requested = new URLSearchParams(location.search).get("weather");
  const forced = demoScenes.has(requested) ? requested : null;
  // Both sides of a crossfade use the same bounded pool of particle seeds.
  const particles = Array.from({ length: 120 }, () => ({
    x: Math.random(), y: Math.random(), size: Math.random(), phase: Math.random(),
  }));

  let active = 0;
  let frame = null;
  let lastFrame = null;
  let transition = fadeSeconds;
  let time = 0;
  let width = 0;
  let height = 0;
  const body = document.body;
  if (forced) {
    layer.dataset.preview = "";
    body.dataset.weather = forced;
    body.toggleAttribute("data-weather-night", forced === "night");
  }
  let current = setSky(body.dataset.weather, body.hasAttribute("data-weather-night"));
  let outgoing = null;
  canvas.hidden = !ctx || !current.fields.length;

  function setSky(kind, night) {
    const sky = skies[active];
    sky.dataset.scene = kind;
    sky.toggleAttribute("data-night", night);
    return { sky, night, kind, fields: night ? [...scenes[kind], ["star", 12]] : scenes[kind] };
  }

  function draw(scene, opacity) {
    let offset = 0;
    const density = motion.matches ? .36 : 1;
    for (const [type, count] of scene.fields) {
      const limit = Math.floor(count * density * opacity);
      for (let index = 0; index < limit; index++) {
        ctx.globalAlpha = opacity;
        painters[type](ctx, particles[offset + index], width, height, time);
      }
      offset += count;
    }
  }

  function schedule() {
    if (frame === null && !document.hidden) frame = requestAnimationFrame(tick);
  }

  function tick(now) {
    frame = null;
    if (lastFrame !== null && now - lastFrame < 30) {
      schedule();
      return;
    }
    const delta = lastFrame === null ? 0 : (now - lastFrame) / 1000;
    lastFrame = now;
    time += Math.min(delta, .12) * (motion.matches ? .26 : 1);
    if (ctx && !canvas.hidden) ctx.clearRect(0, 0, width, height);
    if (outgoing) {
      transition = Math.min(transition + Math.min(delta, .3), fadeSeconds);
      const progress = transition / fadeSeconds;
      const mix = progress * progress * (3 - 2 * progress);
      current.sky.style.opacity = mix;
      outgoing.sky.style.opacity = 1 - mix;
      if (ctx) {
        draw(outgoing, 1 - mix);
        draw(current, mix);
      }
      if (progress === 1) {
        delete outgoing.sky.dataset.scene;
        outgoing = null;
        canvas.hidden = !ctx || !current.fields.length;
      }
    } else if (ctx) {
      draw(current, 1);
    }
    if (outgoing || (ctx && current.fields.length)) schedule();
    else lastFrame = null;
  }

  function resize() {
    if (!ctx) return;
    width = layer.clientWidth;
    height = layer.clientHeight;
    const scale = Math.min(devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    if (!document.hidden && !canvas.hidden && !outgoing) {
      ctx.clearRect(0, 0, width, height);
      draw(current, 1);
    }
    if (!canvas.hidden || outgoing) schedule();
  }

  if (ctx) {
    resize();
    new ResizeObserver(resize).observe(layer);
  }
  document.addEventListener("visibilitychange", () => {
    layer.toggleAttribute("data-paused", document.hidden);
    if (frame !== null) cancelAnimationFrame(frame);
    frame = lastFrame = null;
    schedule();
  });
  layer.toggleAttribute("data-paused", document.hidden);

  new MutationObserver(() => {
    const kind = body.dataset.weather;
    if (!Object.hasOwn(scenes, kind)) return;
    const isNight = kind === "night" || body.hasAttribute("data-weather-night");
    if (kind === current.kind && isNight === current.night) return;
    if (outgoing) current.sky.style.opacity = 1;
    outgoing = current;
    active = 1 - active;
    current = setSky(kind, isNight);
    current.sky.style.opacity = 0;
    canvas.hidden = !ctx || !(current.fields.length || outgoing.fields.length);
    transition = 0;
    schedule();
  }).observe(body, { attributeFilter: ["data-weather", "data-weather-night"] });

  return (brief) => {
    if (forced) return;
    const isNight = brief.departure_is_night === true;
    body.dataset.weather = tripWeather(brief, isNight);
    body.toggleAttribute("data-weather-night", isNight);
  };
}
