/* Diff walkthrough: parses a unified git diff and turns it into a playable lesson, one step per file.
   Pasted diffs are untrusted, so everything reaches the page through textContent. */

import {analyzeDiff, incompleteFile, reviewBrief, studioIdea} from "./diff-risk.js";
import {renderReview, setupStudio} from "./export-deck.js";

export const DIFF_LIMIT = 256 * 1024;
const FILE_LIMIT = 200;
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
const STATUS = {added: "Added", deleted: "Deleted", renamed: "Renamed", copied: "Copied", modified: "Modified"};
const UNNAMED = "unnamed file";

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const countLines = (hunks, sign) => hunks.reduce((sum, hunk) => sum + hunk.lines.filter(line => line[0] === sign).length, 0);
/* The end of a path says the most, so long names lose their start. */
const tail = (text, max) => text.length > max ? "…" + text.slice(1 - max) : text;
const baseName = path => path.split("/").pop() || path;

/* ---------- parser ---------- */
/* Git writes unusual paths as "caf\303\251.txt": C escapes, with UTF-8 bytes in octal. */
function unquote(path) {
  if (!/^".*"$/.test(path)) return path;
  const escapes = {n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v"};
  const bytes = [];
  for (const [, octal, escaped, plain] of path.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)) {
    if (octal) bytes.push(parseInt(octal, 8));
    else bytes.push(...new TextEncoder().encode(plain ?? escapes[escaped] ?? escaped));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/* Drops the a/ and b/ that git adds. The two sides always differ, so a real one-letter folder is kept. */
function stripPrefixes(from, to) {
  const prefix = path => /^([a-z])\//.exec(path)?.[1];
  if (prefix(from) === prefix(to)) return [from, to];
  return [from, to].map(path => prefix(path) && path !== "/dev/null" ? path.slice(2) : path);
}

function headerPaths(rest) {
  const quoted = rest.includes('"') && /^("(?:\\.|[^"\\])*"|.+?) ("(?:\\.|[^"\\])*"|.+)$/.exec(rest);
  // A path may hold spaces, so prefer the split that names the same file on both sides.
  const match = quoted || /^((?:[a-z]\/)?(.+)) ((?:[a-z]\/)?\2)$/.exec(rest)?.filter((_, i) => i !== 2) ||
    /^(a\/.+) (b\/.+)$/.exec(rest) || /^(\S+) (.+)$/.exec(rest) || [rest, rest, rest];
  return stripPrefixes(unquote(match[1]), unquote(match[2]));
}

const markerPath = line => unquote(line.slice(4).replace(/\t.*$/, "").trim());

function describe(file) {
  const {hunks, status, binary, mode, cut, unreadable} = file;
  const added = countLines(hunks, "+"), removed = countLines(hunks, "-");
  const notes = [];
  if (binary) notes.push("Binary file, so there are no lines to show.");
  if (mode) notes.push(`File mode changed from ${mode.from} to ${mode.to}.`);
  if (unreadable) notes.push("Some hunks use a format this page cannot read, such as a merge diff, so they are not shown.");
  if (cut) notes.push("This file looks cut short: a hunk has fewer lines than its header says.");
  if (!hunks.length && !notes.length) notes.push("No lines changed.");

  const name = tail(baseName(file.file), 60), from = file.from && tail(baseName(file.from), 60);
  const lead = {
    added: `${name} is a new file`,
    deleted: `${name} is deleted`,
    renamed: from === name ? `${name} moves to another folder` : `${from} is renamed to ${name}`,
    copied: `${name} is copied from ${from}`,
    modified: `${name} changes`,
  }[status];
  const counts = [added && `${plural(added, "line")} added`, removed && `${plural(removed, "line")} removed`].filter(Boolean).join(" and ");
  const where = hunks.length > 1 ? ` across ${hunks.length} hunks` : "";
  const narration = binary ? `${lead}. It is a binary file, so there are no lines to show.` :
    counts ? `${lead}: ${counts}${where}.` : `${lead}, with no line changes to show.`;
  return {
    file: file.file, ...(file.from ? {from: file.from} : {}), status, binary, note: notes.join(" "),
    hunks, added, removed,
    summary: [STATUS[status], binary ? "binary" : `+${added} −${removed}`, hunks.length && plural(hunks.length, "hunk")].filter(Boolean).join(" · "),
    narration,
  };
}

/* Returns one step per file: {file, from?, status, binary, note, hunks, added, removed, summary, narration}.
   A hunk is {oldStart, newStart, section, lines}, and each line keeps its leading " ", "+", "-" or "\". */
export function parseDiff(text) {
  const rows = typeof text === "string" ? text.split("\n").map(row => row.replace(/\r$/, "")) : [];
  if (rows.at(-1) === "") rows.pop();
  const files = [];
  let file = null, hunk = null, oldLeft = 0, newLeft = 0;
  const unfinished = () => oldLeft > 0 || newLeft > 0;
  const closeHunk = () => {
    if (hunk && unfinished()) file.cut = true;
    hunk = null;
  };
  const open = (from, to) => {
    closeHunk();
    file = {file: to || UNNAMED, status: "modified", binary: false, hunks: []};
    if (from === "/dev/null") file.status = "added";
    if (to === "/dev/null") Object.assign(file, {file: from, status: "deleted"});
    files.push(file);
  };

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], isPair = row.startsWith("--- ") && !!rows[i + 1]?.startsWith("+++ ");
    if (hunk) {
      // Some editors strip the single space that marks a blank context line.
      if (row === "") {
        if (unfinished()) { hunk.lines.push(" "); oldLeft--; newLeft--; }
        continue;
      }
      // The header's counts settle whether "--- x" is a removed line or the next file. Extra lines from a
      // hand-edited hunk are kept; "-- " alone is the signature that ends a git format-patch email.
      const ends = !unfinished() && (isPair || /^-- ?$/.test(row));
      if (!ends && " +-\\".includes(row[0])) {
        hunk.lines.push(row);
        if (row[0] === " " || row[0] === "-") oldLeft--;
        if (row[0] === " " || row[0] === "+") newLeft--;
        continue;
      }
      closeHunk();
    }

    let match;
    if (row.startsWith("diff --git ")) open(...headerPaths(row.slice(11)));
    else if ((match = /^diff --(?:cc|combined) (.+)$/.exec(row))) open("", unquote(match[1]));
    else if (isPair) {
      const [from, to] = stripPrefixes(markerPath(row), markerPath(rows[++i]));
      // Plain `diff -u` output has no "diff --git" line, so this pair starts the file.
      if (!file || file.hunks.length || file.marked) open(from, to);
      else if (to === "/dev/null") Object.assign(file, {file: from || UNNAMED, status: "deleted"});
      else {
        file.file = to || UNNAMED;
        if (from === "/dev/null") file.status = "added";
      }
      file.marked = true;
    } else if (row.startsWith("@@")) {
      match = HUNK.exec(row);
      if (!file) open("", "pasted hunk");
      if (!match) { file.unreadable = true; continue; }
      oldLeft = Number(match[2] ?? 1);
      newLeft = Number(match[4] ?? 1);
      hunk = {oldStart: Number(match[1]), newStart: Number(match[3]), section: match[5], lines: []};
      file.hunks.push(hunk);
    } else if (file && !file.hunks.length) {
      if (row.startsWith("new file mode ")) file.status = "added";
      else if (row.startsWith("deleted file mode ")) file.status = "deleted";
      else if ((match = /^(rename|copy) (from|to) (.+)$/.exec(row))) {
        file.status = match[1] === "copy" ? "copied" : "renamed";
        file[match[2] === "from" ? "from" : "file"] = unquote(match[3]);
      } else if ((match = /^(old|new) mode (\d+)$/.exec(row))) {
        file.mode = {...file.mode, [match[1] === "old" ? "from" : "to"]: match[2]};
      } else if (/^Binary files .* differ$|^GIT binary patch$/.test(row)) file.binary = true;
    }
  }
  closeHunk();
  return files.map(describe);
}

