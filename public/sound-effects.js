const storageKey = "sound-check.sound";

export function setupSoundEffects(toggle) {
  let enabled = true;
  try { enabled = localStorage.getItem(storageKey) !== "off"; } catch { /* Storage may be blocked. */ }
  let context, volume;
  let lastFlip = -Infinity;
  const Audio = window.AudioContext || window.webkitAudioContext;
  toggle.hidden = !Audio && typeof navigator.vibrate !== "function";

  function updateToggle() {
    const label = enabled ? "Sound on" : "Sound off";
    toggle.setAttribute("aria-pressed", String(enabled));
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
  }

  function unlock() {
    if (!enabled || !Audio) return;
    try {
      if (!context) {
        context = new Audio();
        volume = context.createGain();
        volume.connect(context.destination);
      }
      if (context.state !== "running") context.resume().catch(() => {});
    } catch { /* Sound is optional on devices without usable audio. */ }
  }

  document.addEventListener("click", (event) => {
    if (!toggle.contains(event.target)) unlock();
  }, { capture: true });

  toggle.addEventListener("click", () => {
    enabled = !enabled;
    try { localStorage.setItem(storageKey, enabled ? "on" : "off"); } catch { /* Keep this session's setting. */ }
    if (volume) volume.gain.setValueAtTime(enabled ? 1 : 0, context.currentTime);
    if (enabled) unlock();
    else if (typeof navigator.vibrate === "function") navigator.vibrate(0);
    updateToggle();
  });
  updateToggle();

  function note(type, hz, length, strength, delay = 0, attack = .02) {
    if (!enabled || context?.state !== "running") return;
    const start = context.currentTime + delay;
    const envelope = context.createGain();
    const oscillator = context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.value = hz;
    envelope.gain.setValueAtTime(.0001, start);
    envelope.gain.exponentialRampToValueAtTime(strength, start + attack);
    envelope.gain.exponentialRampToValueAtTime(.0001, start + length);
    oscillator.connect(envelope).connect(volume);
    oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
    oscillator.start(start);
    oscillator.stop(start + length);
  }

  function vibrate(pattern) {
    if (enabled && typeof navigator.vibrate === "function") navigator.vibrate(pattern);
  }

  return {
    dock() {
      note("triangle", 98, .62, .055, 0, .08);
      note("triangle", 130.8, .55, .035, .14, .09);
    },
    flips(count, stagger = 48) {
      const now = performance.now();
      if (!enabled || now - lastFlip < 160) return;
      lastFlip = now;
      for (let i = 0; i < Math.min(count, 12); i++) {
        note("triangle", 460 + (i % 3) * 95, .025, .025, (i * stagger + 25) / 1000, .002);
      }
    },
    result(disrupted, docked = false) {
      if (disrupted) {
        const delay = docked ? .36 : 0;
        note("sine", 440, .22, .035, delay);
        note("sine", 523.3, .32, .028, delay + .13);
        vibrate([35, 55, 35]);
      } else if (docked) {
        vibrate(25);
      }
    },
  };
}
