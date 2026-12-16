/* Unfold v2 text blocks: title, text, list, chips, callout, big, quote, table, compare. */
(function () {
  "use strict";
  const U = window.Unfold;
  if (!U || !U.blocks || !U.util) return;
  const {el, renderInline, int, dead, moving} = U.util;

  /* ---------- sanitising helpers (never throw on hostile input) ---------- */
  const S = (v, n) => (typeof v === "string" || (typeof v === "number" && isFinite(v))) ? String(v).slice(0, n || 400).trim() : "";
  const L = (v, max, n) => (Array.isArray(v) ? v : []).slice(0, max || 12).map(x => S(x, n));
  const obj = v => (v && typeof v === "object" && !Array.isArray(v)) ? v : {};
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Math.round(n)));
  const STEP = 120;   /* default stagger of .uf-kid in blocks-core.css */
  const RISE = 420;   /* duration of one .uf-kid rise */
  const stagger = (count, step) => clamp((Math.max(1, count) - 1) * step + RISE + 60, 500, 1800);

  const html = (node, s) => renderInline(node, s);
  const kid = (node, i) => { node.classList.add("uf-kid"); node.style.setProperty("--i", String(i)); return node; };
  const setHot = (nodes, hot) => { for (let i = 0; i < nodes.length; i++) nodes[i].classList.toggle("uf-hot", i === hot); };
  /* An element added by update(): rises in on its own, k-th of the additions. */
  const pop = (node, k, ctx) => {
    if (!moving(ctx)) return node;
    node.classList.add("uf-pop");
    if (k > 0) node.style.animationDelay = "calc(" + (k * 110) + "ms * var(--uf-rate))";
    return node;
  };
  const empty = () => el("div");

  /* ---------- title ---------- */
  const cleanTitle = raw => {
    raw = obj(raw);
    const text = S(raw.text, 120); if (!text) return null;
    const b = {text}; const sub = S(raw.sub, 400); if (sub) b.sub = sub;
    return b;
  };
  U.blocks.register("title", {
    render(block) {
      const b = cleanTitle(block); if (!b) return empty();
      const root = el("div");
      root.appendChild(kid(el("h2", "uf-title-text", b.text), 0));
      root.appendChild(el("span", "uf-title-rule"));
      if (b.sub) root.appendChild(kid(html(el("p", "uf-title-sub"), b.sub), 2));
      return root;
    },
    duration(block) { return block && block.sub ? 760 : 700; },
    sanitize: cleanTitle,
    doc: '{"type":"title","text":"Why the loop never ends","sub":"One missing line"}  chapter title card; sub is an optional one-line subtitle'
  });

  /* ---------- text ---------- */
  const cleanText = raw => { const text = S(obj(raw).text, 400); return text ? {text} : null; };
  U.blocks.register("text", {
    render(block) {
      const b = cleanText(block); if (!b) return empty();
      return html(el("p"), b.text);
    },
    update(node, prev, next) {
      const b = cleanText(next); if (!b || node.tagName !== "P") return null;
      const a = cleanText(prev);
      if (a && a.text === b.text) return node;
      return null;
    },
    duration() { return 500; },
    sanitize: cleanText,
    doc: '{"type":"text","text":"The counter **never changes**, so `i < 3` stays true."}  one short paragraph; **bold** and `code` allowed'
  });

  /* ---------- list + chips (shared item logic) ---------- */
  const cleanItems = (raw, n, withOrdered) => {
    raw = obj(raw);
    const items = L(raw.items, 12, n).filter(Boolean); if (!items.length) return null;
    const b = {items};
    if (withOrdered && raw.ordered === true) b.ordered = true;
    const hot = int(raw.hot, items.length - 1); if (hot !== undefined) b.hot = hot;
    return b;
  };
  const listItem = (text, i, ordered) => {
    const li = el("li", "uf-list-item");
    const lead = ordered ? el("span", "uf-list-n", String(i + 1)) : el("span", "uf-list-dot");
    lead.setAttribute("aria-hidden", "true");
    li.appendChild(lead);
    li.appendChild(html(el("span", "uf-list-t"), text));
    return li;
  };
  const chipItem = text => html(el("li", "uf-chip"), text);
  /* Bring the children of `host` in line with next.items: retext changed, pop added, drop removed, move hot. */
  const syncItems = (host, a, b, make, retext, ctx) => {
    const kids = Array.from(host.children);
    let added = 0;
    b.items.forEach((text, i) => {
      if (kids[i]) { if (!a || a.items[i] !== text) retext(kids[i], text); }
      else host.appendChild(pop(make(text, i), added++, ctx));
    });
    for (let i = kids.length - 1; i >= b.items.length; i--) kids[i].remove();
    setHot(host.children, b.hot);
  };

  const cleanList = raw => cleanItems(raw, 400, true);
  U.blocks.register("list", {
    render(block) {
      const b = cleanList(block); if (!b) return empty();
      const root = el(b.ordered ? "ol" : "ul", b.ordered ? "uf-list-ord" : "");
      root.setAttribute("role", "list");
      b.items.forEach((text, i) => root.appendChild(kid(listItem(text, i, !!b.ordered), i)));
      setHot(root.children, b.hot);
      return root;
    },
    update(node, prev, next, ctx) {
      const a = cleanList(prev), b = cleanList(next);
      if (!a || !b || !!a.ordered !== !!b.ordered || !/^(OL|UL)$/.test(node.tagName)) return null;
      syncItems(node, a, b, (t, i) => listItem(t, i, !!b.ordered), (li, t) => { const s = li.querySelector(".uf-list-t"); if (s) html(s, t); }, ctx);
      return node;
    },
    duration(block) { return stagger(Array.isArray(block && block.items) ? Math.min(block.items.length, 12) : 1, STEP); },
    sanitize: cleanList,
    doc: '{"type":"list","items":["Read the error","Find the line","Fix it"],"ordered":true,"hot":1}  up to 12 short items that arrive one by one; ordered = numbered steps; hot = 0-based item to highlight'
  });

  const cleanChips = raw => cleanItems(raw, 120, false);
  const CHIP_STEP = 70;
  U.blocks.register("chips", {
    render(block) {
      const b = cleanChips(block); if (!b) return empty();
      const root = el("ul");
      root.setAttribute("role", "list");
      b.items.forEach((text, i) => root.appendChild(kid(chipItem(text), i)));
      setHot(root.children, b.hot);
      return root;
    },
    update(node, prev, next, ctx) {
      const a = cleanChips(prev), b = cleanChips(next);
      if (!a || !b || node.tagName !== "UL") return null;
      syncItems(node, a, b, chipItem, html, ctx);
      return node;
    },
    duration(block) { return stagger(Array.isArray(block && block.items) ? Math.min(block.items.length, 12) : 1, CHIP_STEP); },
    sanitize: cleanChips,
    doc: '{"type":"chips","items":["flour","butter","2 eggs"],"hot":0}  up to 12 very short labels (ingredients, options); hot = 0-based chip to highlight'
  });

  /* ---------- callout ---------- */
  const TONES = {good: "Remember", warn: "Careful", bad: "Watch out"};
  const cleanCallout = raw => {
    raw = obj(raw);
    const text = S(raw.text, 400); if (!text) return null;
    const b = {text};
    if (typeof raw.tone === "string" && Object.prototype.hasOwnProperty.call(TONES, raw.tone)) b.tone = raw.tone;
    return b;
  };
  U.blocks.register("callout", {
    render(block) {
      const b = cleanCallout(block); if (!b) return empty();
      const root = el("div", b.tone ? "uf-callout-" + b.tone : "");   /* tone is one of three fixed words */
      root.appendChild(kid(el("span", "uf-label uf-callout-label", b.tone ? TONES[b.tone] : "Key idea"), 0));
      root.appendChild(kid(html(el("p", "uf-callout-text"), b.text), 1));
      return root;
    },
    duration() { return 660; },
    sanitize: cleanCallout,
    doc: '{"type":"callout","text":"Always move the counter **inside** the loop.","tone":"good"}  the one takeaway; tone good | warn | bad, or leave it out'
  });

  /* ---------- big ---------- */
  const cleanBig = raw => {
    raw = obj(raw);
    const value = S(raw.value, 120); if (!value) return null;
    const b = {value}; const label = S(raw.label, 120); if (label) b.label = label;
    return b;
  };
  /* "42", "$1,200", "3.5 hours", "98%" -> a number that can count up; anything else -> null. */
  const parseNum = v => {
    const m = /^([^\d.,]{0,3})(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,4}))?(\D{0,10})$/.exec(v);
    if (!m) return null;
    if (m[2].length > 1 && m[2][0] === "0") return null;
    const dec = m[3] ? m[3].length : 0, grouped = m[2].indexOf(",") >= 0;
    const n = parseFloat(m[2].replace(/,/g, "") + (dec ? "." + m[3] : ""));
    if (!isFinite(n) || n > 1e12) return null;
    return {
      n, shape: m[1] + "#" + dec + (grouped ? "," : "") + m[4],
      fmt(x) {
        const p = x.toFixed(dec).split(".");
        if (grouped) p[0] = p[0].replace(/\B(?=(\d{3})+$)/g, ",");
        return m[1] + p.join(".") + m[4];
      }
    };
  };
  const COUNT = 900;
  const runs = new WeakMap();
  const countTo = (node, from, p, final, ctx) => {
    const token = {}; runs.set(node, token);
    const dur = COUNT / ((ctx && ctx.speed) || 1);
    let t0 = 0;
    const frame = t => {
      if (runs.get(node) !== token) return;
      if (dead(ctx) || !node.isConnected) { node.textContent = final; return; }
      if (!t0) t0 = t;
      const k = Math.min(1, (t - t0) / dur);
      if (k >= 1) { node.textContent = final; return; }
      node.textContent = p.fmt(from + (p.n - from) * (1 - Math.pow(1 - k, 3)));
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);   /* the text stays at the final value until the first frame, so a hidden tab never shows a stale 0 */
  };
  const bigSize = v => v.length <= 6 ? "" : v.length <= 12 ? "uf-big-m" : v.length <= 26 ? "uf-big-s" : "uf-big-xs";
  U.blocks.register("big", {
    render(block, ctx) {
      const b = cleanBig(block); if (!b) return empty();
      const root = el("div");
      const val = kid(el("div", ("uf-big-value " + bigSize(b.value)).trim(), b.value), 0);
      root.appendChild(val);
      if (b.label) root.appendChild(kid(el("div", "uf-label uf-big-label", b.label), 2));
      const p = parseNum(b.value);
      if (p && p.n !== 0 && moving(ctx)) countTo(val, 0, p, b.value, ctx);
      return root;
    },
    update(node, prev, next, ctx) {
      const a = cleanBig(prev), b = cleanBig(next);
      const val = node.querySelector(".uf-big-value");
      if (!a || !b || !val || (a.label || "") !== (b.label || "")) return null;
      const pa = parseNum(a.value), pb = parseNum(b.value);
      if (!pa || !pb || pa.shape !== pb.shape) return null;
      runs.delete(val);
      val.className = val.className.replace(/\buf-big-(m|s|xs)\b/g, "").trim();
      const size = bigSize(b.value); if (size) val.classList.add(size);
      val.textContent = b.value;
      if (moving(ctx) && pa.n !== pb.n) countTo(val, pa.n, pb, b.value, ctx);
      return node;
    },
    duration(block) { const v = block && S(block.value, 120); const p = v && parseNum(v); return p && p.n !== 0 ? COUNT + 150 : 680; },
    sanitize: cleanBig,
    doc: '{"type":"big","value":"42%","label":"of bugs are off-by-one"}  one large value (a plain number counts up) with a short label under it'
  });

  /* ---------- quote ---------- */
  const cleanQuote = raw => {
    raw = obj(raw);
    const text = S(raw.text, 400); if (!text) return null;
    const b = {text}; const by = S(raw.by, 120); if (by) b.by = by;
    return b;
  };
  U.blocks.register("quote", {
    render(block) {
      const b = cleanQuote(block); if (!b) return empty();
      const root = el("figure");
      const mark = kid(el("span", "uf-quote-mark", "“"), 0);
      mark.setAttribute("aria-hidden", "true");
      root.appendChild(mark);
      root.appendChild(kid(html(el("blockquote", "uf-quote-text"), b.text), 1));
      if (b.by) root.appendChild(kid(el("figcaption", "uf-quote-by", b.by), 2));
      return root;
    },
    duration(block) { return block && block.by ? 760 : 660; },
    sanitize: cleanQuote,
    doc: '{"type":"quote","text":"It was the best of times, it was the worst of times.","by":"Charles Dickens"}  a short quotation; by = who said it (optional)'
  });

  /* ---------- table ---------- */
  const ROW_STEP = 90;
  const cleanTable = raw => {
    raw = obj(raw);
    const head = L(raw.head, 6, 120);
    const rows = (Array.isArray(raw.rows) ? raw.rows : []).slice(0, 8).map(r => L(r, 6, 400)).filter(r => r.some(Boolean));
    const cols = Math.max(head.length, rows.reduce((m, r) => Math.max(m, r.length), 0));
    if (!cols || (!rows.length && !head.some(Boolean))) return null;
    const pad = r => { r = r.slice(); while (r.length < cols) r.push(""); return r; };
    const b = {head: head.some(Boolean) ? pad(head) : [], rows: rows.map(pad)};
    const hot = int(raw.hot, b.rows.length - 1); if (hot !== undefined) b.hot = hot;
    return b;
  };
  const NUMERIC = /^[-+−~≈$£€]?\s?\d[\d.,:]*\s?[%a-z°×]{0,5}$/i;
  const numericCols = b => {
    const cols = b.rows[0] ? b.rows[0].length : b.head.length, out = [];
    for (let c = 0; c < cols; c++) {
      const cells = b.rows.map(r => r[c]).filter(Boolean);
      out.push(c > 0 && cells.length > 0 && cells.every(x => NUMERIC.test(x)));
    }
    return out;
  };
  const tableRow = (cells, num) => {
    const tr = el("tr");
    cells.forEach((text, c) => tr.appendChild(html(el("td", num[c] ? "uf-table-num" : ""), text)));
    return tr;
  };
  const tableShape = b => JSON.stringify([b.head, numericCols(b), b.rows[0] ? b.rows[0].length : 0]);
  U.blocks.register("table", {
    render(block) {
      const b = cleanTable(block); if (!b) return empty();
      const root = el("div"), table = el("table", "uf-table"), num = numericCols(b);
      if (b.head.length) {
        const tr = el("tr");
        b.head.forEach((text, c) => { const th = el("th", "uf-label" + (num[c] ? " uf-table-num" : ""), text); th.setAttribute("scope", "col"); tr.appendChild(th); });
        const thead = el("thead"); thead.appendChild(tr); table.appendChild(thead);
      }
      const body = el("tbody");
      b.rows.forEach((cells, i) => body.appendChild(kid(tableRow(cells, num), i)));
      setHot(body.children, b.hot);
      table.appendChild(body); root.appendChild(table);
      return root;
    },
    update(node, prev, next, ctx) {
      const a = cleanTable(prev), b = cleanTable(next);
      const body = node.querySelector("tbody");
      if (!a || !b || !body || tableShape(a) !== tableShape(b)) return null;
      const num = numericCols(b), rows = Array.from(body.children);
      let added = 0;
      b.rows.forEach((cells, i) => {
        const tr = rows[i];
        if (!tr) { body.appendChild(pop(tableRow(cells, num), added++, ctx)); return; }
        cells.forEach((text, c) => { if ((!a.rows[i] || a.rows[i][c] !== text) && tr.children[c]) html(tr.children[c], text); });
      });
      for (let i = rows.length - 1; i >= b.rows.length; i--) rows[i].remove();
      setHot(body.children, b.hot);
      return node;
    },
    duration(block) { return stagger(Array.isArray(block && block.rows) ? Math.min(block.rows.length, 8) : 1, ROW_STEP); },
    sanitize: cleanTable,
    doc: '{"type":"table","head":["Call","i","Output"],"rows":[["1st","0","a"],["2nd","1","b"]],"hot":1}  small table, at most 6 columns by 8 rows, short cells; hot = 0-based row to highlight'
  });

  /* ---------- compare ---------- */
  const cleanSide = raw => { raw = obj(raw); return {label: S(raw.label, 120), text: S(raw.text, 400)}; };
  const cleanCompare = raw => {
    raw = obj(raw);
    const left = cleanSide(raw.left), right = cleanSide(raw.right);
    if (!left.text && !right.text) return null;
    const b = {left, right}; if (raw.mono === true) b.mono = true;
    return b;
  };
  const makeArrowSvg = () => {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "22");
    svg.setAttribute("height", "22");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const d of ["M4 12h15", "M13 6l6 6-6 6"]) {
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", d);
      svg.appendChild(path);
    }
    return svg;
  };
  const compareSide = (side, cls, mono) => {
    const box = el("div", "uf-compare-side " + cls);
    if (side.label) box.appendChild(el("span", "uf-label uf-compare-label", side.label));
    const text = el("div", "uf-compare-text");
    if (mono) text.textContent = side.text; else html(text, side.text);
    box.appendChild(text);
    return box;
  };
  U.blocks.register("compare", {
    render(block) {
      const b = cleanCompare(block); if (!b) return empty();
      const root = el("div", b.mono ? "uf-compare-mono" : "");
      root.appendChild(kid(compareSide(b.left, "uf-compare-left", b.mono), 0));
      const arrow = kid(el("span", "uf-compare-arrow"), 1);
      arrow.setAttribute("aria-hidden", "true");
      arrow.appendChild(makeArrowSvg());
      root.appendChild(arrow);
      root.appendChild(kid(compareSide(b.right, "uf-compare-right", b.mono), 2));
      return root;
    },
    duration() { return 1000; },   /* --uf-step 260ms: right side starts at 520ms and takes 420ms */
    sanitize: cleanCompare,
    doc: '{"type":"compare","left":{"label":"Before","text":"while (i < 3) { }"},"right":{"label":"After","text":"while (i < 3) { i++ }"},"mono":true}  before / after in two panels, the right one carries the accent; mono = set both texts as code'
  });
})();