/* ---------- lesson ---------- */
/* An overview, one chapter per file (so the timeline jumps by file), then a recap. */
export function diffToLesson(steps) {
  if (!steps.length) throw new Error("No diff found.");
  const added = steps.reduce((sum, step) => sum + step.added, 0);
  const removed = steps.reduce((sum, step) => sum + step.removed, 0);
  const names = steps.map(step => baseName(step.file));
  const others = steps.length - 1;
  const title = tail(names[0], 46) + (others ? ` + ${plural(others, "more file")}` : "");
  const files = plural(steps.length, "file");
  const largest = steps.reduce((best, step) => step.added + step.removed > best.added + best.removed ? step : best);
  const listed = steps.slice(0, steps.length > 6 ? 5 : 6).map(step => `${tail(step.file, 120)} · ${step.summary}`);
  if (steps.length > listed.length) listed.push(`and ${plural(steps.length - listed.length, "more file")}`);
  return {
    kind: "Diff", title, shared: true,
    beats: [
      {
        chapter: "Overview",
        say: `This diff changes ${files}, with ${plural(added, "line")} added and ${removed} removed.`,
        do: [{show: {type: "title", text: title, sub: `${files} · +${added} −${removed}`}}, {show: {type: "list", items: listed}}],
      },
      ...steps.map(({summary, narration, ...block}) => ({
        chapter: tail(baseName(block.file), 40),
        say: narration,
        do: [{show: {type: "diff", ...block}}],
      })),
      {
        chapter: "Recap",
        say: added + removed ? `That is the whole diff. The largest change is in ${tail(baseName(largest.file), 60)}.` : "That is the whole diff. No lines of text changed.",
        do: [{show: {type: "big", value: `+${added} −${removed}`, label: files + " changed"}}],
      },
    ],
  };
}

