const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const visible = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected) continue;
    visible.unobserve(target);
    target.countUp();
  }
});

class NumberTicker extends HTMLElement {
  static observedAttributes = ["value"];

  connectedCallback() {
    this.render();
  }

  disconnectedCallback() {
    this.stop();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.render();
  }

  stop() {
    visible.unobserve(this);
    cancelAnimationFrame(this.frame);
    this.readout = null;
  }

  render() {
    this.stop();
    const text = this.getAttribute("value") ?? "";
    this.valueToShow = Number(text);
    this.textContent = text;
    if (!this.valueToShow || !Number.isFinite(this.valueToShow) || reducedMotion.matches) return;

    const equivalent = document.createElement("span");
    equivalent.className = "sr-only";
    equivalent.textContent = text;
    this.display = document.createElement("span");
    this.display.className = "ticker-display";
    this.display.setAttribute("aria-hidden", "true");
    this.display.dataset.final = text;
    this.readout = document.createElement("span");
    this.readout.textContent = text;
    this.display.append(this.readout);
    this.replaceChildren(equivalent, this.display);
    visible.observe(this);
  }

  countUp() {
    if (!this.readout) return;
    const final = this.display.dataset.final;
    const precision = final.split(".")[1]?.length ?? 0;
    const start = performance.now();
    const tick = (now) => {
      const elapsed = reducedMotion.matches ? 1 : Math.max(0, Math.min(1, (now - start) / 280));
      if (elapsed === 1) {
        this.textContent = final;
        this.stop();
        return;
      }
      const progress = 1 - (1 - elapsed) ** 3;
      this.readout.textContent = (this.valueToShow * progress).toFixed(precision);
      this.frame = requestAnimationFrame(tick);
    };
    tick(start);
  }
}

customElements.define("number-ticker", NumberTicker);

export function numberTicker(value) {
  const ticker = document.createElement("number-ticker");
  ticker.setAttribute("value", value);
  return ticker;
}
