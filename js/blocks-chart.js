/* Labeled horizontal bars on a shared scale. */
(function () {
  const U = window.Unfold;
  if (!U || !U.blocks || !U.util) return;
  const {el, str} = U.util;
  const cleanText = (value, limit) => typeof value === "string" ? str(value.trim(), limit) : "";

  function sanitize(raw) {
    if (!raw || !Array.isArray(raw.items)) return null;
    const items = [];
    for (const item of raw.items.slice(0, 8)) {
      if (!item || !Number.isFinite(item.value)) continue;
      const label = cleanText(item.label, 120);
      if (label) items.push({label, value: item.value});
    }
    if (!items.length) return null;
    const title = cleanText(raw.title, 120);
    const unit = cleanText(raw.unit, 24);
    return {items, title, unit};
  }

  U.blocks.register("chart", {
    sanitize,
    render(block) {
      const b = sanitize(block);
      if (!b) return el("div");
      const root = el("figure", "uf-card uf-chart");
      if (b.title) root.appendChild(el("figcaption", "uf-chart-title", b.title));
      const list = el("ul", "uf-chart-items");
      list.setAttribute("role", "list");
      const values = b.items.map(item => item.value);
      const min = Math.min(0, ...values);
      const max = Math.max(0, ...values);
      // Normalize before subtracting so even opposite finite extremes keep a finite range.
      const scale = Math.max(-min, max) || 1;
      const range = max / scale - min / scale || 1;
      const zero = (-min / scale) / range * 100;
      list.style.setProperty("--uf-chart-zero", `${zero}%`);
      const unit = b.unit ? ` ${b.unit}` : "";
      for (const {label, value} of b.items) {
        const row = el("li", "uf-chart-item");
        const text = el("div", "uf-chart-text");
        text.append(el("span", "", label), el("strong", "uf-chart-value", `${value}${unit}`));
        const track = el("div", "uf-chart-track");
        track.setAttribute("aria-hidden", "true");
        const bar = el("span", "uf-chart-bar");
        const width = Math.abs(value / scale) / range * 100;
        bar.style.left = `${value < 0 ? zero - width : zero}%`;
        bar.style.width = `${width}%`;
        track.appendChild(bar);
        row.append(text, track);
        list.appendChild(row);
      }
      root.appendChild(list);
      return root;
    },
    doc: '{"type":"chart","title":"Daily change","unit":"°C","items":[{"label":"Monday","value":-3},{"label":"Tuesday","value":5}]}  1 to 8 labeled bars, finite numeric values including zero and negatives; title and unit optional'
  });
})();
