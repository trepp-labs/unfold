/* Unfold v2 core: the shared namespace and helpers. Loaded before every other module. */
(function () {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
  const safeStr = (v, n) => (typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "").slice(0, n || 400);
  const reg = {};
  const blocks = {
    /* register("flow", {render(block, ctx) -> Element, update?(el, prev, next, ctx) -> Element|null, duration?(block) -> ms, sanitize(raw) -> block|null, doc: "one line for the AI prompt"}) */
    register(type, def) { reg[type] = def; },
    types() { return Object.keys(reg); },
    render(block, ctx) {
      const d = reg[block && block.type];
      const e = d ? d.render(block, ctx) : document.createElement("div");
      e.classList.add("uf-block", "uf-b-" + (d ? block.type : "unknown"));
      if (ctx && ctx.animate && !reduced) e.classList.add("uf-in");
      return e;
    },
    update(el, prev, next, ctx) {
      const d = reg[next.type];
      if (d && d.update && prev && prev.type === next.type) { const r = d.update(el, prev, next, ctx); if (r) return r; }
      const n = blocks.render(next, {animate: false});
      if (ctx && ctx.animate && !reduced) n.classList.add("uf-swap");
      el.replaceWith(n);
      return n;
    },
    duration(block) { const d = reg[block && block.type]; return d && d.duration ? d.duration(block) : 500; },
    sanitize(raw) {
      if (!raw || typeof raw !== "object") return null;
      const d = reg[raw.type]; if (!d || !d.sanitize) return null;
      const b = d.sanitize(raw); if (!b) return null;
      b.type = raw.type;
      const id = safeStr(raw.id, 40);
      if (id) b.id = id;
      return b;
    },
    get promptDoc() { return Object.keys(reg).map(t => reg[t].doc || "").filter(Boolean).join("\n"); }
  };
  window.Unfold = {
    blocks,         // registry + dispatcher; block modules call Unfold.blocks.register
    demos: [],      // each js/demo-*.js pushes one script
    createEditor: null, // set by js/editor.js
    util: {
      reduced,
      esc,
      /* el("div", "cls", "text") -> element; text is set with textContent */
      el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; },
      /* Escapes, then turns **bold** and `code` into <strong>/<code>. Kept for unit-test parity; DOM code uses renderInline(). */
      inline(s) { return esc(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>"); },
      /* Renders **bold** and `code` into DOM nodes without innerHTML. */
      renderInline(node, s) {
        const text = String(s == null ? "" : s);
        const appendCode = (parent, chunk) => {
          let pos = 0;
          for (const m of chunk.matchAll(/`([^`]+)`/g)) {
            if (m.index > pos) parent.appendChild(document.createTextNode(chunk.slice(pos, m.index)));
            const code = document.createElement("code");
            code.textContent = m[1];
            parent.appendChild(code);
            pos = m.index + m[0].length;
          }
          if (pos < chunk.length) parent.appendChild(document.createTextNode(chunk.slice(pos)));
        };
        node.textContent = "";
        let pos = 0;
        for (const m of text.matchAll(/\*\*([^*]+)\*\*/g)) {
          if (m.index > pos) appendCode(node, text.slice(pos, m.index));
          const strong = document.createElement("strong");
          appendCode(strong, m[1]);
          node.appendChild(strong);
          pos = m.index + m[0].length;
        }
        if (pos < text.length) appendCode(node, text.slice(pos));
        return node;
      },
      /* Sanitising helpers for untrusted (AI-written) blocks. */
      str: safeStr,
      arr(v, max, n) { return (Array.isArray(v) ? v : []).slice(0, max || 12).map(x => safeStr(x, n)); },
      int(v, max) { return Number.isInteger(v) && v >= 0 && v <= (max == null ? 99 : max) ? v : undefined; },
      /* Resolves after ms (scaled by ctx.speed). Resolves at once when not animating. */
      wait(ms, ctx) { return (!ctx || !ctx.animate || reduced) ? Promise.resolve() : new Promise(r => setTimeout(r, ms / (ctx.speed || 1))); },
      /* True when this playback was cancelled (the viewer paused, seeked or switched). Check after every await. */
      dead(ctx) { return !!(ctx && ctx.cancelled && ctx.cancelled()); },
      /* True when entrance animation should run. */
      moving(ctx) { return !!(ctx && ctx.animate && !reduced); }
    }
  };
})();
