#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { parseDiff, diffToLesson, install, DIFF_LIMIT, SAMPLE_DIFF } from "../js/diff-walkthrough.js";
import { exportDeck } from "../js/export-deck.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAYLOAD = "</script><img src=x onerror=alert(1)>";

function createUnfold(globals = {}) {
  const windowObj = { matchMedia: () => ({ matches: false }) };
  const context = vm.createContext({ window: windowObj, matchMedia: windowObj.matchMedia, TextEncoder, ...globals });
  for (const rel of ["js/core.js", "js/blocks-text.js", "js/share.js", "js/engine.js", "js/studio.js"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), "utf8"), context, { filename: rel });
  }
  install(windowObj.Unfold);
  windowObj.Unfold.vmContext = context;
  return windowObj.Unfold;
}
const plain = value => JSON.parse(JSON.stringify(value));
const embedded = html => JSON.parse(/id="unfold-data">([\s\S]*?)<\/script>/.exec(html)[1]);
const diffBlocks = lesson => lesson.beats.flatMap(beat => beat.do).map(action => action.show).filter(block => block?.type === "diff");

const HOSTILE = [
  `diff --git a/${PAYLOAD}.html b/${PAYLOAD}.html`,
  `--- a/${PAYLOAD}.html`,
  `+++ b/${PAYLOAD}.html`,
  `@@ -1,2 +1,3 @@ ${PAYLOAD}`,
  " <body>",
  `-<p>old</p>`,
  `+${PAYLOAD}`,
  "+<!-- <script> -->",
  "@@ -10 +11,2 @@",
  " tail",
  `+const x = "${PAYLOAD}";`,
  "@@ -20,2 +22 @@",
  "-gone",
  " kept",
  "",
].join("\n");

test("parses the multi-file sample: files, statuses, hunks, line numbers and totals", () => {
  const steps = parseDiff(SAMPLE_DIFF);
  assert.deepEqual(steps.map(s => [s.file, s.status, s.hunks.length, s.added, s.removed]), [
    ["src/cart.js", "modified", 2, 4, 4],
    ["src/money.js", "renamed", 1, 1, 1],
    ["tests/cart.test.js", "added", 1, 8, 0],
  ]);
  assert.equal(steps[1].from, "src/format.js");
  assert.deepEqual([steps[0].hunks[1].oldStart, steps[0].hunks[1].newStart, steps[0].hunks[1].section], [14, 14, "export function itemCount(items) {"]);
  assert.equal(steps[0].summary, "Modified · +4 −4 · 2 hunks");
  assert.equal(steps[0].narration, "cart.js changes: 4 lines added and 4 lines removed across 2 hunks.");
  assert.equal(steps[1].narration, "format.js is renamed to money.js: 1 line added and 1 line removed.");
  assert.ok(steps.every(s => s.note === ""), "A complete diff has no warnings");
});

test("renames, binary files, deletions, mode changes and unusual paths", () => {
  const steps = parseDiff([
    "diff --git a/old name.txt b/new name.txt", "similarity index 100%", "rename from old name.txt", "rename to new name.txt",
    "diff --git a/logo.png b/logo.png", "index 1..2 100644", "Binary files a/logo.png and b/logo.png differ",
    "diff --git a/pack.bin b/pack.bin", "new file mode 100644", "GIT binary patch", "literal 3", "Kcmd;L0", "",
    "diff --git a/gone.txt b/gone.txt", "deleted file mode 100644", "--- a/gone.txt", "+++ /dev/null", "@@ -1 +0,0 @@", "-bye", "\\ No newline at end of file",
    "diff --git a/run.sh b/run.sh", "old mode 100644", "new mode 100755",
    'diff --git "a/caf\\303\\251 \\"x\\".txt" "b/caf\\303\\251 \\"x\\".txt"', "index 1..2 100644",
    '--- "a/caf\\303\\251 \\"x\\".txt"', '+++ "b/caf\\303\\251 \\"x\\".txt"', "@@ -1 +1 @@", "-a", "+b",
  ].join("\r\n"));
  assert.deepEqual(steps.map(s => [s.file, s.status, s.binary]), [
    ["new name.txt", "renamed", false],
    ["logo.png", "modified", true],
    ["pack.bin", "added", true],
    ["gone.txt", "deleted", false],
    ["run.sh", "modified", false],
    ['café "x".txt', "modified", false],
  ]);
  assert.equal(steps[0].from, "old name.txt");
  assert.match(steps[1].note, /Binary file/);
  assert.deepEqual(steps[3].hunks[0].lines, ["-bye", "\\ No newline at end of file"]);
  assert.match(steps[4].note, /100644 to 100755/);
});

