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

/* Shared by the player and the offline page. Keep this function self-contained:
   standaloneHtml embeds its source, with the brief passed separately as escaped JSON. */
export function renderReview(host, review) {
  host.replaceChildren();
  if (!review) return;
  const details = document.createElement("details");
  details.className = "uf-review";
  const summary = document.createElement("summary");
  const count = review.count === 1 ? "1 signal" : review.count + " signals";
  const labels = ["Risk & Failure Checks"];
  if (review.count) labels.push(count);
  if (review.unreadableCount) labels.push("Partial scan");
  else if (!review.count) labels.push("No signals");
  summary.textContent = labels.join(" · ");
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "uf-btn btn";
  copy.textContent = "Copy review brief";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const brief = document.createElement("pre");
  brief.textContent = review.markdown;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(review.markdown);
      status.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(brief);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      status.textContent = "Brief selected. Copy it manually.";
    }
  };
  details.append(summary, copy, status, brief);
  host.append(details);
}
