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
export function renderReview(host, review, setupStudio) {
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
  async function copyText(node, message) {
    try {
      await navigator.clipboard.writeText(node.textContent);
      status.textContent = message;
    } catch {
      node.hidden = false;
      const range = document.createRange();
      range.selectNodeContents(node);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      status.textContent = "Text selected. Copy it manually.";
    }
  }
  copy.onclick = () => copyText(brief, "Copied");
  details.append(summary, copy, status, brief);
  if (review.idea) {
    const start = copy.cloneNode(false);
    start.textContent = "Copy Trepp Studio Brief";
    const idea = document.createElement("pre");
    idea.textContent = review.idea;
    idea.hidden = true;
    start.onclick = () => copyText(idea, "Studio brief copied");
    details.insertBefore(start, status);
    if (setupStudio) setupStudio(details, start, status, review.idea, copyText);
    details.append(idea);
  }
  host.append(details);
}

// Only the live player supplies this function. Exports always copy locally.
export function setupStudio(details, start, status, idea, copyText) {
  if (!["http:", "https:"].includes(location.protocol) ||
      !["localhost", "127.0.0.1"].includes(location.hostname)) return;
  const proxy = document.querySelector('meta[name="unfold-studio-proxy"]');
  const copyStudio = start.cloneNode(true);
  copyStudio.onclick = start.onclick;
  start.textContent = "Start Fix in Trepp Studio";
  const studio = "http://127.0.0.1:7700/";
  const link = document.createElement("a");
  link.href = proxy ? studio : studio + "?idea=" + encodeURIComponent(idea);
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = "Open Trepp Studio";
  link.hidden = true;
  const body = JSON.stringify({idea});
  copyStudio.hidden = true;
  details.insertBefore(copyStudio, status);
  details.insertBefore(link, status);
  if (!proxy) {
    const command = document.createElement("pre");
    command.textContent = "curl -fsS " + studio + "api/agent/areas -H 'Content-Type: application/json' -d '" +
      body.replaceAll("'", "'\\''") + "'";
    start.onclick = () => {
      link.hidden = false;
      copyStudio.hidden = false;
      details.append(command);
      return copyText(command, "Run the copied command in Terminal to start the fix.");
    };
    return;
  }
  start.onclick = async () => {
    link.hidden = false;
    copyStudio.hidden = false;
    start.disabled = true;
    status.textContent = "Starting fix…";
    try {
      const response = await fetch("/api/agent/areas", {
        method: "POST", mode: "same-origin", redirect: "error", credentials: "omit",
        headers: {"Content-Type": "application/json"}, body, signal: AbortSignal.timeout(16000),
      });
      if (response.status === 503) {
        status.textContent = "Studio is offline. Start Studio and try again.";
        start.disabled = false;
      } else if (response.status === 400 || response.status === 403 || response.status === 409) {
        status.textContent = "Studio rejected the request. Check Studio before retrying.";
        start.disabled = false;
      } else if (response.ok) {
        const run = await response.json();
        if (!run.status) throw new Error();
        status.textContent = "Studio area: " + run.status;
      } else {
        throw new Error();
      }
    } catch {
      status.textContent = "Delivery uncertain. Check Studio before starting another fix.";
    }
  };
}
