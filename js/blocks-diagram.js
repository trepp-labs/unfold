/* Labeled figures. A cutaway is drawn only when the part IDs identify its layers. */
(function () {
  const U = window.Unfold;
  if (!U || !U.blocks || !U.util) return;
  const {el, str, moving} = U.util;
  const solarParts = ["core", "radiative", "convection", "photosphere"];

  function sanitize(raw) {
    if (!raw || !Array.isArray(raw.parts)) return null;
    const seen = new Set();
    const parts = [];
    for (const part of raw.parts.slice(0, 6)) {
      if (!part || typeof part.id !== "string" || typeof part.label !== "string") continue;
      const id = part.id.trim().slice(0, 40);
      const label = part.label.trim().slice(0, 120);
      if (!id || !label || seen.has(id)) continue;
      seen.add(id);
      const detail = typeof part.detail === "string" ? str(part.detail.trim(), 200) : "";
      parts.push({id, label, detail});
    }
    if (!parts.length) return null;
    const title = typeof raw.title === "string" ? str(raw.title.trim(), 120) : "";
    const hot = typeof raw.hot === "string" ? raw.hot.trim().slice(0, 40) : "";
    const diagram = {title, parts};
    if (seen.has(hot)) diagram.hot = hot;
    if (raw.focusDetail === true) diagram.focusDetail = true;
    return diagram;
  }

  function paint(root, block) {
    root.querySelectorAll(".uf-diagram-part").forEach((row, i) => {
      const active = block.parts[i].id === block.hot;
      row.classList.toggle("uf-diagram-hot", active);
      const detail = row.querySelector(".uf-diagram-detail");
      if (detail) detail.hidden = !!(block.focusDetail && block.hot && !active);
      const button = row.querySelector(".uf-diagram-jump");
      if (button) {
        if (active) button.setAttribute("aria-current", "step");
        else button.removeAttribute("aria-current");
        row.removeAttribute("aria-current");
      } else {
        if (active) row.setAttribute("aria-current", "true");
        else row.removeAttribute("aria-current");
      }
    });
    const sun = root.querySelector(".uf-diagram-solar");
    if (sun) {
      sun.dataset.layer = block.hot || "";
      const reached = block.parts.findIndex(part => part.id === block.hot);
      sun.querySelectorAll(".uf-diagram-route-segment").forEach((segment, i) => {
        segment.toggleAttribute("data-reached", i < reached);
      });
    }
    root.querySelectorAll(".uf-diagram-pin").forEach((pin, i) => {
      pin.classList.toggle("uf-diagram-hot", block.parts[i].id === block.hot);
    });
  }

  U.blocks.register("diagram", {
    sanitize,
    render(block, ctx) {
      const b = sanitize(block) || {title: "", parts: []};
      const root = el("figure", "uf-card uf-diagram");
      const jump = ctx?.jumpToLayer;
      root.classList.toggle("uf-diagram-focus", !!b.focusDetail);
      root.classList.toggle("uf-diagram-interactive", !!jump);
      function connect(button, id, source) {
        button.type = "button";
        button.dataset.layerTarget = id;
        button.dataset.layerSource = source;
        button.onclick = () => jump(id, source);
      }
      if (b.title) root.appendChild(el("figcaption", "uf-diagram-title", b.title));
      const body = el("div", "uf-diagram-body");
      const key = el("ol", "uf-diagram-key");
      key.setAttribute("role", "list");
      if (b.parts.length === solarParts.length && solarParts.every((id, i) => b.parts[i].id === id)) {
        const sun = el("div", "uf-diagram-solar");
        if (!jump) sun.setAttribute("aria-hidden", "true");
        sun.appendChild(el("div", "uf-diagram-cut"));
        if (jump) {
          const route = el("div", "uf-diagram-route");
          route.setAttribute("aria-hidden", "true");
          for (let i = 1; i < b.parts.length; i++) route.append(el("span", "uf-diagram-route-segment"));
          sun.append(route);
        }
        b.parts.forEach(({id, label}, i) => {
          const pin = el(jump ? "button" : "span", "uf-diagram-number uf-diagram-pin", i + 1);
          pin.dataset.layerIndex = i;
          if (jump) {
            connect(pin, id, "pin");
            pin.tabIndex = -1;
            pin.setAttribute("aria-hidden", "true");
            pin.setAttribute("aria-label", "Jump to " + label);
            // Touch hit areas overlap, so a tap goes to the pin whose centre is nearest.
            pin.onclick = event => {
              let target = pin, best = Infinity;
              if (event.detail) sun.querySelectorAll(".uf-diagram-pin").forEach(other => {
                const r = other.getBoundingClientRect();
                const d = Math.hypot(event.clientX - r.x - r.width / 2, event.clientY - r.y - r.height / 2);
                if (d < best) { best = d; target = other; }
              });
              jump(target.dataset.layerTarget, "pin");
            };
          }
          sun.append(pin);
        });
        body.appendChild(sun);
      }
      b.parts.forEach(({id, label, detail}, i) => {
        const row = el("li", "uf-diagram-part");
        const number = el("span", "uf-diagram-number", i + 1);
        number.setAttribute("aria-hidden", "true");
        const title = el("strong", "uf-diagram-label", label);
        const description = detail && el("p", "uf-diagram-detail", detail);
        if (jump) {
          const button = el("button", "uf-diagram-jump");
          connect(button, id, "legend");
          button.append(number, title);
          row.append(button);
          if (description) row.append(description);
        } else {
          const text = el("div");
          text.append(title);
          if (description) text.append(description);
          row.append(number, text);
        }
        key.appendChild(row);
      });
      body.appendChild(key);
      root.appendChild(body);
      paint(root, b);
      return root;
    },
    update(root, prev, next, ctx) {
      const a = sanitize(prev);
      const b = sanitize(next);
      if (!a || !b || a.title !== b.title || a.focusDetail !== b.focusDetail || a.parts.length !== b.parts.length) return null;
      if (a.parts.some((part, i) => {
        const nextPart = b.parts[i];
        return part.id !== nextPart.id || part.label !== nextPart.label || part.detail !== nextPart.detail;
      })) return null;
      const still = !moving(ctx);
      root.classList.toggle("uf-diagram-still", still);
      paint(root, b);
      if (still) {
        void root.offsetWidth;
        root.classList.remove("uf-diagram-still");
      }
      return root;
    },
    duration() { return 460; },
    doc: '{"type":"diagram","title":"Inside a Sun-like star","parts":[{"id":"core","label":"Core","detail":"Hydrogen fuses into helium"}],"hot":"core"}  1 to 6 labeled parts, hot = part id to highlight; exact ids core, radiative, convection, photosphere in that order draw the solar cutaway'
  });
})();
