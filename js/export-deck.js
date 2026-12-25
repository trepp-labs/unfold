/* One-click HTML export. share.js owns the standalone page, so this button and the Share dialog give the same file. */
export function exportDeck(U, lesson) {
  U.share.download(lesson, U.share.standaloneHtml(lesson), "text/html;charset=utf-8", ".html");
}

if (globalThis.window?.Unfold) {
  window.Unfold.setupDeckExport = currentLesson => {
    document.getElementById("ufExportHtml").onclick = () => {
      exportDeck(window.Unfold, currentLesson());
      document.getElementById("ufHint").textContent = "HTML download started.";
    };
  };
}