export const SAMPLE_DIFF = String.raw`diff --git a/src/cart.js b/src/cart.js
index 0370993..28477f9 100644
--- a/src/cart.js
+++ b/src/cart.js
@@ -1,9 +1,9 @@
-import { formatPrice } from "./format.js";
+import { formatPrice } from "./money.js";

 export function subtotal(items) {
   let total = 0;
-  for (let i = 0; i <= items.length; i++) {
-    total += items[i].price * items[i].qty;
+  for (const item of items) {
+    total += item.price * item.qty;
   }
   return total;
 }
@@ -14,7 +14,7 @@ export function itemCount(items) {

 export function applyDiscount(total, code) {
   if (code === "SAVE10") {
-    return total * 0.9;
+    return Math.round(total * 0.9);
   }
   return total;
 }
diff --git a/src/format.js b/src/money.js
similarity index 75%
rename from src/format.js
rename to src/money.js
index f86bb60..f4cba53 100644
--- a/src/format.js
+++ b/src/money.js
@@ -1,6 +1,6 @@
 // Prices are stored in cents.
 export function formatPrice(cents) {
-  return "$" + cents / 100;
+  return "$" + (cents / 100).toFixed(2);
 }

 export function formatQty(qty) {
diff --git a/tests/cart.test.js b/tests/cart.test.js
new file mode 100644
index 0000000..62a73bf
--- /dev/null
+++ b/tests/cart.test.js
@@ -0,0 +1,8 @@
+import assert from "node:assert/strict";
+import test from "node:test";
+import { checkoutLabel } from "../src/cart.js";
+
+test("a discounted cart shows whole cents", () => {
+  const items = [{ price: 1999, qty: 1 }];
+  assert.equal(checkoutLabel(items, "SAVE10"), "Pay $17.99");
+});
`;

/* ---------- block and dialog ---------- */
function lessonReview(lesson) {
  const files = lesson.beats.flatMap(beat => beat.do ?? [])
    .map(action => action?.show).filter(block => block?.type === "diff");
  if (!files.length) return null;
  const risks = analyzeDiff(files);
  return {count: risks.length, unreadableCount: risks.unreadableCount ?? 0, markdown: reviewBrief(risks), idea: studioIdea(risks)};
}

