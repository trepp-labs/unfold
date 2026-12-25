/* Unfold v2 editor: a CodeMirror 5 pane with a tab bar and a console. The lesson types into it; the viewer can edit and run.
   CodeMirror arrives after the first screen (js/lazy.js). Until then, or if it cannot load, the lesson plays in a plain view. */
(function () {
  "use strict";
  const U = window.Unfold;
  if (!U) return;
  const util = U.util, el = util.el;

  const LESSON = "+lesson";          // origin of every programmatic change; never counts as a viewer edit
  const MAX_TEXT = 20000;
  const T_MOVE = 180;                // cursor arrives at the change
  const T_SEL = 250;                 // old text shown as selected
  const T_DEL = 120;                 // beat after deleting
  const T_HOLD = 260;                // cursor rests after typing
  const T_TICK = 20;                 // average ms per typing tick (2 characters: about 100 characters a second)
  const MAX_TICKS = 190;             // caps the typing part of one edit at about 3.8s
  const T_TINT = 1200;
  const T_MARK = 350;
  const T_RUN = 150, T_READ = 500;
  const RUN_LIMIT = 2000;
  const MAX_LINES = 300;

  const LANGS = {
    javascript: {mode: "javascript", ext: "js", label: "JavaScript"},
    python: {mode: "python", ext: "py", label: "Python"},
    htmlmixed: {mode: "htmlmixed", ext: "html", label: "HTML"},
    css: {mode: "css", ext: "css", label: "CSS"},
    clike: {mode: "text/x-csrc", ext: "c", label: "C"},
    cpp: {mode: "text/x-c++src", ext: "cpp", label: "C++"},
    java: {mode: "text/x-java", ext: "java", label: "Java"},
    xml: {mode: "xml", ext: "xml", label: "XML"},
    json: {mode: {name: "javascript", json: true}, ext: "json", label: "JSON"},
    text: {mode: null, ext: "txt", label: "Text"}
  };
  const ALIAS = {js: "javascript", jsx: "javascript", mjs: "javascript", py: "python", html: "htmlmixed", htm: "htmlmixed", c: "clike", h: "clike", "c++": "cpp", txt: "text", plain: "text"};
  const langKey = v => {
    const k = String(v == null ? "" : v).trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(LANGS, k)) return k;
    return Object.prototype.hasOwnProperty.call(ALIAS, k) ? ALIAS[k] : null;
  };

  /* Runs first inside the worker, on one line, so the file starts on line 2. */
  const PRELUDE = '(function(){var n=0,post=self.postMessage.bind(self);' +
    'function g(v){var t=typeof v;if(t==="string")return v;if(v===undefined)return"undefined";' +
    'if(t==="number"||t==="boolean"||t==="bigint"||t==="symbol")return String(v);' +
    'if(t==="function")return"[Function"+(v.name?" "+v.name:"")+"]";if(v instanceof Error)return String(v);' +
    'try{var s=JSON.stringify(v);return s===undefined?String(v):s}catch(e){return String(v)}}' +
    'function f(v){var s;try{s=g(v)}catch(e){s="[unprintable]"}return s.length>4000?s.slice(0,4000)+"\\u2026":s}' +
    'function mk(k){return function(){if(n>200)return;n++;if(n>200){post({t:"log",k:"log",v:"\\u2026 more output hidden"});return}' +
    'var a=[];for(var i=0;i<arguments.length;i++)a.push(f(arguments[i]));post({t:"log",k:k,v:a.join(" ")})}}' +
    'var c=self.console||{};c.log=mk("log");c.info=mk("log");c.debug=mk("log");c.warn=mk("warn");c.error=mk("error");' +
    'try{self.console=c}catch(e){}' +
    'var blk=["fetch","XMLHttpRequest","WebSocket","EventSource","importScripts","Worker","SharedWorker","BroadcastChannel","caches","indexedDB"];' +
    'for(var o=self;o&&o!==Object.prototype;o=Object.getPrototypeOf(o)){' +
    'for(var bi=0;bi<blk.length;bi++){var bk=blk[bi];' +
    'if(bk in o){try{Object.defineProperty(o,bk,{value:undefined,writable:false,configurable:false,enumerable:false})}catch(e){try{o[bk]=undefined}catch(e2){}}}}}' +
    'self.__uf_fmt=f;self.__uf_post=function(t,v){post({t:t,v:v})}})();\n';

  const norm = v => String(v == null ? "" : v).replace(/\r\n?/g, "\n").slice(0, MAX_TEXT);

  /* Common prefix and suffix between two texts. */
  function diff(cur, to) {
    const max = Math.min(cur.length, to.length);
    let p = 0;
    while (p < max && cur.charCodeAt(p) === to.charCodeAt(p)) p++;
    let s = 0;
    while (s < max - p && cur.charCodeAt(cur.length - 1 - s) === to.charCodeAt(to.length - 1 - s)) s++;
    return {p, oldMid: cur.slice(p, cur.length - s), newMid: to.slice(p, to.length - s)};
  }

  /* The typing schedule for a piece of text: [{text, ms}]. Deterministic, so estimate() matches the animation.
     A newline carries its indentation with it, and a run of spaces is one keystroke. */
  function ticksFor(text) {
    const units = [];
    for (let i = 0; i < text.length;) {
      let j = i + 1;
      if (text[i] === "\n") while (j < text.length && (text[j] === " " || text[j] === "\t")) j++;
      else if (text[i] === " ") while (j < text.length && text[j] === " ") j++;
      units.push(text.slice(i, j));
      i = j;
    }
    const k = Math.max(2, Math.ceil(units.length / MAX_TICKS));
    const out = [];
    for (let u = 0, n = 1; u < units.length; u += k, n++) {
      const x = Math.sin(n * 12.9898 + units.length * 0.618) * 43758.5453;
      out.push({text: units.slice(u, u + k).join(""), ms: Math.round(T_TICK * (0.55 + 0.9 * (x - Math.floor(x))))});
    }
    return out;
  }

  U.createEditor = function (hostEl) {
    /* ---------- DOM ---------- */
    const root = el("div", "uf-ed");
    const tabs = el("div", "uf-ed-tabs");
    const tab = el("div", "uf-ed-tab");
    const dot = el("span", "uf-ed-dot");
    const fileEl = el("span", "uf-ed-file");
    tab.append(dot, fileEl);
    const chip = el("span", "uf-ed-chip", "LESSON");
    tabs.append(tab, chip);
    const code = el("div", "uf-ed-code");
    const noteEl = el("div", "uf-ed-note", "You are editing. Play restores the lesson.");
    noteEl.hidden = true;
    const cons = el("div", "uf-ed-console");
    const chead = el("div", "uf-ed-chead");
    /* Tab indents inside the editor, so a keyboard user needs to be told the way out. */
    const keysHelp = el("span", "uf-ed-keys", "Esc leaves the editor");
    keysHelp.id = "ufEditorKeys";
    const runBtn = el("button", "uf-ed-run", "Run");
    runBtn.type = "button";
    runBtn.title = "Run the code (Ctrl+Enter)";
    runBtn.disabled = true;
    chead.append(el("span", "uf-ed-ctitle", "CONSOLE"), keysHelp, runBtn);
    const out = el("div", "uf-ed-out");
    out.setAttribute("role", "log");
    out.setAttribute("aria-label", "Console output");
    cons.append(chead, out);
    root.append(tabs, code, noteEl, cons);
    hostEl.textContent = "";
    hostEl.append(root);

    /* ---------- state ---------- */
    let lang = "javascript", file = "main.js", fileGiven = false;
    let editable = false, dirty = false;
    let marks = [], tints = [], tintTok = 0, activeLine = null;
    let animTok = 0, anim = null;
    let runId = 0, job = null, lastExpr = null;

    /* ---------- plain view: the code before CodeMirror is here ---------- */
    let cm = null;
    let draft = "", plainCursor = null, markLines = [];
    const plain = el("div", "uf-ed-plain");
    /* Same metrics as the CodeMirror theme in editor.css, so nothing moves when it takes over. */
    Object.assign(plain.style, {height: "100%", overflow: "auto", padding: "10px 0", boxSizing: "border-box",
      background: "linear-gradient(90deg, transparent 47px, var(--rule) 47px 48px, transparent 48px)",
      font: "14px/1.6 var(--mono)", fontVariantLigatures: "none", fontFeatureSettings: '"liga" 0, "calt" 0', tabSize: "2"});
    // As over CodeMirror, a swipe here scrolls or selects code; it never changes the step.
    plain.addEventListener("touchstart", e => e.stopPropagation(), {passive: true});
    code.append(plain);

    function drawPlain() {
      let at = 0;
      plain.replaceChildren(...draft.split("\n").map((text, i) => {
        const row = el("div", markLines.includes(i + 1) ? "uf-ed-mark" : "");
        Object.assign(row.style, {position: "relative", minHeight: "1.6em", padding: "0 16px 0 60px", whiteSpace: "pre-wrap", overflowWrap: "break-word"});
        const no = el("span", "", String(i + 1));
        no.setAttribute("aria-hidden", "true");
        Object.assign(no.style, {position: "absolute", left: "0", width: "37px", textAlign: "right", color: "var(--faint)", fontSize: "12.5px", lineHeight: "22.4px", userSelect: "none"});
        const col = plainCursor == null ? -1 : plainCursor - at;
        if (col >= 0 && col <= text.length) row.append(no, text.slice(0, col), el("span", "uf-ed-cursor"), text.slice(col));
        else row.append(no, text);
        at += text.length + 1;
        return row;
      }));
    }
    /* Scrolls only the plain view, never the page. */
    function showPlainLine(n) {
      const row = plain.children[n];
      if (!row) return;
      const top = row.offsetTop - plain.offsetTop;
      plain.scrollTop = clampScroll(plain.scrollTop, top + row.offsetHeight + 60 - plain.clientHeight, top - 60);
    }
    const clampScroll = (now, low, high) => Math.min(Math.max(now, low), Math.max(low, high));
    const lineAt = index => draft.slice(0, index).split("\n").length - 1;

    /* ---------- one set of edits for both views ---------- */
    const batch = fn => cm ? cm.operation(fn) : fn();
    const textNow = () => cm ? cm.getValue() : draft;
    function put(from, to, text) {
      if (cm) cm.replaceRange(text, cm.posFromIndex(from), cm.posFromIndex(to), LESSON);
      else { draft = draft.slice(0, from) + text + draft.slice(to); drawPlain(); }
    }
    function reveal(index) {
      if (cm) cm.scrollIntoView(cm.posFromIndex(index), 60);
      else showPlainLine(lineAt(index));
    }

    /* Swaps CodeMirror in with the same text, marks and scroll position. Safe in the middle of an edit. */
    function attach(CM) {
      if (cm || !CM) return;
      const top = plain.scrollTop;
      plain.remove();
      cm = CM(code, {
        value: draft, mode: LANGS[lang].mode, theme: "unfold",
        lineNumbers: true, readOnly: editable ? false : "nocursor", tabSize: 2, indentUnit: 2, indentWithTabs: false,
        lineWrapping: true, cursorBlinkRate: 530, viewportMargin: 30, undoDepth: 200,
        screenReaderLabel: "Code editor",
        extraKeys: {
          Tab(c) { if (c.somethingSelected()) c.indentSelection("add"); else c.replaceSelection("  ", "end"); },
          "Shift-Tab": "indentLess",
          "Ctrl-Enter"() { pressRun(); },
          "Cmd-Enter"() { pressRun(); },
          Esc(c) { c.getInputField().blur(); }
        }
      });

      cm.getInputField().setAttribute("aria-describedby", keysHelp.id);
      /* During a lesson the editor must never scroll the page, only itself. */
      cm.on("scrollCursorIntoView", (c, e) => { if (!editable) e.preventDefault(); });
      cm.on("change", (c, ch) => {
        if (ch.origin === LESSON || ch.origin === "setValue") return;
        if (!dirty) { dirty = true; showNote(); }
      });
      const followCursor = () => { if (anim) return; setActive(editable && cm.hasFocus() && !cm.somethingSelected() ? cm.getCursor().line : null); };
      cm.on("cursorActivity", followCursor);
      cm.on("focus", followCursor);
      cm.on("blur", followCursor);
      paintMarks();
      cm.scrollTo(0, top);
      showLive();
    }
    /* Called when a step needs the editor. The step never waits for it. */
    function need() {
      if (cm) return;
      if (!U.lazy) return attach(window.CodeMirror);
      if (U.lazy.codemirror.now) return attach(U.lazy.codemirror.now);
      U.lazy.codemirror.load().then(attach, () => {});
    }
    runBtn.addEventListener("click", pressRun);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => cm?.refresh());
    if (window.ResizeObserver) {
      let w = 0, h = 0;
      new ResizeObserver(() => {
        const nw = code.clientWidth, nh = code.clientHeight;
        if (nw === w && nh === h) return;
        w = nw; h = nh;
        if (nw && nh) cm?.refresh();
      }).observe(code);
    }

    /* ---------- small helpers ---------- */
    function showNote() { noteEl.hidden = !(editable && dirty); }
    /* The plain view cannot be typed in, so it is never offered as a sandbox. */
    function showLive() {
      const live = editable && !!cm;
      chip.textContent = live ? "YOUR SANDBOX" : "LESSON";
      chip.classList.toggle("uf-ed-chip-live", live);
      root.classList.toggle("uf-ed-live", live);
    }
    function canRun() { return lang === "javascript"; }
    function showRun() {
      runBtn.hidden = !canRun();
      runBtn.disabled = !(editable && canRun());
      out.dataset.hint = canRun() ? "Output appears here when the code runs." : LANGS[lang].label + " does not run in this view. Only JavaScript can run.";
    }
    function setTab(f, l) {
      const k = l != null ? langKey(l) : null;
      const name = f != null ? util.str(f, 60).replace(/[\r\n]+/g, " ").trim() : "";
      let next = k;
      if (!next && name) { const m = /\.([a-z0-9+]+)$/i.exec(name); next = m ? langKey(m[1]) : null; }
      if (name) { file = name; fileGiven = true; }
      if (next && next !== lang) {
        const ran = canRun();
        lang = next;
        cm?.setOption("mode", LANGS[lang].mode);
        if (ran !== canRun()) { stopRun(); out.textContent = ""; lastExpr = null; }   // output from another language is stale
      }
      if (!fileGiven) file = "main." + LANGS[lang].ext;
      fileEl.textContent = file;
      dot.dataset.lang = lang;
      tab.title = LANGS[lang].label;
      showRun();
    }
    function setActive(n) {
      if (!cm) return;
      if (activeLine) { cm.removeLineClass(activeLine, "background", "uf-ed-active"); activeLine = null; }
      if (n != null && n >= 0 && n < cm.lineCount()) activeLine = cm.addLineClass(n, "background", "uf-ed-active");
    }
    function clearMarks() {
      markLines = [];
      marks.forEach(h => { cm.removeLineClass(h, "background", "uf-ed-mark"); cm.removeLineClass(h, "gutter", "uf-ed-mark-g"); });
      marks = [];
    }
    function paintMarks() {
      if (!cm) return drawPlain();
      markLines.forEach(v => {
        const h = cm.addLineClass(v - 1, "background", "uf-ed-mark");
        cm.addLineClass(h, "gutter", "uf-ed-mark-g");
        marks.push(h);
      });
    }
    function clearTint() {
      tintTok++;
      tints.forEach(h => cm.removeLineClass(h, "background", "uf-ed-tint"));
      tints = [];
    }
    function tint(a, b, ctx) {
      if (!cm) return;
      clearTint();
      for (let l = a; l <= b && l < cm.lineCount(); l++) tints.push(cm.addLineClass(l, "background", "uf-ed-tint"));
      const t = tintTok;
      /* Only removes a class from these line handles; the fade itself is CSS. */
      setTimeout(() => { if (t === tintTok) batch(clearTint); }, T_TINT / ((ctx && ctx.speed) || 1));
    }
    /* Stops whatever edit animation is in flight and removes its cursor and marks at once. */
    function abortAnim() {
      animTok++;
      if (anim) { const a = anim; anim = null; a.stop(); }
      return animTok;
    }

    /* ---------- edit ---------- */
    async function applyEdit(e, ctx) {
      const my = abortAnim();
      setTab(e.file, e.lang);
      const to = norm(e.to), cur = textNow();
      batch(() => { clearMarks(); clearTint(); });
      dirty = false; showNote();
      if (cur === to) { if (cm) cm.clearHistory(); else drawPlain(); return; }
      const d = diff(cur, to);

      if (!util.moving(ctx)) {
        batch(() => {
          put(d.p, d.p + d.oldMid.length, d.newMid);
          reveal(d.p + d.newMid.length);
        });
        cm?.clearHistory();
        return;
      }

      const st = {cur: null, sel: null, done: false, stop: null};
      const cursorAt = index => {
        if (cm) {
          const pos = cm.posFromIndex(index);
          if (st.cur) st.cur.clear();
          st.cur = cm.setBookmark(pos, {widget: el("span", "uf-ed-cursor"), insertLeft: true});
          setActive(pos.line);
        } else { plainCursor = index; drawPlain(); }
        reveal(index);
      };
      st.stop = () => {
        if (st.done) return;
        st.done = true;
        plainCursor = null;
        if (!cm) drawPlain();
        batch(() => {
          if (st.cur) { st.cur.clear(); st.cur = null; }
          if (st.sel) { st.sel.clear(); st.sel = null; }
          setActive(null);
        });
        if (anim === st) anim = null;
        cm?.clearHistory();
      };
      const gone = () => st.done || my !== animTok || util.dead(ctx);
      anim = st;

      batch(() => cursorAt(d.p));
      await util.wait(T_MOVE, ctx);
      if (gone()) return st.stop();

      if (d.oldMid) {
        const end = d.p + d.oldMid.length;
        batch(() => {
          if (cm) st.sel = cm.markText(cm.posFromIndex(d.p), cm.posFromIndex(end), {className: "uf-ed-sel"});
          cursorAt(end);
        });
        await util.wait(T_SEL, ctx);
        if (gone()) return st.stop();
        batch(() => {
          if (st.sel) { st.sel.clear(); st.sel = null; }
          put(d.p, end, "");
          cursorAt(d.p);
        });
        await util.wait(T_DEL, ctx);
        if (gone()) return st.stop();
      }

      const ticks = ticksFor(d.newMid);
      let at = d.p;
      for (let i = 0; i < ticks.length; i++) {
        const t = ticks[i];
        batch(() => {
          put(at, at, t.text);
          at += t.text.length;
          cursorAt(at);
        });
        await util.wait(t.ms, ctx);
        if (gone()) return st.stop();
      }

      if (cm) batch(() => tint(cm.posFromIndex(d.p).line, cm.posFromIndex(d.p + d.newMid.length).line, ctx));
      await util.wait(T_HOLD, ctx);
      st.stop();
    }

    /* ---------- mark ---------- */
    async function applyMark(list, ctx) {
      const n = textNow().split("\n").length, seen = {};
      const lines = (Array.isArray(list) ? list : []).slice(0, 40)
        .filter(v => Number.isInteger(v) && v >= 1 && v <= n && !seen[v] && (seen[v] = true));
      batch(() => {
        clearMarks();
        markLines = lines;
        paintMarks();
        if (!lines.length) return;
        if (cm) cm.scrollIntoView({line: lines[0] - 1, ch: 0}, 60);
        else showPlainLine(lines[0] - 1);
      });
      if (util.moving(ctx)) await util.wait(T_MARK, ctx);
    }

    /* ---------- run + console ---------- */
    function line(kind, text) {
      if (out.childElementCount >= MAX_LINES) return;
      out.append(el("div", "uf-ed-line uf-ed-l-" + kind, text));
      out.scrollTop = out.scrollHeight;
    }
    function stopRun() {
      runId++;
      const j = job;
      job = null;
      if (!j) return;
      clearTimeout(j.timer);
      if (j.worker) { j.worker.onmessage = j.worker.onerror = null; j.worker.terminate(); }
      if (j.url) URL.revokeObjectURL(j.url);
      j.resolve();
    }
    /* Runs the file's current text, then the expression (null: just the file). Resolves when the result is on screen. */
    function run(expr) {
      stopRun();
      const id = runId;
      out.textContent = "";
      if (!canRun()) { line("note", LANGS[lang].label + " does not run in this view. Only JavaScript can run."); return Promise.resolve(); }
      const text = textNow();
      const ex = expr == null ? "" : String(expr).slice(0, 2000).replace(/[;\s]+$/, "");
      if (ex) line("prompt", "› " + ex);
      const src = PRELUDE + text + (ex
        ? '\n;try{__uf_post("value",__uf_fmt(\n' + ex + '\n))}catch(e){__uf_post("error",String(e))}\n'
        : '\n;__uf_post("done")\n');
      return new Promise(resolve => {
        const j = job = {resolve, timer: 0, worker: null, url: ""};
        const finish = (kind, msg) => {
          if (id !== runId || job !== j) return;
          line(kind, msg);
          stopRun();
        };
        try {
          j.url = URL.createObjectURL(new Blob([src], {type: "text/javascript"}));
          j.worker = new Worker(j.url);
        } catch (err) {
          finish("warn-note", "Running code is not available in this view");
          return;
        }
        j.worker.onmessage = ev => {
          if (id !== runId) return;
          const m = ev.data || {};
          if (m.t === "log") line(m.k === "warn" || m.k === "error" ? m.k : "log", String(m.v));
          else if (m.t === "value") finish("val", "→ " + m.v);
          else if (m.t === "done") finish("val", "→ ran with no errors");
          else if (m.t === "error") finish("err", "✕ " + m.v);
        };
        j.worker.onerror = ev => {
          if (ev && ev.preventDefault) ev.preventDefault();
          if (id !== runId) return;
          if (!ev || !ev.message) { finish("warn-note", "Running code is not available in this view"); return; }
          const ln = (ev.lineno || 0) - 1, total = text.split("\n").length;
          finish("err", "✕ " + String(ev.message).replace(/^Uncaught\s+/, "") + (ln >= 1 && ln <= total ? " (line " + ln + ")" : ""));
        };
        j.timer = setTimeout(() => finish("err", "✕ Stopped: ran longer than 2 seconds"), RUN_LIMIT);
      });
    }
    function pressRun() {
      if (!editable || !canRun()) return;
      run(lastExpr);
    }
    async function applyRun(expr, ctx) {
      lastExpr = expr == null || String(expr).trim() === "" ? null : String(expr);
      if (!util.moving(ctx)) { run(lastExpr); return; }
      runBtn.classList.remove("uf-ed-pressed");
      void runBtn.offsetWidth;
      runBtn.classList.add("uf-ed-pressed");
      await run(lastExpr);
      if (util.dead(ctx)) return;
      await util.wait(T_READ, ctx);
    }

    /* ---------- api ---------- */
    const api = {
      apply(action, ctx) {
        if (!action || typeof action !== "object") return Promise.resolve();
        need();
        if (action.edit && typeof action.edit === "object") return applyEdit(action.edit, ctx);
        if (action.mark) return applyMark(action.mark, ctx);
        if (action.run != null) return applyRun(action.run, ctx);
        return Promise.resolve();
      },
      /* ms the animated action takes at speed 1, measured against the editor's text right now. */
      estimate(action) {
        if (!action || typeof action !== "object") return 0;
        if (action.edit && typeof action.edit === "object") {
          const to = norm(action.edit.to), cur = textNow();
          if (cur === to) return 0;
          const d = diff(cur, to);
          return T_MOVE + (d.oldMid ? T_SEL + T_DEL : 0) + ticksFor(d.newMid).reduce((s, t) => s + t.ms, 0) + T_HOLD;
        }
        if (action.mark) return T_MARK;
        if (action.run != null) return T_RUN + T_READ;
        return 0;
      },
      reset() {
        abortAnim();
        stopRun();
        lang = "javascript"; file = "main.js"; fileGiven = false;
        batch(() => {
          clearMarks(); clearTint(); setActive(null);
          cm?.setOption("mode", LANGS.javascript.mode);
          put(0, textNow().length, "");
          if (cm) cm.scrollTo(0, 0); else plain.scrollTop = 0;
        });
        cm?.clearHistory();
        out.textContent = "";
        lastExpr = null;
        dirty = false;
        setTab();
        showNote();
      },
      setEditable(on) {
        on = !!on;
        abortAnim();
        if (on !== editable) {
          editable = on;
          cm?.setOption("readOnly", on ? false : "nocursor");
          if (on) cm?.clearHistory(); else setActive(null);
          if (on && draft) need();
        }
        showLive();
        showRun();
        showNote();
      },
      dirty() { return dirty; },
      getValue() { return textNow(); },
      getConsole() { return Array.prototype.map.call(out.children, n => n.textContent).join("\n"); },
      refresh() { cm?.refresh(); }
    };
    setTab();
    if (!U.lazy) need();
    return api;
  };
})();