test("lines that look like headers stay content; plain diffs and stripped blank lines still parse", () => {
  const steps = parseDiff([
    "--- schema.sql\t2026-01-01", "+++ schema.sql\t2026-01-02", "@@ -1,3 +1,3 @@",
    "--- drop the old table", "+++ add the new one", "", " end",
    "--- b.txt", "+++ b.txt", "@@ -1 +1 @@", "-x", "+y",
    "-- ", "2.39.0",
  ].join("\n"));
  assert.deepEqual(steps.map(s => [s.file, s.added, s.removed, s.note]), [["schema.sql", 1, 1, ""], ["b.txt", 1, 1, ""]]);
  assert.deepEqual(steps[0].hunks[0].lines, ["--- drop the old table", "+++ add the new one", " ", " end"]);
});

test("empty and malformed input is safe, and missing content is reported instead of hidden", () => {
  for (const input of ["", "   \n\n", "hello world", "--- a\nnot a diff", null, undefined, 42, {}]) assert.deepEqual(parseDiff(input), []);
  assert.throws(() => diffToLesson([]));

  const [cut] = parseDiff("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,5 +1,5 @@\n a\n+b");
  assert.equal(cut.added, 1);
  assert.match(cut.note, /cut short/);

  const [merge] = parseDiff("diff --cc x.js\n--- a/x.js\n+++ b/x.js\n@@@ -1,1 -1,1 +1,2 @@@\n++both");
  assert.equal(merge.file, "x.js");
  assert.match(merge.note, /cannot read/);

  const [extra] = parseDiff("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n+hand-added");
  assert.equal(extra.added, 2, "Lines past a hand-edited header's count are kept");
});

test("the deck keeps every file and hunk past the 18-beat lesson limit, through save and re-import", () => {
  const U = createUnfold();
  const text = Array.from({ length: 40 }, (_, i) =>
    `diff --git a/f${i}.js b/f${i}.js\n--- a/f${i}.js\n+++ b/f${i}.js\n@@ -1 +1 @@\n-a\n+b\n@@ -9 +9,2 @@\n c\n+d\n`).join("");
  const lesson = U.generation.cleanScript(diffToLesson(parseDiff(text)));
  assert.equal(lesson.beats.length, 42);
  assert.equal(diffBlocks(lesson).length, 40);
  assert.ok(diffBlocks(lesson).every(block => block.hunks.length === 2 && block.added === 2 && block.removed === 1));
  assert.deepEqual(plain(U.generation.cleanScript(lesson)), plain(lesson));

  const imported = U.studio.inspectInput(JSON.stringify(U.share.sanitizeForExport(lesson)));
  assert.equal(imported.lesson.beats.length, 42);
  assert.deepEqual(plain(imported.warnings), []);
  const other = { kind: "Idea", title: "T", beats: Array.from({ length: 30 }, () => ({ say: "x", do: [] })) };
  assert.equal(U.generation.cleanScript(other).beats.length, 18, "Other lessons keep their limit");
});

test("the diff block recounts its totals and drops malformed fields", () => {
  const U = createUnfold();
  const block = U.blocks.sanitize({
    type: "diff", file: "a.js", status: "constructor", added: 999, removed: -5, note: { toString: null },
    hunks: [null, { lines: "nope" }, { oldStart: -1, newStart: "7", section: {}, lines: ["+a", "-b", " c", "junk", 7, null] }],
  });
  assert.deepEqual(plain(block), {
    type: "diff", file: "a.js", status: "modified", binary: false, note: "",
    hunks: [{ oldStart: 0, newStart: 0, section: "", lines: ["+a", "-b", " c"] }], added: 1, removed: 1,
  });
  assert.equal(U.blocks.sanitize({ type: "diff", hunks: [] }), null);
});