export function install(U) {
  U.diffReview = {lessonReview, renderReview, setupStudio};
  const {el, str} = U.util;
  const lineNumber = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

  function sanitize(raw) {
    const file = str(raw.file, 1000);
    if (!file) return null;
    const hunks = (Array.isArray(raw.hunks) ? raw.hunks : []).filter(hunk => hunk && Array.isArray(hunk.lines)).map(hunk => ({
      oldStart: lineNumber(hunk.oldStart), newStart: lineNumber(hunk.newStart), section: str(hunk.section, 300),
      lines: hunk.lines.filter(line => typeof line === "string" && /^[ +\-\\]/.test(line)),
    }));
    const from = str(raw.from, 1000);
    return {
      file, ...(from ? {from} : {}), status: Object.hasOwn(STATUS, raw.status) ? raw.status : "modified",
      binary: raw.binary === true, note: str(raw.note, 600), hunks,
      // Counted here, so a hand-made lesson cannot claim other totals.
      added: countLines(hunks, "+"), removed: countLines(hunks, "-"),
    };
  }

  function renderHunk(hunk) {
    const root = el("div", "uf-diff-hunk");
    root.append(el("div", "uf-diff-at", `Line ${hunk.newStart || hunk.oldStart}${hunk.section ? " · " + hunk.section : ""}`));
    let oldNo = hunk.oldStart, newNo = hunk.newStart;
    for (const line of hunk.lines) {
      const sign = line[0], row = el("div", "uf-diff-line");
      if (sign === "+") row.classList.add("uf-diff-add");
      if (sign === "-") row.classList.add("uf-diff-del");
      if (sign === "\\") row.classList.add("uf-diff-meta");
      const numbers = [sign === " " || sign === "-" ? oldNo++ : "", sign === " " || sign === "+" ? newNo++ : ""];
      for (const number of numbers) {
        const cell = el("span", "uf-diff-no", number);
        cell.setAttribute("aria-hidden", "true");
        row.append(cell);
      }
      row.append(el("span", "uf-diff-sign", sign), el("span", "uf-diff-text", line.slice(1)));
      root.append(row);
    }
    return root;
  }

  U.blocks.register("diff", {
    sanitize,
    render(raw) {
      const block = sanitize(raw), root = el("div", "uf-card");
      if (!block) return root;
      const head = el("div", "uf-diff-head");
      const path = el("strong", "uf-diff-path", block.from ? `${block.from} → ${block.file}` : block.file);
      head.append(el("span", "uf-label", STATUS[block.status]), path);
      if (!block.binary) head.append(el("span", "uf-diff-plus", "+" + block.added), el("span", "uf-diff-minus", "−" + block.removed));
      root.append(head);
      if (block.note) root.append(el("p", "uf-diff-note", block.note));
      root.append(...block.hunks.map(renderHunk));
      return root;
    },
  });

  /* openDeck(lesson, keep) plays the lesson; keep saves it with the viewer's own lessons. */
  U.setupDiffWalkthrough = (pause, openDeck) => {
    const byId = id => document.getElementById(id);
    const dialog = byId("ufDiffDialog"), field = byId("ufDiffText"), status = byId("ufDiffStatus");
    const buttons = [byId("ufDiffCreate"), byId("ufDiffSample")];

    function read() {
      if (!field.value.trim()) return {message: ""};
      if (field.value.length > DIFF_LIMIT) return {message: "That diff is over 256 KB. Paste fewer files at a time."};
      const steps = parseDiff(field.value);
      if (!steps.length) return {message: "No diff found. Paste the output of git diff, starting at “diff --git”."};
      if (steps.length > FILE_LIMIT) return {message: `That diff has ${steps.length} files. The limit is ${FILE_LIMIT}.`};
      const total = key => steps.reduce((sum, step) => sum + step[key], 0);
      const partial = steps.filter(incompleteFile).length;
      return {steps, message: `${plural(steps.length, "file")}, ${total("added")} added, ${total("removed")} removed.` +
        (partial ? ` ${plural(partial, "file")} could not be read in full.` : "")};
    }
    function showStatus() {
      const {steps, message} = read();
      status.textContent = message;
      field.setAttribute("aria-invalid", String(!!message && !steps));
    }
    async function start(steps, keep) {
      buttons.forEach(button => { button.disabled = true; });
      try {
        await openDeck(diffToLesson(steps), keep);
        if (keep) field.value = "";
        dialog.close();
        byId("ufTitle").focus();
      } catch {
        status.textContent = "That diff could not be opened. Try pasting it again.";
      } finally {
        buttons.forEach(button => { button.disabled = false; });
      }
    }

    byId("ufDiff").onclick = () => {
      pause();
      showStatus();
      dialog.showModal();
      field.focus();
    };
    field.addEventListener("input", showStatus);
    byId("ufDiffSample").onclick = () => start(parseDiff(SAMPLE_DIFF), false);
    byId("ufDiffForm").onsubmit = event => {
      event.preventDefault();
      const {steps, message} = read();
      if (steps) return start(steps, true);
      status.textContent = message || "Paste a diff first.";
      field.focus();
    };
  };
}

if (globalThis.window?.Unfold) install(window.Unfold);
