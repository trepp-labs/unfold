(function () {
  const U = window.Unfold;
  const byId = id => document.getElementById(id);
  const hostedPlayer = "https://trepp-labs.github.io/unfold/";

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
    function printNotes() {
      printArea.replaceChildren(...notes(currentLesson()).map(
        ([tag, value]) => U.util.el(tag, null, value)
      ));
    }
    function lessonLink() {
      if (currentIndex() >= U.demos.length) return "";
      const local = !/^https?:$/.test(location.protocol) ||
        /^(localhost|127(?:\.\d+){3}|\[::1\])$/i.test(location.hostname);
      const url = new URL(local ? hostedPlayer : location.origin + location.pathname);
      url.searchParams.set("lesson", String(currentIndex() + 1));
      return url.href;
    }
    async function copy(text, message) {
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = message;
      } catch {
        status.textContent = "Clipboard unavailable. You can download the notes instead.";
      }
    }
    byId("ufShare").onclick = () => {
      pauseSound();
      status.textContent = "";
      const lesson = currentLesson(), link = lessonLink();
      copyLink.hidden = !link;
      byId("ufShareNote").textContent = link ? "" : "Use Markdown or PDF to share this lesson.";
      const body = [lesson.title, ...lesson.beats.slice(0, 3).map(beat => beat.say)];
      if (link) body.push(link);
      else body.push("Attach the downloaded lesson notes to share the full lesson.");
      byId("ufEmailNotes").href = "mailto:?subject=" + encodeURIComponent(lesson.title) +
        "&body=" + encodeURIComponent(body.join("\n\n"));
      dialog.showModal();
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
    copyLink.onclick = () => copy(lessonLink(), "Lesson link copied.");
    byId("ufCopy").onclick = () => copy(JSON.stringify(currentLesson(), null, 2), "Script JSON copied.");
  };
})();
