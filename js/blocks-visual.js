/* Unfold v2 visual blocks: flow, nest, math, snippet. Registers on Unfold.blocks (see SPEC.md, "Blocks"). */
(function () {
  const U = window.Unfold;
  if (!U || !U.blocks || !U.util) return;
  const {el, str, int, renderInline, moving} = U.util;
  const SVGNS = "http://www.w3.org/2000/svg";

  /* ---------- helpers ---------- */
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const obj = v => !!v && typeof v === "object";
  /* CodeMirror and KaTeX arrive after the first screen (js/lazy.js). Runs use(lib) at once if the library is here.
     Otherwise runs it with null, so the block can show something, then again when the library arrives; fail() if it cannot. */
  function withLibrary(name, use, fail) {
    const lazy = U.lazy && U.lazy[name];
    const lib = lazy ? lazy.now : window[name === "katex" ? "katex" : "CodeMirror"];
    use(lib || null);
    if (lib) return;
    if (lazy) lazy.load().then(use, fail);
    else fail();
  }
  /* Short labels from an untrusted array; tolerates {label}/{text} objects written by an AI. */
  function labels(v, max, n) {
    return (Array.isArray(v) ? v : []).slice(0, max)
      .map(x => str(obj(x) ? (x.label != null ? x.label : x.text != null ? x.text : "") : x, n).trim())
      .filter(Boolean);
  }
  function svg(tag, attrs) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  /* Apply a change with transitions switched off (used when the engine rebuilds the stage without animation). */
  function settle(root, ctx, change) {
    if (moving(ctx)) { change(); return; }
    root.classList.add("uf-vis-still");
    change();
    void root.offsetWidth;
    root.classList.remove("uf-vis-still");
  }

  /* ================= flow ================= */
  function cleanFlow(raw) {
    if (!obj(raw)) return null;
    const nodes = labels(raw.nodes, 6, 120);
    if (!nodes.length) return null;
    const b = {nodes};
    const hot = int(raw.hot, nodes.length - 1);
    if (hot !== undefined) b.hot = hot;
    if (raw.vertical === true) b.vertical = true;
    return b;
  }
  /* Gap between one box and the next during the entrance, at speed 1. */
  const flowStep = n => (n > 1 ? Math.min(340, Math.floor(1360 / (n - 1))) : 340);

  function flowArrow(i) {
    const wrap = el("span", "uf-flow-arrow");
    wrap.style.setProperty("--i", i);
    wrap.setAttribute("aria-hidden", "true");
    const s = svg("svg", {"class": "uf-flow-svg", height: "14", focusable: "false"});
    s.appendChild(svg("line", {"class": "uf-flow-line", x1: "1", y1: "7", x2: "100%", y2: "7", pathLength: "1"}));
    const tip = svg("svg", {x: "100%", y: "7", width: "1", height: "1", overflow: "visible"});
    tip.appendChild(svg("path", {"class": "uf-flow-head", d: "M-6.5 -4.6 L0 0 L-6.5 4.6"}));
    s.appendChild(tip);
    wrap.appendChild(s);
    return wrap;
  }

  /* The row goes vertical when its natural width does not fit the board. Measured, so short flows stay compact. */
  function fitFlow(root) {
    if (!root.isConnected || !root.classList.contains("uf-flow-js")) return;
    const room = root.clientWidth;
    if (!room) return;
    root.classList.remove("uf-flow-v");
    root.classList.add("uf-flow-m");
    const need = root.offsetWidth;
    root.classList.remove("uf-flow-m");
    root.classList.toggle("uf-flow-v", need > room + 1);
  }
  const flowWatch = typeof ResizeObserver === "function"
    ? new ResizeObserver(list => { for (const e of list) fitFlow(e.target); })
    : null;
  if (flowWatch && document.fonts && document.fonts.addEventListener) {
    document.fonts.addEventListener("loadingdone", () => document.querySelectorAll(".uf-flow-js").forEach(fitFlow));
  }

  U.blocks.register("flow", {
    render(block) {
      const b = cleanFlow(block) || {nodes: []};
      const n = b.nodes.length;
      const root = el("div", "uf-flow");
      root.style.setProperty("--s", flowStep(n) + "ms");
      b.nodes.forEach((label, i) => {
        const node = el("div", "uf-flow-node" + (b.hot === i ? " uf-hot" : ""));
        node.style.setProperty("--i", i);
        node.appendChild(el("span", "uf-flow-text", label));
        root.appendChild(node);
        if (i < n - 1) root.appendChild(flowArrow(i));
      });
      if (b.vertical) root.classList.add("uf-flow-v");
      else if (flowWatch) { root.classList.add("uf-flow-js"); flowWatch.observe(root); }
      return root;
    },
    update(root, prev, next, ctx) {
      const a = cleanFlow(prev), b = cleanFlow(next);
      if (!a || !b || !same(a.nodes, b.nodes) || !!a.vertical !== !!b.vertical) return null;
      const nodes = root.querySelectorAll(".uf-flow-node");
      if (nodes.length !== b.nodes.length) return null;
      settle(root, ctx, () => nodes.forEach((nd, i) => nd.classList.toggle("uf-hot", b.hot === i)));
      return root;
    },
    duration(block) {
      const b = cleanFlow(block);
      const n = b ? b.nodes.length : 1;
      return clamp((n - 1) * flowStep(n) + 440, 400, 1800);
    },
    sanitize: cleanFlow,
    doc: '{"type":"flow","nodes":["Request","Server","Database"],"hot":1}  2 to 6 short boxes joined by arrows that draw in order; hot = 0-based box to highlight; "vertical":true stacks them'
  });

  /* ================= nest ================= */
  function cleanNest(raw) {
    if (!obj(raw)) return null;
    const layers = labels(raw.layers, 4, 120);
    if (!layers.length) return null;
    const b = {layers};
    const hot = int(raw.hot, layers.length - 1);
    if (hot !== undefined) b.hot = hot;
    return b;
  }
  const NEST_STEP = 240;
  function paintNest(root, hot) {
    const frames = root.querySelectorAll(".uf-nest-frame");
    frames.forEach((f, i) => f.classList.toggle("uf-nest-hot", hot === i));
    root.classList.toggle("uf-nest-dim", hot !== undefined);
  }

  U.blocks.register("nest", {
    render(block) {
      const b = cleanNest(block) || {layers: []};
      const n = b.layers.length;
      const root = el("div", "uf-nest");
      let host = root;
      b.layers.forEach((label, i) => {
        /* Depth 0..3: the innermost frame always carries the strongest accent, whatever the count. */
        const depth = n > 1 ? Math.round(i * 3 / (n - 1)) : 3;
        const frame = el("div", "uf-nest-frame uf-nest-d" + depth + (i === n - 1 ? " uf-nest-core" : ""));
        frame.style.setProperty("--i", i);
        frame.appendChild(el("span", "uf-nest-tab", label));
        host.appendChild(frame);
        host = frame;
      });
      paintNest(root, b.hot);
      return root;
    },
    update(root, prev, next, ctx) {
      const a = cleanNest(prev), b = cleanNest(next);
      if (!a || !b || !same(a.layers, b.layers)) return null;
      if (root.querySelectorAll(".uf-nest-frame").length !== b.layers.length) return null;
      settle(root, ctx, () => paintNest(root, b.hot));
      return root;
    },
    duration(block) {
      const b = cleanNest(block);
      return clamp(((b ? b.layers.length : 1) - 1) * NEST_STEP + 560, 400, 1800);
    },
    sanitize: cleanNest,
    doc: '{"type":"nest","layers":["Frame story","A tale told inside it","The tale within the tale"],"hot":2}  2 to 4 nested frames, outermost first, short labels; hot = 0-based frame to highlight'
  });

  /* ================= math ================= */
  function cleanMath(raw) {
    if (!obj(raw)) return null;
    const src = Array.isArray(raw.lines) ? raw.lines : typeof raw.lines === "string" ? [raw.lines] : [];
    const lines = [];
    for (const x of src) {
      if (lines.length >= 10) break;
      /* Authors sometimes wrap TeX in $ signs or \[ \]; KaTeX wants the bare expression. */
      let tex = str(obj(x) ? x.tex : x, 400).trim().replace(/^\$\$?/, "");
      if (/\$\$?$/.test(tex)) {
        const stripped = tex.replace(/\$\$?$/, "");
        const trailingSlashes = (stripped.match(/\\+$/) || [""])[0].length;
        if (trailingSlashes % 2 === 0) tex = stripped;
      }
      tex = tex.replace(/^\\\[|\\\]$/g, "").trim();
      const note = obj(x) && x.note != null ? str(x.note, 120).trim() : "";
      if (!tex) continue;
      lines.push(note ? {tex, note} : tex);
    }
    return lines.length ? {lines} : null;
  }
  const mathStep = n => (n > 1 ? Math.min(220, Math.floor(1280 / (n - 1))) : 220);
  const mathKey = l => (typeof l === "string" ? l + "\u0000" : l.tex + "\u0000" + l.note);

  function mathLine(line, i) {
    const tex = typeof line === "string" ? line : line.tex;
    const note = typeof line === "string" ? "" : line.note;
    const row = el("div", "uf-math-line");
    row.style.setProperty("--i", i);
    const body = el("div", "uf-math-tex");
    let slow = 0;
    const raw = () => {
      clearTimeout(slow);
      body.textContent = tex;
      body.classList.add("uf-math-raw");
    };
    withLibrary("katex", katex => {
      /* A line of about the final height, so little moves when KaTeX draws it. If KaTeX is slow, the TeX itself shows. */
      if (!katex) { body.style.minHeight = "1.95em"; slow = setTimeout(raw, 800); return; }
      clearTimeout(slow);
      body.classList.remove("uf-math-raw");
      try {
        katex.render(tex, body, {displayMode: true, throwOnError: false, trust: false, strict: "ignore", maxSize: 20, errorColor: "var(--bad)"});
        body.style.minHeight = "";
      } catch (e) { raw(); }
    }, raw);
    row.appendChild(body);
    if (note) {
      const side = el("div", "uf-math-note");
      renderInline(side, note);
      row.appendChild(side);
    }
    return row;
  }

  U.blocks.register("math", {
    render(block) {
      const b = cleanMath(block) || {lines: []};
      const root = el("div", "uf-math");
      root.style.setProperty("--uf-step", mathStep(b.lines.length) + "ms");
      b.lines.forEach((line, i) => root.appendChild(mathLine(line, i)));
      return root;
    },
    update(root, prev, next, ctx) {
      const a = cleanMath(prev), b = cleanMath(next);
      if (!a || !b || b.lines.length < a.lines.length) return null;
      for (let i = 0; i < a.lines.length; i++) if (mathKey(a.lines[i]) !== mathKey(b.lines[i])) return null;
      if (root.children.length !== a.lines.length) return null;
      if (b.lines.length === a.lines.length) return root;
      const go = moving(ctx);
      /* Lines appended earlier have finished rising; drop their animation so they can dim with a transition. */
      root.querySelectorAll(".uf-pop").forEach(r => { r.classList.remove("uf-pop"); r.style.animationDelay = ""; });
      settle(root, ctx, () => {
        b.lines.slice(a.lines.length).forEach((line, k) => {
          const row = mathLine(line, a.lines.length + k);
          row.classList.add("uf-math-new");
          if (go) {
            row.classList.add("uf-pop");
            row.style.animationDelay = "calc(" + (k * 180) + "ms * var(--uf-rate))";
          }
          root.appendChild(row);
        });
      });
      return root;
    },
    duration(block) {
      const b = cleanMath(block);
      const n = b ? b.lines.length : 1;
      return clamp((n - 1) * mathStep(n) + 520, 400, 1800);
    },
    sanitize: cleanMath,
    doc: '{"type":"math","lines":["x^2 - 5x + 6 = 0",{"tex":"(x-2)(x-3) = 0","note":"factorise"},{"tex":"x = 2 \\\\text{ or } x = 3","note":"each bracket can be zero"}]}  write TeX for KaTeX (no $ signs; double every backslash in JSON), one step per line, up to 10; note = a few words shown beside the step; show the same id again with more lines to add steps'
  });

  /* ================= snippet ================= */
  const LANGS = Object.assign(Object.create(null), {
    javascript: "javascript", js: "javascript", jsx: "javascript", typescript: "javascript", ts: "javascript", json: "javascript",
    python: "python", py: "python",
    htmlmixed: "htmlmixed", html: "htmlmixed", xml: "htmlmixed",
    css: "css",
    clike: "clike", c: "clike", cpp: "clike", "c++": "clike", java: "clike", csharp: "clike"
  });
  const MODES = Object.assign(Object.create(null), {javascript: "javascript", python: "python", htmlmixed: "htmlmixed", css: "css", clike: "text/x-c++src"});

  function cleanSnippet(raw) {
    if (!obj(raw)) return null;
    const src = Array.isArray(raw.lines) ? raw.lines.slice(0, 14).map(x => str(x, 1500)) : typeof raw.lines === "string" ? [str(raw.lines, 1500)] : [];
    const lines = src.join("\n").replace(/\r/g, "").split("\n").slice(0, 14).map(s => s.replace(/\t/g, "  ").slice(0, 100));
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (!lines.length) return null;
    const b = {lines};
    const lang = LANGS[str(raw.lang, 20).trim().toLowerCase()];
    if (lang) b.lang = lang;
    const marks = (Array.isArray(raw.mark) ? raw.mark : raw.mark != null ? [raw.mark] : [])
      .filter((v, i, all) => Number.isInteger(v) && v >= 1 && v <= lines.length && all.indexOf(v) === i)
      .slice(0, 14).sort((x, y) => x - y);
    if (marks.length) b.mark = marks;
    return b;
  }
  const snipStep = n => (n > 1 ? Math.min(70, Math.floor(900 / (n - 1))) : 70);

  /* -> one array of [text, style] tokens per line. Plain text when CodeMirror (or the mode) is missing. */
  function tokens(CM, lines, lang) {
    if (CM && typeof CM.runMode === "function") {
      try {
        const rows = lines.map(() => []);
        let r = 0;
        CM.runMode(lines.join("\n"), MODES[lang] || MODES.javascript, (text, style) => {
          if (text === "\n") { r++; return; }
          if (rows[r]) rows[r].push([text, style]);
        });
        return rows;
      } catch (e) { /* fall through to plain text */ }
    }
    return lines.map(l => [[l, null]]);
  }
  function paintMarks(root, marks) {
    root.querySelectorAll(".uf-snip-line").forEach((row, i) => row.classList.toggle("uf-snip-mark", marks.indexOf(i + 1) >= 0));
  }

  U.blocks.register("snippet", {
    render(block) {
      const b = cleanSnippet(block) || {lines: []};
      const n = b.lines.length;
      const root = el("div", "uf-snip");
      root.style.setProperty("--uf-step", snipStep(n) + "ms");
      root.style.setProperty("--n", n);
      const scroll = el("div", "uf-snip-scroll");
      const code = el("div", "uf-snip-code");
      const texts = b.lines.map((_, i) => {
        const line = el("div", "uf-snip-line");
        line.style.setProperty("--i", i);
        const no = el("span", "uf-snip-no", String(i + 1));
        no.setAttribute("aria-hidden", "true");
        line.appendChild(no);
        const text = el("span", "uf-snip-text");
        line.appendChild(text);
        code.appendChild(line);
        return text;
      });
      withLibrary("codemirror", CM => tokens(CM, b.lines, b.lang || "javascript").forEach((row, i) => {
        texts[i].replaceChildren(...row.map(tok => {
          const cls = tok[1] ? String(tok[1]).split(/\s+/).filter(s => /^[a-z][a-z0-9-]*$/.test(s)).map(s => "uf-t-" + s).join(" ") : "";
          return cls ? el("span", cls, tok[0]) : tok[0];
        }));
      }), () => {});
      scroll.appendChild(code);
      root.appendChild(scroll);
      paintMarks(root, b.mark || []);
      return root;
    },
    update(root, prev, next, ctx) {
      const a = cleanSnippet(prev), b = cleanSnippet(next);
      if (!a || !b || !same(a.lines, b.lines) || (a.lang || "javascript") !== (b.lang || "javascript")) return null;
      if (root.querySelectorAll(".uf-snip-line").length !== b.lines.length) return null;
      /* Only the marked lines changed: the entrance is over, so move the highlight with a transition. */
      root.classList.add("uf-snip-done");
      settle(root, ctx, () => paintMarks(root, b.mark || []));
      return root;
    },
    duration(block) {
      const b = cleanSnippet(block);
      const n = b ? b.lines.length : 1;
      const step = snipStep(n);
      return clamp(b && b.mark ? n * step + 620 : (n - 1) * step + 420, 400, 1800);
    },
    sanitize: cleanSnippet,
    doc: '{"type":"snippet","lang":"python","lines":["def area(r):","    return 3.14159 * r * r"],"mark":[2]}  small read-only code for board layouts, up to 14 lines of 100 chars; lang = javascript (default), python, htmlmixed, css or clike; mark = 1-based lines to highlight'
  });
})();
