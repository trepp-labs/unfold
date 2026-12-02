(function () {
  const U = window.Unfold;
  const byId = id => document.getElementById(id);
  const hostedPlayer = "https://trepp-labs.github.io/unfold/";
  const fragmentPrefix = "#unfold-v1=";
  const linkLimit = 12000;
  const scriptLimit = 128 * 1024;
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

  async function shareCustom(lesson) {
    const {title, kind, beats} = lesson;
    const data = new TextEncoder().encode(JSON.stringify({title, kind, beats}));
    if (data.length > scriptLimit) throw new RangeError();
    const compressed = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"));
    const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
    const payload = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    if (payload.length > linkLimit) throw new RangeError();
    return hostedPlayer + fragmentPrefix + payload;
  }

  U.isSharedLessonLink = hash => hash.startsWith(fragmentPrefix);
  U.readSharedLesson = async hash => {
    const payload = hash.slice(fragmentPrefix.length);
    if (payload.length > linkLimit || !/^[A-Za-z0-9_-]+$/.test(payload)) throw new Error("Invalid link");
    const input = Uint8Array.from(atob(payload.replace(/-/g, "+").replace(/_/g, "/")),
      character => character.charCodeAt(0));
    const reader = new Blob([input]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
    const decoder = new TextDecoder("utf-8", {fatal: true});
    let size = 0, text = "";
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.length;
        if (size > scriptLimit) throw new RangeError();
        text += decoder.decode(value, {stream: true});
      }
      return JSON.parse(text + decoder.decode());
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  };

  function notes(lesson) {
    const rows = [["h1", lesson.title]];
    lesson.beats.forEach((beat, index) => {
      if (beat.chapter) rows.push(["h2", beat.chapter]);
      rows.push(["h3", "Step " + (index + 1)], ["p", beat.say]);
      for (const action of beat.do || []) {
        const block = action.show;
        if (action.edit) rows.push(["pre", action.edit.to]);
        if (block?.type === "snippet") rows.push(["pre", block.lines.join("\n")]);
        if (block?.type === "math") {
          rows.push(["pre", block.lines.map(line => typeof line === "string" ? line :
            [line.tex, line.note].filter(Boolean).join(" — ")).join("\n")]);
        }
        if (block?.type === "flow") rows.push(["p", block.nodes.join(" → ")]);
        if (block?.type === "nest") rows.push(["p", block.layers.join(" → ")]);
      }
    });
    return rows;
  }

  function markdown(rows) {
    const headings = {h1: "# ", h2: "## ", h3: "### "};
    return rows.map(([tag, text]) => {
      if (tag === "pre") {
        const fence = String.fromCharCode(96).repeat(
          Math.max(3, ...[...text.matchAll(/\x60+/g)].map(match => match[0].length + 1))
        );
        return [fence, text, fence].join("\n");
      }
      const escaped = U.util.esc(text).replace(/\s*\n\s*/g, " ")
        .replace(/[\\\x60*_{}[\]#!~|>+-]/g, "\\$&");
      return (headings[tag] || "") + escaped;
    }).join("\n\n") + "\n";
  }

  U.setupSharing = (currentLesson, currentIndex, pauseSound) => {
    const dialog = byId("ufShareDialog"), status = byId("ufShareStatus");
    const printArea = byId("ufPrintLesson"), copyLink = byId("ufCopyLink");
    const note = byId("ufShareNote"), manualLink = byId("ufManualLink");
    const qrPanel = byId("ufLessonQr"), qrImage = byId("ufLessonQrImage");
    const qrDownload = byId("ufLessonQrDownload"), qrStatus = byId("ufLessonQrStatus");
    let preparedLink = "", opening = 0;
    qrPanel.ontoggle = async () => {
      if (!dialog.open || !qrPanel.open || !preparedLink || !qrImage.hidden) return;
      const link = preparedLink, request = opening;
      if (link.length > qrLinkLimit) {
        qrStatus.textContent = "This lesson is too large for one QR code. Use Copy lesson link to share it.";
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
    };
    function printNotes() {
      printArea.replaceChildren(...notes(currentLesson()).map(
        ([tag, value]) => U.util.el(tag, null, value)
      ));
    }
    function demoLink() {
      const local = !/^https?:$/.test(location.protocol) ||
        /^(localhost|127(?:\.\d+){3}|\[::1\])$/i.test(location.hostname);
      const url = new URL(local ? hostedPlayer : location.origin + location.pathname);
      url.searchParams.set("lesson", String(currentIndex() + 1));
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
      qrPanel.open = false;
      qrImage.hidden = qrDownload.hidden = true;
      qrImage.removeAttribute("src");
      qrDownload.removeAttribute("href");
      qrStatus.textContent = "";
      const lesson = currentLesson(), custom = currentIndex() >= U.demos.length;
      preparedLink = custom ? "" : demoLink();
      copyLink.disabled = custom;
      qrPanel.hidden = custom;
      note.textContent = custom ? "The link includes this lesson’s text and code." : "";
      emailDraft(lesson, preparedLink);
      dialog.showModal();
      if (!custom) return;
      try {
        const link = await shareCustom(lesson);
        if (request !== opening || !dialog.open) return;
        preparedLink = link;
        copyLink.disabled = false;
        qrPanel.hidden = false;
        emailDraft(lesson, link);
      } catch (error) {
        if (request !== opening || !dialog.open) return;
        note.textContent = error instanceof RangeError ?
          "This lesson is too large for a link. Download Markdown or save a PDF." :
          "A share link is unavailable here. Download Markdown or save a PDF.";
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