test("a hostile multi-hunk diff exports as one self-contained file with no breakout and nothing lost", async () => {
  const steps = parseDiff(HOSTILE);
  assert.deepEqual([steps.length, steps[0].hunks.length, steps[0].added, steps[0].removed], [1, 3, 3, 2]);
  assert.equal(steps[0].file, PAYLOAD + ".html");

  let blob, clicked;
  const U = createUnfold({
    Blob, setTimeout: () => 0,
    URL: { createObjectURL: value => { blob = value; return "blob:x"; }, revokeObjectURL() {} },
  });
  const lesson = U.generation.cleanScript(diffToLesson(steps));
  // Added after loading: the engine starts the full page when it sees a document.
  U.vmContext.document = { createElement: () => ({ click() { clicked = this.download; } }) };
  exportDeck(U, lesson);
  assert.match(clicked, /^[a-z0-9-]+\.html$/);
  const html = await blob.text();

  assert.ok(html.startsWith("<!DOCTYPE html>") && html.endsWith("</html>"));
  assert.equal(html.match(/<\/script/gi).length, 2, "Only the page's own two script tags may close");
  assert.equal(/<img/i.test(html), false, "No markup from the diff may reach the page");
  assert.equal(/(?:src|href)=|url\(|@import|https?:/i.test(html.replace(/<title>.*?<\/title>|<script type="application\/json"[\s\S]*?<\/script>/g, "")), false, "Nothing may load from the network");
  assert.match(html, /default-src 'none'/);
  assert.equal(/innerHTML|insertAdjacentHTML|document\.write/.test(html), false);

  const [block] = diffBlocks(embedded(html));
  assert.deepEqual(block.hunks, plain(steps[0].hunks), "Every hunk and line survives the export");
  assert.deepEqual([block.added, block.removed], [3, 2]);

  const notes = U.share.markdown(U.share.notes(lesson));
  assert.ok(notes.includes("@@ -10,1 +11,2 @@\n tail\n"), "Markdown notes include the hunks");
});

test("a question about a diff sends file names and counts, never the diff's lines", () => {
  const U = createUnfold();
  const text = [
    "diff --git a/src/auth.js b/src/auth.js", "--- a/src/auth.js", "+++ b/src/auth.js",
    "@@ -1,2 +1,2 @@ function SECRET_SECTION() {", " SECRET_CONTEXT", "-SECRET_REMOVED", "+SECRET_ADDED", "",
  ].join("\n");
  const lesson = U.generation.cleanScript(diffToLesson(parseDiff(text)));
  const mixed = { ...plain(lesson), kind: "Idea" };
  // The stage text is what the page shows, so it holds every line of the diff.
  for (const deck of [lesson, mixed]) {
    for (let step = 0; step < deck.beats.length; step++) {
      const context = U.generation.questionContext(deck, step, text);
      assert.doesNotMatch(context, /SECRET/, `Step ${step + 1} leaks the diff`);
      assert.match(context, /src\/auth\.js \(modified, \+1 −1\)/);
    }
  }
  const other = { kind: "Idea", title: "T", beats: [{ say: "x", do: [] }] };
  assert.match(U.generation.questionContext(other, 0, "Board text"), /Stage:\nBoard text$/, "Other lessons still send their stage");

  const engine = fs.readFileSync(path.join(ROOT, "js/engine.js"), "utf8");
  assert.deepEqual(engine.match(/.*board\.innerText.*/g).map(line => line.trim()),
    ["const context = questionContext(script(), idx, board.innerText.slice(0, 2500) + code);"], "The stage only leaves through questionContext");
});

test("Studio re-imports the formatted JSON of any diff the dialog accepts", () => {
  const U = createUnfold();
  const roundTrip = text => {
    const lesson = U.generation.cleanScript(diffToLesson(parseDiff(text)));
    const json = JSON.stringify(U.share.sanitizeForExport(lesson), null, 2) + "\n";
    assert.ok(Buffer.byteLength(json) <= U.studio.IMPORT_LIMIT, `${Buffer.byteLength(json)} bytes is over the upload limit`);
    const result = U.studio.inspectInput(json);
    assert.equal(result.ok, true, result.issues[0]);
    assert.deepEqual(plain(diffBlocks(result.lesson)), plain(diffBlocks(lesson)));
    return json.length;
  };
  const diff = (line, size) => {
    const count = Math.floor((size - 200) / (line.length + 1));
    return `diff --git a/big.txt b/big.txt\n--- a/big.txt\n+++ b/big.txt\n@@ -1,${count} +1,${count} @@\n` + (line + "\n").repeat(count);
  };
  const typical = diff(' const total = "price" * 2;', 140 * 1024 + 200);
  assert.ok(typical.length >= 140 * 1024 && typical.length <= DIFF_LIMIT);
  assert.ok(roundTrip(typical) > 128 * 1024);
  // The largest exports: blank context lines with their space stripped, one-character lines, and escaped or multi-byte text.
  for (const line of ["", "+", " 字", " " + "\u0001".repeat(80)]) roundTrip(diff(line, DIFF_LIMIT));

  assert.equal(U.studio.inspectInput("{" + " ".repeat(U.studio.IMPORT_LIMIT) + "}").mode, "oversize");
});
