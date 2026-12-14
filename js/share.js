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
            rows.push(["p", `${labels.get(from)} → ${labels.get(to)}${condition}`]);
          }
          const connected = new Set(block.edges.flatMap(({from, to}) => [from, to]));
          for (const [id, label] of labels) {
            if (!connected.has(id)) rows.push(["p", label]);
          }
          if (block.hot) rows.push(["p", `Focus: ${labels.get(block.hot)}`]);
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

  U.share = {notes, markdown};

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
            span.innerHTML = U.util.inline(part.rich);   /* inline() escapes the text before adding <strong> and <code> */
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
        qrPanel.hidden = false;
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
    byId("ufDownloadNotes").onclick = () => {
      const lesson = currentLesson();
      const filename = lesson.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const href = URL.createObjectURL(new Blob([markdown(notes(lesson))], {type: "text/markdown;charset=utf-8"}));
      const link = document.createElement("a");
      link.href = href;
      link.download = (filename || "unfold-lesson") + ".md";
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      status.textContent = "Markdown download started.";
    };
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
