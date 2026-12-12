export function ferryStageLabel({ tool, context }) {
  if (tool === "claude tool_use" && context === "submit_brief") return "Asking Claude for the call…";
  if (tool === "tavily.extract" && context === "Official travel advisories") return "Reading Sound Transit alerts…";
  if (tool === "tavily.search" && context.startsWith("Puget Sound commute hazards")) return "Scanning Puget Sound bridges…";
}

export function playFerryLoader(visual, motion) {
  let player;
  let canvas;
  let stopped = false;

  function syncMotion() {
    if (!player?.isLoaded) return;
    if (motion.matches) {
      player.pause();
      player.setFrame(39); // The ferry starts offscreen and reaches mid-route here.
    } else {
      player.play();
    }
  }

  function destroy() {
    motion.removeEventListener("change", syncMotion);
    player.destroy();
    player = undefined;
  }

  import("https://esm.sh/@lottiefiles/dotlottie-web@0.77.1").then(({ DotLottie }) => {
    if (stopped) return;
    canvas = document.createElement("canvas");
    canvas.className = "ferry-canvas";
    canvas.setAttribute("aria-hidden", "true");
    visual.prepend(canvas);
    player = new DotLottie({
      canvas,
      src: "/ferry-way.lottie",
      loop: true,
      autoplay: false,
      renderConfig: {
        devicePixelRatio: Math.min(window.devicePixelRatio, 2),
        autoResize: true,
        freezeOnOffscreen: false,
      },
    });
    // The player initializes its WASM core asynchronously, even after an early trip result.
    player.addEventListener("ready", () => { if (stopped) destroy(); });
    player.addEventListener("loadError", destroy);
    player.addEventListener("load", () => {
      syncMotion();
      motion.addEventListener("change", syncMotion);
      visual.setAttribute("data-ready", "");
    });
  }).catch(() => { /* The CSS shimmer is visible until the canvas is ready. */ });

  return () => {
    stopped = true;
    visual.removeAttribute("data-ready");
    canvas?.remove();
    if (player?.isReady) destroy();
  };
}
