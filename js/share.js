(function () {
  const U = window.Unfold;
  const byId = id => document.getElementById(id);
  const hostedPlayer = "https://trepp-labs.github.io/unfold/";
  const fragmentPrefix = "#unfold-v1=";
  const shortPrefix = "#unfold-s1=";
  const importPrefix = "#unfold-import=";
  const publishRoute = "/api/unfold-share";
  const linkLimit = 12000;
  const scriptLimit = 128 * 1024;
  const shortScriptLimit = 1536 * 1024;
  const storedLimit = 1600 * 1024;
  const magic = new TextEncoder().encode("UFS1");
  // Version 40, byte mode, low error correction.
  const qrLinkLimit = 2953;
  let qrEncoder;

  function getQrEncoder() {
    if (!qrEncoder) {
      qrEncoder = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = new URL("vendor/qrcode/qrcode.js", document.baseURI).href;
        script.onload = () => resolve(window.qrcode);
        script.onerror = reject;
        document.head.appendChild(script);
      }).catch(error => {
        qrEncoder = null;
        throw error;
      });
    }
    return qrEncoder;
  }

  function isLocal() {
    return /^(localhost|127(?:\.\d+){3}|\[::1\])$/i.test(location.hostname);
  }

  function base64url(bytes) {
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) {
      text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function fromBase64url(text) {
    if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error("Invalid link");
    return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")),
      character => character.charCodeAt(0));
  }

  async function compressLesson(lesson) {
    const {title, kind, beats} = lesson;
    const data = new TextEncoder().encode(JSON.stringify({title, kind, beats}));
    if (data.length > shortScriptLimit) throw new RangeError();
    const compressed = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"));
    return {bytes: new Uint8Array(await new Response(compressed).arrayBuffer()), size: data.length};
  }

  async function readBytes(stream, limit) {
    const reader = stream.getReader(), chunks = [];
    let size = 0;
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) throw new RangeError();
        chunks.push(value);
      }
      return new Uint8Array(await new Blob(chunks).arrayBuffer());
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async function unpack(input, limit) {
    const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream("deflate"));
    const text = new TextDecoder("utf-8", {fatal: true}).decode(await readBytes(stream, limit));
    return JSON.parse(text);
  }

  const storedUrl = id => hostedPlayer + "lessons/" + id + ".bin";
  const checkedId = id => /^[A-Za-z0-9_-]{16}$/.test(id);

  async function createShort(bytes) {
    const keyData = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await crypto.subtle.importKey("raw", keyData, "AES-GCM", false, ["encrypt"]);
    const ciphertext = await crypto.subtle.encrypt({name: "AES-GCM", iv}, key, bytes);
    const response = await fetch(publishRoute, {
      method: "POST", headers: {"Content-Type": "application/octet-stream"},
      body: new Blob([magic, iv, ciphertext]),
    });
    const result = await response.json().catch(() => ({
      error: "Start desktop Unfold with Open Unfold.command to create short links."
    }));
    if (!response.ok || !checkedId(result.id)) throw new Error(result.error || "Could not save the lesson.");
    return {id: result.id, link: hostedPlayer + shortPrefix + result.id + "." + base64url(keyData)};
  }

  async function waitForPublished(id) {
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(storedUrl(id) + "?ready=" + Date.now(), {
          method: "HEAD", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(5000)
        });
        if (response.ok) return;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
    throw new Error("GitHub Pages is still publishing. Use Check short link again in a moment.");
  }

  U.isSharedLessonLink = hash => hash.startsWith(fragmentPrefix) ||
    hash.startsWith(shortPrefix) || (isLocal() && hash.startsWith(importPrefix));
  U.lessonPayload = async lesson => base64url((await compressLesson(lesson)).bytes);
  U.readSharedLesson = async hash => {
    if (hash.startsWith(shortPrefix)) {
      const match = /^([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/.exec(hash.slice(shortPrefix.length));
      if (!match) throw new Error("Invalid short link");
      const response = await fetch(storedUrl(match[1]), {
        credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error("Lesson unavailable");
      const bytes = await readBytes(response.body, storedLimit);
      if (bytes.length <= 32 || !magic.every((byte, index) => byte === bytes[index])) {
        throw new Error("Invalid encrypted lesson");
      }
      const key = await crypto.subtle.importKey("raw", fromBase64url(match[2]), "AES-GCM", false, ["decrypt"]);
      const input = await crypto.subtle.decrypt({name: "AES-GCM", iv: bytes.slice(4, 16)}, key, bytes.slice(16));
      return unpack(input, shortScriptLimit);
    }
    const desktop = isLocal() && hash.startsWith(importPrefix);
    const payload = hash.slice(desktop ? importPrefix.length : fragmentPrefix.length);
    if (payload.length > (desktop ? Math.ceil(storedLimit * 4 / 3) : linkLimit)) throw new Error("Invalid link");
    return unpack(fromBase64url(payload), desktop ? shortScriptLimit : scriptLimit);
  };

  /* Text the player shows through U.util.inline, so **bold** and `code` are formatting, not characters.
     A row's text is a string, or a list of strings and rich() parts when it mixes plain and formatted text. */
  const rich = text => ({rich: text});
  const joined = (parts, separator) => parts.flatMap((part, index) => index ? [separator, part] : [part]);

  function notes(lesson) {
    const rows = [["h1", lesson.title]];
    lesson.beats.forEach((beat, index) => {
      if (beat.chapter) rows.push(["h2", beat.chapter]);
      rows.push(["h3", "Step " + (index + 1)], ["p", beat.say]);
      for (const action of beat.do || []) {
        const block = action.show;
        if (action.edit) rows.push(["pre", action.edit.to]);
        if (block?.type === "title") {
          if (block.text) rows.push(["h4", block.text]);
          if (block.sub) rows.push(["p", [rich(block.sub)]]);
        }
        if (block?.type === "text" && block.text) rows.push(["p", [rich(block.text)]]);
        if (block?.type === "list") {
          (block.items || []).forEach((item, itemIndex) => {
            const lead = block.ordered ? `${itemIndex + 1}. ` : "• ";
            const suffix = itemIndex === block.hot ? " (focus)" : "";
            rows.push(["p", [lead, rich(item), suffix]]);
          });
        }
        if (block?.type === "chips") {
          const items = (block.items || []).map((item, itemIndex) => itemIndex === block.hot ? [rich(item), " (focus)"] : [rich(item)]);
          if (items.length) rows.push(["p", joined(items, " · ").flat()]);
        }
        if (block?.type === "callout" && block.text) {
          const tones = {good: "Remember", warn: "Careful", bad: "Watch out"};
          const label = tones[block.tone] || "Key idea";
          rows.push(["p", [`${label}: `, rich(block.text)]]);
        }
        if (block?.type === "big" && block.value) {
          rows.push(["p", [block.value, block.label].filter(Boolean).join(" — ")]);
        }
        if (block?.type === "quote" && block.text) {
          rows.push(["blockquote", ["“", rich(block.text), block.by ? `” — ${block.by}` : "”"]]);
        }
        if (block?.type === "table") {
          if (block.head?.length) rows.push(["h4", block.head.join(" | ")]);
          (block.rows || []).forEach((cells, rowIndex) => {
            const line = joined(cells.map(rich), " | ");
            rows.push(["p", rowIndex === block.hot ? [...line, " (focus)"] : line]);
          });
        }
        if (block?.type === "compare") {
          const sides = [block.left, block.right].filter(side => side?.label || side?.text);
          if (block.mono) {
            const fmt = side => [side.label, side.text].filter(Boolean).join(": ");
            if (sides.length) rows.push(["pre", sides.map(fmt).join("\n→\n")]);
          } else if (sides.length) {
            const fmt = side => side.label && side.text ? [`${side.label}: `, rich(side.text)] : side.text ? [rich(side.text)] : [side.label];
            rows.push(["p", joined(sides.map(fmt), " → ").flat()]);
          }
        }
        if (block?.type === "snippet") rows.push(["pre", block.lines.join("\n")]);
        if (block?.type === "diff") {
          rows.push(["h4", `${block.from ? block.from + " → " : ""}${block.file} (+${block.added} −${block.removed})`]);
          if (block.note) rows.push(["p", block.note]);
          for (const hunk of block.hunks) {
            const size = sign => hunk.lines.filter(line => line[0] === " " || line[0] === sign).length;
            rows.push(["pre", [`@@ -${hunk.oldStart},${size("-")} +${hunk.newStart},${size("+")} @@ ${hunk.section}`.trimEnd(), ...hunk.lines].join("\n")]);
          }
        }
        if (block?.type === "math") {
          rows.push(["pre", block.lines.map(line => typeof line === "string" ? line :
            [line.tex, line.note].filter(Boolean).join(" — ")).join("\n")]);
        }
        if (block?.type === "flow") rows.push(["p", block.nodes.join(" → ")]);
        if (block?.type === "nest") rows.push(["p", block.layers.join(" → ")]);
        if (block?.type === "branch") {
          const labels = new Map(block.nodes.map(({id, label}) => [id, label]));
          rows.push(["h4", "Decision paths"]);
          for (const {from, to, label} of block.edges) {
            const condition = label ? ` (${label})` : "";
            rows.push(["p", `${labels.get(from) ?? from} → ${labels.get(to) ?? to}${condition}`]);
          }
          const connected = new Set(block.edges.flatMap(({from, to}) => [from, to]));
          for (const [id, label] of labels) {
            if (!connected.has(id)) rows.push(["p", label]);
          }
          if (block.hot) rows.push(["p", `Focus: ${labels.get(block.hot) ?? block.hot}`]);
        }
        if (block?.type === "diagram") {
          rows.push(["h4", block.title || "Diagram"]);
          for (const {id, label, detail} of block.parts) {
            const name = id === block.hot ? `${label} (focus)` : label;
            rows.push(["p", [name, detail].filter(Boolean).join(" — ")]);
          }
        }
        if (block?.type === "chart") {
          rows.push(["h4", block.title || "Chart"]);
          const unit = block.unit ? ` ${block.unit}` : "";
          for (const {label, value} of block.items) rows.push(["p", `${label}: ${value}${unit}`]);
        }
        if (block?.type === "scene") {
          rows.push(["h4", "Scene"], ["p", block.asset]);
          if (block.caption) rows.push(["p", block.caption]);
        }
      }
    });
    return rows;
  }

  const escapeMarkdown = text => text
    .replace(/[\\\x60*_{}[\]#!~|<>+-]/g, "\\$&")
    .replace(/&(?=(?:#\d+|#x[\da-f]+|[a-z][\da-z]+);)/gi, "\\&");
  // The same patterns, in the same order, as U.util.inline. A code span keeps its text as typed.
  const codeMarkdown = text => text.split(/(\x60[^\x60]+\x60)/).map((part, index) => index % 2 ? part : escapeMarkdown(part)).join("");
  const richMarkdown = text => text.split(/(\*\*[^*]+\*\*)/).map((part, index) =>
    index % 2 ? "**" + codeMarkdown(part.slice(2, -2)) + "**" : codeMarkdown(part)).join("");

  function markdown(rows) {
    const headings = {h1: "# ", h2: "## ", h3: "### ", h4: "#### ", blockquote: "> "};
    return rows.map(([tag, text]) => {
      if (tag === "pre") {
        const fence = String.fromCharCode(96).repeat(
          Math.max(3, ...[...text.matchAll(/\x60+/g)].map(match => match[0].length + 1))
        );
        return [fence, text, fence].join("\n");
      }
      const escaped = [].concat(text).map(part => {
        const formatted = !!part && typeof part === "object";
        const line = String((formatted ? part.rich : part) ?? "").replace(/[ \t\f\v\r]*\n[ \t\f\v\r\n]*/g, " ");
        return formatted ? richMarkdown(line) : escapeMarkdown(line);
      }).join("");
      return (headings[tag] || "") + escaped;
    }).join("\n\n") + "\n";
  }

  function sanitizeForExport(lesson) {
    const clean = U.generation?.cleanScript
      ? U.generation.stripRunActions(U.generation.cleanScript({ ...lesson, shared: true }))
      : {
          kind: String(lesson?.kind || "Idea"),
          title: String(lesson?.title || "Unfold Lesson"),
          beats: Array.isArray(lesson?.beats) ? lesson.beats : [],
        };
    return { kind: clean.kind, title: clean.title, beats: clean.beats };
  }

  function escapeJsonForScript(obj) {
    return JSON.stringify(obj)
      .replace(/</g, "\\u003c")
      .replace(/>/g, "\\u003e")
      .replace(/&/g, "\\u0026")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
  }

  function standaloneHtml(lesson) {
    const data = sanitizeForExport(lesson);
    const review = U.diffReview?.lessonReview(data);
    const titleEsc = U.util.esc(data.title);
    const jsonPayload = escapeJsonForScript(data);
    return [
      "<!DOCTYPE html>",
      '<html lang="en">',
      "<head>",
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">`,
      `<title>${titleEsc} — Unfold</title>`,
      "<style>",
      ":root{color-scheme:dark;--bg:#060a14;--stage:#0b1120;--panel:#111a2e;--panel2:#16213a;--ink:#eaf0fb;--soft:#9aa8c7;--rule:#24304f;--accent:#7fa8ff;--accent-ink:#06122e;--mark:#ffd84a;--mark-ink:#2b2100;--good:#5fd3a2;--warn:#f2bd62;--bad:#ff7d86}",
      "*{box-sizing:border-box}[hidden]{display:none!important}",
      "body{margin:0;min-height:100vh;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}",
      ".wrap{max-width:980px;margin:0 auto;padding:20px 16px 40px;display:flex;flex-direction:column;gap:14px}",
      ".player{background:var(--panel);border:1px solid var(--rule);border-radius:12px;overflow:hidden}",
      ".head{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--rule)}",
      ".kind{font:600 11px/1 ui-monospace,Menlo,monospace;text-transform:uppercase;letter-spacing:.1em;color:var(--accent);border-left:2px solid var(--accent);padding:3px 0 3px 8px}",
      "h1{margin:0;flex:1 1 200px;font-size:22px;line-height:1.25}",
      ".chap-tag{font-size:13px;color:var(--soft)}",
      ".stage{display:grid;grid-template-columns:1fr;min-height:280px;background:var(--stage);border-bottom:1px solid var(--rule)}",
      ".stage.has-code{grid-template-columns:minmax(0,1.15fr) minmax(0,1fr)}",
      ".code-pane{border-right:1px solid var(--rule);padding:16px;overflow:auto;background:#080d1a}",
      ".code-file{font:600 12px/1.2 ui-monospace,Menlo,monospace;color:var(--soft);margin:0 0 10px}",
      ".code-pre{margin:0;font:13.5px/1.55 ui-monospace,Menlo,monospace;white-space:pre;overflow-x:auto;color:var(--ink)}",
      ".board{min-width:0;padding:24px;display:flex;flex-direction:column;justify-content:center;gap:14px;overflow-wrap:anywhere}",
      ".blk{padding:12px 14px;border:1px solid var(--rule);border-radius:10px;background:var(--panel)}",
      ".blk.old{opacity:.72}.blk h2{margin:0 0 4px;font-size:24px;line-height:1.2}.blk p{margin:0}",
      ".blk code{font:13.5px/1.4 ui-monospace,Menlo,monospace;background:var(--panel2);padding:1px 5px;border-radius:4px}",
      ".blk ul,.blk ol{margin:0;padding-left:20px;display:grid;gap:6px}.blk li.hot{color:var(--mark);font-weight:600}",
      ".chips{display:flex;flex-wrap:wrap;gap:6px;list-style:none;padding:0;margin:0}",
      ".chips li{padding:4px 10px;border:1px solid var(--rule);border-radius:999px;font-size:13.5px}.chips li.hot{background:var(--mark);color:var(--mark-ink);border-color:transparent;font-weight:600}",
      ".callout{border-left:3px solid var(--accent)}.callout.good{border-left-color:var(--good)}.callout.warn{border-left-color:var(--warn)}.callout.bad{border-left-color:var(--bad)}",
      ".label{display:block;font:600 11px/1.2 ui-monospace,Menlo,monospace;text-transform:uppercase;letter-spacing:.08em;color:var(--soft);margin-bottom:6px}",
      ".big-val{font-size:40px;font-weight:700;line-height:1.1;color:var(--accent)}",
      "blockquote{margin:0;font-style:italic;border-left:2px solid var(--accent);padding-left:12px}",
      ".tbl{width:100%;border-collapse:collapse;font-size:14px}.tbl th,.tbl td{padding:6px 8px;border-bottom:1px solid var(--rule);text-align:left}.tbl tr.hot{background:var(--panel2);color:var(--mark)}",
      ".cmp{display:grid;grid-template-columns:1fr 1fr;gap:10px}.cmp-box{padding:10px;border:1px solid var(--rule);border-radius:8px;background:var(--stage)}",
      ".cmp-box pre{margin:4px 0 0;white-space:pre-wrap;font:13px/1.45 ui-monospace,Menlo,monospace}",
      ".uf-review{padding:0 16px;border-top:1px solid var(--rule);font-size:14px}.uf-review summary{cursor:pointer;padding:12px 0;color:var(--accent);font-weight:600}.uf-review button{margin-right:10px;min-height:44px}.uf-review pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:30vh;overflow:auto;font:13px/1.6 monospace}",
      ".diff{padding:0;max-height:65vh;overflow:auto;font:13px/1.6 ui-monospace,Menlo,monospace}.diff>.label,.diff>p{margin:12px 14px}.diff .label{text-transform:none;letter-spacing:0;font-size:13px;line-height:1.5;color:var(--ink)}",
      ".at{padding:4px 14px;background:var(--panel2);color:var(--soft)}.ln{display:grid;grid-template-columns:4ch 4ch 1ch minmax(0,1fr);gap:0 8px;padding:0 10px}.ln span{white-space:pre-wrap}.ln .no{color:var(--soft);text-align:right;user-select:none}",
      ".ln.add{background:#5fd3a21f}.ln.del{background:#ff7d8624}.ln.add .sg{color:var(--good)}.ln.del .sg{color:var(--bad)}",
      ".caption{display:flex;align-items:flex-start;gap:14px;padding:14px 18px 8px}",
      ".count{font:12px/1.6 ui-monospace,Menlo,monospace;color:var(--soft);white-space:nowrap}",
      ".caption p{margin:0;flex:1;font-size:17.5px;line-height:1.45;min-height:2.9em}",
      ".w-dim{color:var(--soft)}.w-cur{color:var(--ink);text-decoration:underline;text-decoration-color:var(--accent);text-underline-offset:.18em}",
      ".timeline{display:flex;gap:10px;padding:4px 18px 8px;overflow-x:auto}",
      ".chap{flex:1 1 0;min-width:64px;display:flex;flex-direction:column;gap:4px}",
      ".chap-btn{background:none;border:0;padding:4px 0;text-align:left;font:600 10.5px/1.3 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--soft);cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".chap-btn[aria-current=true]{color:var(--ink)}",
      ".segs{display:flex;gap:3px}",
      ".seg{flex:1;min-width:12px;height:26px;padding:0;background:none;border:0;cursor:pointer;display:grid;align-items:center}",
      ".seg::before{content:'';display:block;height:8px;border-radius:4px;background:var(--rule)}",
      ".seg.done::before{background:var(--accent)}.seg.cur::before{height:12px;background:var(--mark)}",
      ".bar{display:flex;flex-wrap:wrap;gap:8px;padding:8px 18px 16px;align-items:center}",
      ".btn{min-height:44px;padding:0 14px;border-radius:8px;border:1px solid var(--rule);background:var(--panel2);color:var(--ink);font:600 14px/1 inherit;cursor:pointer}",
      ".btn.primary{background:var(--accent);color:var(--accent-ink);border-color:transparent;min-width:110px}",
      ".btn[aria-pressed=true]{background:var(--mark);color:var(--mark-ink);border-color:transparent}",
      ".btn:disabled{opacity:.45;cursor:not-allowed}.spacer{flex:1}",
      ".foot{font-size:12.5px;color:var(--soft);text-align:center}",
      "@media (max-width:760px){.stage.has-code{grid-template-columns:1fr}.code-pane{border-right:0;border-bottom:1px solid var(--rule)}.cmp{grid-template-columns:1fr}.seg,.chap-btn{min-height:44px}}",
      "@media (prefers-reduced-motion:reduce){*{transition:none!important}}",
      "</style>",
      "</head>",
      "<body>",
      '<div class="wrap">',
      '<main class="player" aria-label="Unfold standalone lesson">',
      '<header class="head"><span class="kind" id="ufKind"></span><h1 id="ufTitle"></h1><span class="chap-tag" id="ufChapter"></span></header>',
      review ? '<div id="ufReview"></div>' : "",
      '<div class="stage" id="ufStage"><div class="code-pane" id="ufCodePane" hidden><p class="code-file" id="ufCodeFile"></p><pre class="code-pre" id="ufCode"></pre></div><div class="board" id="ufBoard"></div></div>',
      '<div class="caption"><span class="count" id="ufCount">1 / 1</span><p id="ufCaption" aria-live="polite"></p></div>',
      '<div class="timeline" id="ufTimeline" role="group" aria-label="Chapters and steps"></div>',
      '<div class="bar">',
      '<button class="btn primary" id="ufPlay" type="button">Play</button>',
      '<button class="btn" id="ufBack" type="button">Back</button>',
      '<button class="btn" id="ufNext" type="button">Next</button>',
      '<button class="btn" id="ufReplay" type="button">Replay step</button>',
      '<span class="spacer"></span>',
      '<button class="btn" id="ufSpeed" type="button">1×</button>',
      '<button class="btn" id="ufVoice" type="button" aria-pressed="false">Voice off</button>',
      "</div>",
      "</main>",
      '<p class="foot">Exported from Unfold · Works completely offline · Space to play/pause, ←/→ to step</p>',
      "</div>",
      `<script type="application/json" id="unfold-data">${jsonPayload}</script>`,
      "<script>",
      "(function(){",
      "'use strict';",
      "const data=JSON.parse(document.getElementById('unfold-data').textContent);",
      "const $=id=>document.getElementById(id);",
      "const el=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e;};",
      "function renderInline(node,s){",
      "const text=String(s==null?'':s);",
      "const addCode=(p,ch)=>{let pos=0;for(const m of ch.matchAll(/`([^`]+)`/g)){if(m.index>pos)p.append(document.createTextNode(ch.slice(pos,m.index)));p.append(el('code','',m[1]));pos=m.index+m[0].length;}if(pos<ch.length)p.append(document.createTextNode(ch.slice(pos)));};",
      "node.textContent='';let pos=0;for(const m of text.matchAll(/\\*\\*([^*]+)\\*\\*/g)){if(m.index>pos)addCode(node,text.slice(pos,m.index));const st=el('strong');addCode(st,m[1]);node.append(st);pos=m.index+m[0].length;}if(pos<text.length)addCode(node,text.slice(pos));return node;",
      "}",
      "const beats=data.beats||[];$('ufKind').textContent=data.kind||'Idea';$('ufTitle').textContent=data.title||'Unfold Lesson';",
      review ? `(${U.diffReview.renderReview})($('ufReview'),${escapeJsonForScript(review)});` : "",
      "const hasCode=beats.some(b=>(b.do||[]).some(a=>a.edit));if(hasCode){$('ufStage').classList.add('has-code');$('ufCodePane').hidden=false;}",
      "const chapters=[];beats.forEach((b,i)=>{if(b.chapter||!chapters.length)chapters.push({name:b.chapter||'Start',from:i,n:0});chapters[chapters.length-1].n++;});",
      "const tl=$('ufTimeline');chapters.forEach(ch=>{const c=el('div','chap');c.style.flexGrow=ch.n;c.dataset.from=ch.from;c.dataset.n=ch.n;const cb=el('button','chap-btn',ch.name);cb.type='button';cb.onclick=()=>go(ch.from);c.append(cb);const sg=el('div','segs');for(let k=ch.from;k<ch.from+ch.n;k++){const b=el('button','seg');b.type='button';b.dataset.k=k;b.setAttribute('aria-label','Step '+(k+1)+': '+beats[k].say);b.onclick=()=>go(k);sg.append(b);}c.append(sg);tl.append(c);});",
      "function renderBlock(b){",
      "const box=el('div','blk');if(!b||typeof b!=='object')return box;",
      "if(b.type==='title'){box.append(el('h2','',b.text));if(b.sub)box.append(renderInline(el('p'),b.sub));}",
      "else if(b.type==='text'){box.append(renderInline(el('p'),b.text));}",
      "else if(b.type==='list'){const lst=el(b.ordered?'ol':'ul');(b.items||[]).forEach((it,i)=>{const li=renderInline(el('li',i===b.hot?'hot':''),it);lst.append(li);});box.append(lst);}",
      "else if(b.type==='chips'){const ul=el('ul','chips');(b.items||[]).forEach((it,i)=>ul.append(renderInline(el('li',i===b.hot?'hot':''),it)));box.append(ul);}",
      "else if(b.type==='callout'){box.classList.add('callout');if(b.tone)box.classList.add(b.tone);const names={good:'Remember',warn:'Careful',bad:'Watch out'};box.append(el('span','label',names[b.tone]||'Key idea'),renderInline(el('p'),b.text));}",
      "else if(b.type==='big'){box.append(el('div','big-val',b.value));if(b.label)box.append(el('span','label',b.label));}",
      "else if(b.type==='quote'){box.append(renderInline(el('blockquote'),b.text));if(b.by)box.append(el('span','label','— '+b.by));}",
      "else if(b.type==='table'){const t=el('table','tbl');if(b.head&&b.head.length){const tr=el('tr');b.head.forEach(h=>tr.append(el('th','',h)));t.append(tr);}(b.rows||[]).forEach((r,i)=>{const tr=el('tr',i===b.hot?'hot':'');r.forEach(c=>tr.append(renderInline(el('td'),c)));t.append(tr);});box.append(t);}",
      "else if(b.type==='compare'){const g=el('div','cmp');[b.left,b.right].forEach(s=>{if(!s)return;const d=el('div','cmp-box');if(s.label)d.append(el('span','label',s.label));d.append(b.mono?el('pre','',s.text):renderInline(el('p'),s.text));g.append(d);});box.append(g);}",
      "else if(b.type==='snippet'){box.append(el('pre','code-pre',(b.lines||[]).join(String.fromCharCode(10))));}",
      "else if(b.type==='diff'){box.classList.add('diff');box.tabIndex=0;box.append(el('strong','label',(b.from?b.from+' → ':'')+b.file+'  +'+b.added+' −'+b.removed));if(b.note)box.append(el('p','',b.note));",
      "for(const h of b.hunks){box.append(el('div','at','Line '+(h.newStart||h.oldStart)+(h.section?' · '+h.section:'')));let o=h.oldStart,n=h.newStart;for(const l of h.lines){const s=l[0],r=el('div','ln'+(s==='+'?' add':s==='-'?' del':''));r.append(el('span','no',s===' '||s==='-'?o++:''),el('span','no',s===' '||s==='+'?n++:''),el('span','sg',s),el('span','',l.slice(1)));box.append(r);}}}",
      "else if(b.type==='math'){box.append(el('pre','code-pre',(b.lines||[]).map(l=>typeof l==='string'?l:[l.tex,l.note].filter(Boolean).join(' — ')).join(String.fromCharCode(10))));}",
      "else if(b.type==='flow'){box.append(el('p','',(b.nodes||[]).join(' → ')));}",
      "else if(b.type==='nest'){box.append(el('p','',(b.layers||[]).join(' → ')));}",
      "else if(b.type==='branch'){box.append(el('span','label','Decision paths'));const m=new Map((b.nodes||[]).map(n=>[n.id,n.label]));(b.edges||[]).forEach(e=>box.append(el('p','',(m.get(e.from)||e.from)+' → '+(m.get(e.to)||e.to)+(e.label?' ('+e.label+')':''))));}",
      "else if(b.type==='diagram'){box.append(el('span','label',b.title||'Diagram'));(b.parts||[]).forEach(p=>box.append(el('p','',p.label+(p.detail?' — '+p.detail:''))));}",
      "else if(b.type==='chart'){box.append(el('span','label',b.title||'Chart'));(b.items||[]).forEach(it=>box.append(el('p','',it.label+': '+it.value+(b.unit?' '+b.unit:''))));}",
      "else if(b.type==='scene'){box.append(el('span','label','Scene'),el('p','',b.caption||b.asset||''));}",
      "return box;}",
      "let idx=0,playing=false,tok=0,speed=1,voiceOn=false;const speeds=[1,1.25,1.5,0.75];",
      "const synth=typeof speechSynthesis!=='undefined'?speechSynthesis:null;",
      "if(!synth||typeof SpeechSynthesisUtterance==='undefined'){$('ufVoice').disabled=true;$('ufVoice').textContent='Voice unavailable';}",
      "function stopSpeech(){if(synth)try{synth.cancel();}catch{}}",
      "function setCap(text,dim){const p=$('ufCaption');p.textContent='';const spans=[];String(text||'').split(/\\s+/).filter(Boolean).forEach((w,i)=>{if(i)p.append(' ');const s=el('span',dim?'w-dim':'',w);p.append(s);spans.push(s);});return spans;}",
      "function hi(spans,at){spans.forEach((s,i)=>{s.classList.toggle('w-dim',i>at);s.classList.toggle('w-cur',i===at);});}",
      "function renderAt(k){",
      "const board=$('ufBoard');board.textContent='';const on=new Map();let first=0;if(!hasCode){for(let j=k;j>0;j--)if(beats[j].chapter){first=j;break;}}let code='',file='';",
      "for(let j=first;j<=k;j++){if(beats[j].chapter){board.textContent='';on.clear();}for(const a of beats[j].do||[]){if(a.edit){code=a.edit.to||'';if(a.edit.file)file=a.edit.file;}else if(a.show){const n=renderBlock(a.show);const old=a.show.id&&on.get(a.show.id);if(old&&old.isConnected)old.replaceWith(n);else board.append(n);if(a.show.id)on.set(a.show.id,n);[...board.children].forEach(c=>c.classList.toggle('old',c!==n));}else if(a.hide&&on.has(a.hide)){on.get(a.hide).remove();on.delete(a.hide);}}}",
      "if(hasCode){$('ufCode').textContent=code;$('ufCodeFile').textContent=file||'code';}",
      "}",
      "function ui(){",
      "$('ufCount').textContent=(idx+1)+' / '+beats.length;",
      "$('ufPlay').textContent=playing?'Pause':(idx>=beats.length-1?'Replay':'Play');",
      "$('ufBack').disabled=idx===0;$('ufNext').disabled=idx>=beats.length-1;",
      "document.querySelectorAll('.chap').forEach(c=>{const f=+c.dataset.from,n=+c.dataset.n,on=idx>=f&&idx<f+n;c.firstChild.setAttribute('aria-current',on?'true':'false');if(on)$('ufChapter').textContent=c.firstChild.textContent;});",
      "document.querySelectorAll('.seg').forEach(s=>{const k=+s.dataset.k;s.classList.toggle('done',k<idx);s.classList.toggle('cur',k===idx);if(k===idx)tl.scrollLeft=s.offsetLeft-tl.offsetLeft-(tl.clientWidth-s.offsetWidth)/2;});",
      "}",
      "function go(k){tok++;playing=false;stopSpeech();idx=Math.max(0,Math.min(beats.length-1,k));renderAt(idx);setCap(beats[idx]?.say||'',false);ui();}",
      "function speakBeat(text,spans,my){",
      "const dur=Math.max(1800,(spans.length/2.7)*1000/speed+350);let gotB=false;const t0=performance.now();",
      "const tick=()=>{if(tok!==my||gotB)return;const f=Math.min(1,(performance.now()-t0)/dur);hi(spans,Math.min(spans.length-1,Math.floor(f*spans.length)));if(f<1)requestAnimationFrame(tick);};requestAnimationFrame(tick);",
      "const finishSilent=()=>{const rem=Math.max(0,dur-(performance.now()-t0));gotB=false;requestAnimationFrame(tick);return new Promise(r=>setTimeout(()=>{if(tok===my)spans.forEach(s=>s.classList.remove('w-dim','w-cur'));r(tok===my);},rem));};",
      "if(!voiceOn||!synth)return finishSilent();",
      "return new Promise(r=>{stopSpeech();const u=new SpeechSynthesisUtterance(text);u.rate=speed;const offs=[];const re=/\\S+/g;let m;while((m=re.exec(text))!==null)offs.push(m.index);",
      "let done=false;const fin=spoken=>{if(done)return;done=true;clearTimeout(wd);u.onend=u.onerror=u.onboundary=null;if(tok!==my){r(false);return;}if(spoken){spans.forEach(s=>s.classList.remove('w-dim','w-cur'));r(true);}else finishSilent().then(r);};",
      "u.onboundary=e=>{if(tok!==my||typeof e.charIndex!=='number')return;gotB=true;let w=0;for(let i=0;i<offs.length;i++){if(offs[i]<=e.charIndex)w=i;else break;}hi(spans,w);};",
      "u.onend=()=>fin(true);u.onerror=()=>fin(false);const wd=setTimeout(()=>fin(true),dur*2+3000);try{synth.speak(u);}catch{fin(false);}});",
      "}",
      "async function play(startAt){if(playing)return;playing=true;const my=++tok;let k=startAt!=null?startAt:(idx>=beats.length-1?0:idx);ui();try{while(playing&&tok===my&&k<beats.length){idx=k;renderAt(idx);ui();const spans=setCap(beats[idx].say,true);const ok=await speakBeat(beats[idx].say,spans,my);if(!ok||tok!==my)return;k++;if(k<beats.length)await new Promise(r=>setTimeout(r,320/speed));}}finally{if(tok===my){playing=false;ui();}}}",
      "$('ufPlay').onclick=()=>{if(playing){tok++;playing=false;stopSpeech();setCap(beats[idx]?.say||'',false);ui();}else play(idx>=beats.length-1?0:idx);};",
      "$('ufBack').onclick=()=>go(idx-1);$('ufNext').onclick=()=>go(idx+1);$('ufReplay').onclick=()=>{tok++;playing=false;play(idx);};",
      "$('ufSpeed').onclick=()=>{speed=speeds[(speeds.indexOf(speed)+1)%speeds.length];$('ufSpeed').textContent=speed+'×';};",
      "$('ufVoice').onclick=()=>{voiceOn=!voiceOn;$('ufVoice').setAttribute('aria-pressed',String(voiceOn));$('ufVoice').textContent=voiceOn?'Voice on':'Voice off';if(!voiceOn)stopSpeech();};",
      "document.addEventListener('keydown',e=>{if(e.metaKey||e.ctrlKey||e.altKey)return;if(e.key===' '&&!e.target.closest('button,summary')){e.preventDefault();$('ufPlay').click();}else if(e.key==='ArrowRight')go(idx+1);else if(e.key==='ArrowLeft')go(idx-1);});",
      "const sp=new URLSearchParams(location.search).get('step');const initStep=/^[1-9][0-9]*$/.test(sp||'')?Math.min(beats.length-1,Number(sp)-1):0;go(initStep);",
      "})();",
      "</script>",
      "</body>",
      "</html>",
    ].join("\n");
  }

  function download(lesson, content, mime, ext) {
    const filename = lesson.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const href = URL.createObjectURL(new Blob([content], {type: mime}));
    const link = document.createElement("a");
    link.href = href;
    link.download = (filename || "unfold-lesson") + ext;
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  U.share = {notes, markdown, sanitizeForExport, standaloneHtml, download};

  U.setupSharing = (currentLesson, currentIndex, pauseSound, currentStep) => {
    const dialog = byId("ufShareDialog"), status = byId("ufShareStatus");
    const printArea = byId("ufPrintLesson"), copyLink = byId("ufCopyLink");
    const note = byId("ufShareNote"), manualLink = byId("ufManualLink");
    const qrPanel = byId("ufLessonQr"), qrImage = byId("ufLessonQrImage");
    const qrDownload = byId("ufLessonQrDownload"), qrStatus = byId("ufLessonQrStatus");
    const create = byId("ufCreateShort");
    const shortNote = byId("ufShortNote"), shortLinks = new WeakMap();
    let preparedLink = "", preparedBytes, opening = 0;
    async function showQr() {
      if (!dialog.open || !qrPanel.open || !qrImage.hidden || create.disabled) return;
      const link = preparedLink, request = opening;
      if (!link || link.length > qrLinkLimit) {
        qrStatus.textContent = "This lesson is too large for one QR code." +
          (preparedBytes && isLocal() ? " Use Create short link above." : " Download the lesson notes instead.");
        return;
      }
      qrStatus.textContent = "Making the QR code…";
      try {
        const encoder = await getQrEncoder();
        if (request !== opening || !dialog.open || !qrPanel.open) return;
        const qr = encoder(0, link.length <= 2331 ? "M" : "L");
        qr.addData(link, "Byte");
        qr.make();
        qrImage.src = qrDownload.href = qr.createDataURL(6, 24);
        qrImage.hidden = qrDownload.hidden = false;
        qrStatus.textContent = "";
      } catch {
        if (request === opening) qrStatus.textContent = "The QR code couldn’t load. Use Copy lesson link.";
      }
    }
    qrPanel.ontoggle = showQr;
    // Offer a short link beside Copy lesson link when the direct link is missing or too long for a QR code.
    function showShort() {
      const needed = !!preparedBytes && (!preparedLink || preparedLink.length > qrLinkLimit);
      create.hidden = shortNote.hidden = !needed || !isLocal();
    }
    function printNotes() {
      printArea.replaceChildren(...notes(currentLesson()).map(([tag, value]) => {
        const row = U.util.el(tag);
        for (const part of [].concat(value)) {
          if (!part || typeof part !== "object") row.append(part ?? "");
          else {
            const span = U.util.el("span");
            U.util.renderInline(span, part.rich);
            row.append(...span.childNodes);
          }
        }
        return row;
      }));
    }
    function demoLink() {
      const local = !/^https?:$/.test(location.protocol) ||
        /^(localhost|127(?:\.\d+){3}|\[::1\])$/i.test(location.hostname);
      const url = new URL(local ? hostedPlayer : location.origin + location.pathname);
      url.searchParams.set("lesson", String(currentIndex() + 1));
      const step = typeof currentStep === "function" ? currentStep() : 0;
      if (Number.isInteger(step) && step > 0) url.searchParams.set("step", String(step + 1));
      return url.href;
    }
    U.share.demoLink = demoLink;
    // A lesson link opens at the step on screen, as demoLink does for built-in lessons.
    function atStep(link) {
      const step = typeof currentStep === "function" ? currentStep() : 0;
      if (!link || !Number.isInteger(step) || step < 1) return link;
      const url = new URL(link);
      url.searchParams.set("step", String(step + 1));
      return url.href;
    }
    async function copy(text, message, exposeLink = false) {
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = message;
      } catch {
        if (exposeLink) {
          manualLink.value = text;
          manualLink.hidden = false;
          manualLink.focus();
          manualLink.select();
          status.textContent = "Select and copy the lesson link.";
        } else status.textContent = "Clipboard unavailable.";
      }
    }
    function emailDraft(lesson, link) {
      const body = [lesson.title, ...lesson.beats.slice(0, 3).map(beat => beat.say)];
      if (link && link.length < 1400) body.push(link);
      else if (link) body.push("Paste the copied lesson link here.");
      else body.push("Attach the downloaded lesson notes to share the full lesson.");
      byId("ufEmailNotes").href = "mailto:?subject=" + encodeURIComponent(lesson.title) +
        "&body=" + encodeURIComponent(body.join("\n\n"));
    }
    byId("ufShare").onclick = async () => {
      pauseSound();
      const request = ++opening;
      status.textContent = "";
      manualLink.hidden = true;
      preparedBytes = null;
      create.disabled = false;
      create.hidden = shortNote.hidden = true;
      create.textContent = "Create short link";
      qrPanel.open = false;
      qrImage.hidden = qrDownload.hidden = true;
      qrImage.removeAttribute("src");
      qrDownload.removeAttribute("href");
      qrStatus.textContent = "";
      const lesson = currentLesson(), custom = currentIndex() >= U.builtinLessons.length;
      byId("ufShareLesson").textContent = lesson.title;
      // Only the lesson opened from the address (shared, not one of yours) is the one its short link holds.
      const existingShort = lesson.shared && !lesson.mine && location.hash.startsWith(shortPrefix);
      preparedLink = lesson.localPreview ? "" : existingShort ? atStep(hostedPlayer + location.hash) : custom ? "" : demoLink();
      copyLink.disabled = !preparedLink;
      qrPanel.hidden = !preparedLink;
      note.textContent = lesson.localPreview ? "This preview is available in this copy of Unfold. Download the notes to share the explanation." :
        custom ? "The link includes this lesson’s text and code." : "";
      emailDraft(lesson, preparedLink);
      dialog.showModal();
      if (!custom || existingShort) return;
      try {
        const {bytes, size} = await compressLesson(lesson);
        const payload = base64url(bytes);
        if (request !== opening || !dialog.open) return;
        preparedBytes = bytes;
        const saved = shortLinks.get(lesson);
        preparedLink = atStep(saved?.ready ? saved.link :
          size <= scriptLimit && payload.length <= linkLimit ? hostedPlayer + fragmentPrefix + payload : "");
        if (saved && !saved.ready) create.textContent = "Check short link again";
        copyLink.disabled = !preparedLink;
        qrPanel.hidden = !preparedLink && !isLocal();
        if (!preparedLink) note.textContent = isLocal() ? "Use a short link or download the lesson notes." : "Download the lesson notes to share this lesson.";
        showShort();
        emailDraft(lesson, preparedLink);
      } catch (error) {
        if (request !== opening || !dialog.open) return;
        note.textContent = error instanceof RangeError ?
          "This lesson is too large for a link. Download Markdown or save a PDF." :
          "A share link is unavailable here. Download Markdown or save a PDF.";
      }
    };
    create.onclick = async () => {
      const lesson = currentLesson(), bytes = preparedBytes, request = opening;
      if (!bytes || !isLocal()) return;
      create.disabled = true;
      try {
        let entry = shortLinks.get(lesson);
        if (!entry) {
          qrStatus.textContent = "Saving the encrypted lesson…";
          entry = await createShort(bytes);
          shortLinks.set(lesson, entry);
        }
        if (request === opening) qrStatus.textContent = "Waiting for the link to go live…";
        await waitForPublished(entry.id);
        entry.ready = true;
        if (request !== opening || !dialog.open) return;
        preparedLink = atStep(entry.link);
        copyLink.disabled = false;
        create.disabled = false;
        const focused = document.activeElement === create;
        showShort();
        if (focused) copyLink.focus();
        note.textContent = "Anyone with the short link can open this lesson.";
        emailDraft(lesson, preparedLink);
        showQr();
      } catch (error) {
        if (request !== opening) return;
        create.disabled = false;
        if (shortLinks.has(lesson)) create.textContent = "Check short link again";
        qrStatus.textContent = error.message;
      }
    };
    function downloadBlob(content, mime, ext, label) {
      download(currentLesson(), content, mime, ext);
      status.textContent = label + " download started.";
    }
    byId("ufDownloadNotes").onclick = () => {
      downloadBlob(markdown(notes(currentLesson())), "text/markdown;charset=utf-8", ".md", "Markdown");
    };
    const downloadJsonBtn = byId("ufDownloadJson");
    if (downloadJsonBtn) {
      downloadJsonBtn.onclick = () => {
        downloadBlob(JSON.stringify(sanitizeForExport(currentLesson()), null, 2) + "\n", "application/json;charset=utf-8", ".unfold.json", "Lesson JSON");
      };
    }
    const downloadHtmlBtn = byId("ufDownloadHtml");
    if (downloadHtmlBtn) {
      downloadHtmlBtn.onclick = () => {
        downloadBlob(standaloneHtml(currentLesson()), "text/html;charset=utf-8", ".html", "Standalone HTML");
      };
    }
    window.addEventListener("beforeprint", printNotes);
    byId("ufPrintNotes").onclick = () => {
      dialog.close();
      printNotes();
      window.print();
    };
    copyLink.onclick = () => copy(preparedLink, "Lesson link copied.", true);
    byId("ufCopy").onclick = () => copy(JSON.stringify(currentLesson(), null, 2), "Script JSON copied.");
  };
})();
