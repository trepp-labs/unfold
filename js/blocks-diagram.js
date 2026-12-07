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

  let styles;
  function addStyles() {
    if (styles) return;
    styles = el("style", "", `
      .uf-diagram{margin:0;padding:clamp(12px,3cqi,25px);overflow-wrap:anywhere}
      .uf-diagram-title{margin:0 0 .65em;font:600 clamp(19px,3.3cqi,26px)/1.12 var(--display)}
      .uf-diagram-body{display:grid;gap:14px;align-items:center}
      .uf-diagram-key{list-style:none;margin:0;padding:0;display:grid;gap:5px}
      .uf-diagram-part{
        display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:9px;
        padding:5px 8px;border:1px solid transparent;border-radius:calc(var(--r) * .65);
        font-size:14px;line-height:1.23;transition:background-color calc(280ms * var(--uf-rate)) var(--ease),border-color calc(280ms * var(--uf-rate)) var(--ease)
      }
      .uf-diagram-label{display:block}
      .uf-diagram-detail{margin:2px 0 0;color:var(--soft)}
      .uf-diagram-number{
        width:21px;height:21px;border:1px solid var(--soft);border-radius:50%;display:grid;place-items:center;
        color:var(--ink);background:var(--stage);font:600 11px/1 var(--mono)
      }
      .uf-diagram-part.uf-diagram-hot{background:var(--stage);border-color:var(--mark)}
      .uf-diagram-part.uf-diagram-hot .uf-diagram-number,.uf-diagram-pin.uf-diagram-hot{
        color:var(--mark-ink);background:var(--mark);border-color:var(--mark)
      }

      .uf-diagram-solar{
        --uf-solar-edge:color-mix(in srgb,var(--mark) 68%,var(--bad));
        --uf-solar-body:color-mix(in srgb,var(--mark) 48%,var(--bad));
        --uf-solar-inner:color-mix(in srgb,var(--mark) 70%,var(--ink));
        position:relative;isolation:isolate;width:min(100%,156px);aspect-ratio:1;margin:auto;
        border-radius:50%;box-shadow:0 0 28px color-mix(in srgb,var(--mark) 23%,transparent);
        background:
          repeating-radial-gradient(ellipse at 35% 38%,transparent 0 3px,color-mix(in srgb,var(--ink) 11%,transparent) 4px 5px),
          radial-gradient(circle at 25% 34%,var(--uf-solar-inner),var(--uf-solar-body) 45%,var(--bad) 76%,var(--uf-solar-edge) 98%)
      }
      .uf-diagram-cut{
        position:absolute;inset:0;border-radius:inherit;
        background:radial-gradient(circle closest-side,
          var(--uf-solar-inner) 0 29%,var(--stage) 30% 31%,
          var(--uf-solar-edge) 32% 60%,var(--stage) 61% 62%,
          var(--bad) 63% 90%,var(--stage) 91% 92%,var(--mark) 93% 100%);
        mask-image:conic-gradient(transparent 35deg,var(--stage) 35deg 156deg,transparent 156deg)
      }
      .uf-diagram-cut::after{
        content:"";position:absolute;inset:0;border-radius:inherit;
        background:radial-gradient(circle closest-side,
          transparent 0 var(--uf-layer-start,0%),white var(--uf-layer-start,0%) var(--uf-layer-end,0%),
          transparent var(--uf-layer-end,0%));
        opacity:.38
      }
      .uf-diagram-solar[data-layer="core"]{--uf-layer-start:0%;--uf-layer-end:29%}
      .uf-diagram-solar[data-layer="radiative"]{--uf-layer-start:32%;--uf-layer-end:60%}
      .uf-diagram-solar[data-layer="convection"]{--uf-layer-start:63%;--uf-layer-end:90%}
      .uf-diagram-solar[data-layer="photosphere"]{--uf-layer-start:93%;--uf-layer-end:100%}
      .uf-diagram-pin{position:absolute;transform:translate(-50%,-50%)}
      .uf-diagram-pin[data-layer-index="0"]{left:57%;top:56%}
      .uf-diagram-pin[data-layer-index="1"]{left:70%;top:42%}
      .uf-diagram-pin[data-layer-index="2"]{left:84%;top:61%}
      .uf-diagram-pin[data-layer-index="3"]{left:96%;top:37%}
      .uf-diagram-pin.uf-diagram-hot{z-index:1;outline:2px solid var(--stage)}
      .uf-diagram-route-segment{
        position:absolute;height:2px;border-radius:100px;transform-origin:left center;
        background:var(--stage);opacity:.24;pointer-events:none
      }
      .uf-diagram-route-segment[data-reached]{opacity:1;background:var(--mark-ink);box-shadow:0 0 0 1px var(--mark)}
      .uf-diagram-route-segment:nth-child(1){left:50%;top:57%;width:25%;transform:rotate(-37deg)}
      .uf-diagram-route-segment:nth-child(2){left:70%;top:42%;width:23.6%;transform:rotate(54deg)}
      .uf-diagram-route-segment:nth-child(3){left:84%;top:61%;width:26.8%;transform:rotate(-63deg)}
      .uf-diagram-pin[data-layer-target],.uf-diagram-jump{cursor:pointer}
      .uf-diagram-pin[data-layer-target]{padding:0}
      .uf-diagram-pin[data-layer-target]:hover,.uf-diagram-pin[data-layer-target]:focus-visible,
      .uf-diagram-jump:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
      .uf-diagram-jump{
        grid-column:1/-1;display:flex;align-items:center;gap:8px;
        width:100%;min-width:0;min-height:38px;padding:2px 5px;
        border:1px solid transparent;border-radius:6px;background:transparent;
        color:inherit;font:inherit;text-align:left;overflow-wrap:anywhere
      }
      .uf-diagram-jump:hover{border-color:var(--soft)}
      .uf-diagram-jump .uf-diagram-number{flex:none}
      .uf-diagram-part:has(.uf-diagram-jump){padding:0 2px}
      .uf-diagram-part:has(.uf-diagram-jump) .uf-diagram-detail{grid-column:1/-1;padding:0 8px 6px;margin:0}
      .uf-diagram-interactive .uf-diagram-key{gap:4px}
      .uf-diagram-interactive .uf-diagram-pin[data-layer-index="0"]{left:50%;top:57%}
      @media (pointer:coarse){
        .uf-diagram-pin[data-layer-target]::after{
          content:"";position:absolute;left:50%;top:50%;width:44px;height:44px;
          transform:translate(-50%,-50%);border-radius:50%
        }
        .uf-diagram-interactive .uf-diagram-key{position:relative;z-index:1}
      }
      .uf-diagram-still .uf-diagram-part{transition:none}
      .uf-diagram-focus .uf-diagram-detail[hidden]{display:none}
      .uf-diagram-focus .uf-diagram-part{padding:3px 7px}
      .uf-diagram-focus .uf-diagram-key{gap:3px}
      @container (max-width:459px){
        .uf-diagram-focus .uf-diagram-body:has(.uf-diagram-solar){grid-template-columns:minmax(68px,.65fr) minmax(0,1.35fr);gap:10px}
        .uf-diagram-focus .uf-diagram-solar{width:min(100%,112px)}
        .uf-diagram-focus .uf-diagram-pin{width:15px;height:15px;font-size:9px}
        .uf-diagram-interactive .uf-diagram-pin{width:17px;height:17px}
        .uf-diagram-interactive .uf-diagram-jump{min-height:38px}
      }
      @container (min-width:460px){
        .uf-diagram-body:has(.uf-diagram-solar){grid-template-columns:minmax(130px, .95fr) minmax(0,1.05fr);gap:clamp(16px,4cqi,36px)}
        .uf-diagram-solar{width:min(100%,220px)}
        .uf-diagram-part{font-size:15px}
      }
    `);
    document.head.appendChild(styles);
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
      }
      if (active) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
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
      addStyles();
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
