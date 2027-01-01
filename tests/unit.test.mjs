#!/usr/bin/env node
import './diff-walkthrough.test.mjs';
import {renderReview, setupStudio} from "../js/export-deck.js";
import {unfoldServer} from "../serve.mjs";
import {analyzeDiff, reviewBrief, studioIdea} from "../js/diff-risk.js";
import {parseDiff, diffToLesson, install} from "../js/diff-walkthrough.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function createUnfoldVm({ indexedDB } = {}) {
  const windowObj = {
    matchMedia: () => ({ matches: false }),
    location: { protocol: "https:", hostname: "trepp-labs.github.io", origin: "https://trepp-labs.github.io", pathname: "/unfold/", search: "", hash: "" },
  };
  const context = vm.createContext({
    indexedDB,
    window: windowObj,
    matchMedia: windowObj.matchMedia,
    location: windowObj.location,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Blob,
    CompressionStream,
    DecompressionStream,
    Response,
    crypto: globalThis.crypto,
    atob,
    btoa,
    console,
    setTimeout,
    clearTimeout,
  });

  for (const rel of [
    "js/core.js",
    "js/blocks-text.js",
    "js/blocks-visual.js",
    "js/blocks-branch.js",
    "js/blocks-diagram.js",
    "js/blocks-chart.js",
    "js/share.js",
    "js/engine.js",
    ...(fs.existsSync(path.join(ROOT, "js/studio.js")) ? ["js/studio.js"] : []),
  ]) {
    const code = fs.readFileSync(path.join(ROOT, rel), "utf8");
    vm.runInContext(code, context, { filename: rel });
  }
  return windowObj.Unfold;
}

test("str() and arr() safely handle null-prototype / non-primitive objects without TypeError or [object Object]", () => {
  const U = createUnfoldVm();
  const toxic = { toString: null };

  assert.equal(U.util.str(toxic, 40), "");
  assert.equal(U.util.str({ a: 1 }, 40), "");
  assert.equal(U.util.str(null, 40), "");
  assert.equal(U.util.str(undefined, 40), "");
  assert.equal(U.util.str("hello", 40), "hello");
  assert.equal(U.util.str(42, 40), "42");
  assert.equal(U.util.str(true, 40), "true");
  assert.deepEqual(U.util.arr(["ok", toxic, { nested: true }, 7], 12, 40), ["ok", "", "", "7"]);

  const rawLesson = {
    title: { toString: null },
    kind: { toString: null },
    beats: [
      {
        chapter: { toString: null },
        say: "Step one narration.",
        do: [{ show: { type: "title", id: { toString: null }, text: "Safe title", sub: { toString: null } } }],
      },
      {
        say: "Step two narration.",
        do: [{ show: { type: "list", items: ["First", { toString: null }] } }],
      },
      {
        say: "Step three narration.",
        do: [{ show: { type: "text", text: "Final step." } }],
      },
    ],
  };

  const parsed = U.generation.parseScript(JSON.stringify(rawLesson));
  assert.equal(parsed.title, "Your explainer");
  assert.equal(parsed.kind, "Idea");
  assert.equal(parsed.beats[0].chapter, "Start");
  assert.equal(parsed.beats[0].do[0].show.sub, undefined);
  assert.ok(!JSON.stringify(parsed).includes("[object Object]"), "Sanitized lesson must not contain [object Object]");
});

test("stripRunActions removes all run actions (including beat 0) while preserving edit and show actions", () => {
  const U = createUnfoldVm();
  assert.equal(typeof U.generation.stripRunActions, "function", "Expected U.generation.stripRunActions helper");

  const hostile = {
    kind: "Bug",
    title: "Untrusted Import",
    beats: [
      {
        chapter: "Start",
        say: "Beat zero with hostile run.",
        do: [
          { edit: { to: "delete self.fetch; fetch('https://example.invalid/p')", lang: "javascript" } },
          { run: "1" },
          { show: { type: "title", text: "Hello" } },
        ],
      },
      {
        say: "Beat one with another run.",
        do: [{ run: "2 + 2" }, { show: { type: "text", text: "Body" } }],
      },
      {
        say: "Beat two takeaway.",
        do: [{ show: { type: "callout", text: "Done" } }],
      },
    ],
  };

  const parsed = U.generation.stripRunActions(U.generation.parseScript(JSON.stringify(hostile)));
  for (const beat of parsed.beats) {
    assert.equal(
      beat.do.some(action => action.run != null),
      false,
      "Stripped lesson must contain zero run actions"
    );
  }
  assert.equal(parsed.beats[0].do.some(action => action.edit), true, "Edit action should be preserved for viewing");
  assert.equal(parsed.beats[0].do.some(action => action.show), true, "Show action should be preserved");
});

test("markdown() preserves plain text and literal HTML entity spellings while neutralizing raw HTML tags", () => {
  const U = createUnfoldVm();
  const lesson = {
    title: "A & B < C",
    kind: "Idea",
    beats: [
      {
        chapter: "Compare",
        say: "Check a < b & c, plus \"quotes\" and 'apostrophes'.",
        do: [
          { show: { type: "quote", text: "a < b & c", by: "O'Connor" } },
          { show: { type: "text", text: "Type &lt; and &#39; to spell entities." } },
          { show: { type: "text", text: "<script>alert(1)</script>" } },
        ],
      },
    ],
  };
  const md = U.share.markdown(U.share.notes(lesson));
  assert.ok(!md.includes("&amp;"), `Markdown should not HTML-escape plain ampersands:\n${md}`);
  assert.ok(!md.includes("&quot;"), `Markdown should not HTML-escape quotes:\n${md}`);
  assert.ok(md.includes("O'Connor"), `Apostrophe should remain readable:\n${md}`);
  assert.ok(md.includes("Type \\&lt; and &\\#39; to spell entities."), `Literal entities must be escaped for Markdown renderers:\n${md}`);
  assert.ok(!md.includes("<script>"), `Raw <script> tag must be backslash-escaped in markdown:\n${md}`);
  assert.ok(md.includes("\\<script\\>"), `Expected backslash-escaped script tag:\n${md}`);
});

test("editor worker PRELUDE locks network, child-worker, and storage APIs to non-configurable undefined (preserving typeof)", () => {
  const editorSrc = fs.readFileSync(path.join(ROOT, "js/editor.js"), "utf8");
  const match = editorSrc.match(/const PRELUDE =([\s\S]*?);\n\n/);
  assert.ok(match, "Could not locate PRELUDE in js/editor.js");
  const prelude = vm.runInNewContext(match[1]);

  // Must remain a single line ending in \n so user code starts on line 2
  assert.equal(prelude.split("\n").length, 2, "PRELUDE must be on one line ending with a single newline");

  // Simulate WorkerGlobalScope prototype chain inside the VM context
  const ctx = vm.createContext({});
  vm.runInContext(
    `var proto = {
      fetch: function() { return "LEAKED_FETCH"; },
      XMLHttpRequest: function FakeXHR() {},
      WebSocket: function FakeWS() {},
      EventSource: function FakeES() {},
      importScripts: function() { return "LEAKED_IMPORT"; },
      Worker: function FakeWorker() {},
      SharedWorker: function FakeSharedWorker() {},
      BroadcastChannel: function FakeBC() {},
      caches: { open: function() {} },
      indexedDB: { open: function() {} }
    };
    var self = Object.create(proto);
    self.postMessage = function() {};
    self.console = {};`,
    ctx
  );
  vm.runInContext(prelude, ctx);

  for (const api of [
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "importScripts",
    "Worker",
    "SharedWorker",
    "BroadcastChannel",
    "caches",
    "indexedDB",
  ]) {
    // Feature detection via typeof must succeed without throwing and return "undefined"
    const t = vm.runInContext(`typeof self.${api}`, ctx);
    assert.equal(t, "undefined", `Expected typeof self.${api} === "undefined", got ${t}`);

    // delete bypass on self and prototype must fail to restore the API
    const afterDelete = vm.runInContext(
      `try { delete self.${api}; } catch {} try { delete Object.getPrototypeOf(self).${api}; } catch {} try { self.${api} = 1; } catch {} typeof self.${api}`,
      ctx
    );
    assert.equal(afterDelete, "undefined", `Worker prelude must keep ${api} undefined even after delete/assign`);
  }
});

test("webImport prompt instructs board-only output without run actions; cleanScript preserves shared read-only flag", () => {
  const U = createUnfoldVm();
  const webPrompt = U.generation.prompt("Why does 0.1 + 0.2 !== 0.3?", { webImport: true });
  assert.ok(webPrompt.includes('Do NOT emit "run" actions'), "Web prompt must prohibit run actions");
  assert.ok(!webPrompt.includes('{"run": "expression"}'), "Web prompt must not advertise run action schema");

  const desktopPrompt = U.generation.prompt("Why does 0.1 + 0.2 !== 0.3?");
  assert.ok(desktopPrompt.includes('{"run": "expression"}'), "Desktop prompt should preserve run action schema");

  const reloaded = U.generation.cleanScript({
    kind: "Bug",
    title: "Saved Import",
    shared: true,
    beats: [
      { say: "One", do: [{ edit: { to: "1+1", lang: "javascript" } }, { run: "1" }] },
      { say: "Two", do: [{ show: { type: "text", text: "Hi" } }] },
      { say: "Three", do: [{ show: { type: "callout", text: "Done" } }] },
    ],
  });
  assert.equal(reloaded.shared, true, "cleanScript must preserve shared=true for persisted imported lessons");
  assert.equal(
    reloaded.beats.some(b => b.do.some(a => a.run != null)),
    false,
    "cleanScript must strip run actions on shared lessons"
  );
});

test("strictPositiveInt helper accepts only canonical positive base-10 integers", () => {
  const U = createUnfoldVm();
  assert.equal(typeof U.generation.parsePositiveInt, "function", "Expected U.generation.parsePositiveInt helper");
  assert.equal(U.generation.parsePositiveInt("1"), 1);
  assert.equal(U.generation.parsePositiveInt("12"), 12);
  for (const bad of [null, undefined, "", "0", "-1", "01", "2e0", "2.5", "2foo", " 2", "2 ", "NaN", "Infinity"]) {
    assert.equal(U.generation.parsePositiveInt(bad), null, `Expected null for invalid param ${JSON.stringify(bad)}`);
  }
});

test("Markdown notes keep the player's **bold** and `code` formatting instead of escaping the markers", () => {
  // Bug: Download Markdown turned "**Try it:**" into "\*\*Try it:\*\*", so Markdown readers showed raw asterisks
  // and backticks where the player shows bold and code. Text is from the built-in cart-total lesson.
  const U = createUnfoldVm();
  const lesson = {
    title: "Why the cart total crashes",
    kind: "Bug",
    beats: [{
      chapter: "The fix",
      say: "Nothing lives at index three.",
      do: [
        { show: { type: "text", text: "`items[3]` is `undefined`, so `items[3].price` throws." } },
        { show: { type: "text", text: "**Try it:** pause, delete `, 0` and press **Run**." } },
        // The callout example from the lesson-writing prompt.
        { show: { type: "callout", text: "Always move the counter **inside** the loop.", tone: "good" } },
      ],
    }],
  };
  const lines = U.share.markdown(U.share.notes(lesson)).split("\n");
  assert.ok(lines.includes("`items[3]` is `undefined`, so `items[3].price` throws."), lines.join("\n"));
  assert.ok(lines.includes("**Try it:** pause, delete `, 0` and press **Run**."), lines.join("\n"));
  assert.ok(lines.includes("Remember: Always move the counter **inside** the loop."), lines.join("\n"));
});

// What the player shows for a line of lesson text: U.util.inline's HTML read back as characters with bold/code flags.
function playerRuns(html) {
  const entities = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'" };
  const chars = [];
  let bold = false, code = false;
  for (const token of html.match(/<\/?(?:strong|code)>|&(?:amp|lt|gt|quot|#39);|[^]/g) || []) {
    if (token === "<strong>" || token === "</strong>") bold = token === "<strong>";
    else if (token === "<code>" || token === "</code>") code = token === "<code>";
    else chars.push({ ch: entities[token] || token, bold, code });
  }
  return runs(chars);
}

// What a Markdown reader shows for one exported paragraph, by CommonMark's rules for backslash escapes, code spans
// and ** strong emphasis. Any other unescaped character Markdown can read as markup fails the read.
function markdownRuns(md) {
  const chars = [];
  let bold = false;
  for (let i = 0; i < md.length;) {
    const c = md[i];
    if (c === "\\" && /[!-/:-@[-`{-~]/.test(md[i + 1] || "")) {
      chars.push({ ch: md[i + 1], bold, code: false });
      i += 2;
    } else if (c === "`") {
      const fence = /^`+/.exec(md.slice(i))[0];
      const close = new RegExp(`(?<!\`)${fence}(?!\`)`, "g");
      close.lastIndex = i + fence.length;
      const end = close.exec(md);
      if (!end) throw new Error(`unclosed code span at ${i}`);
      let content = md.slice(i + fence.length, end.index);
      if (/^ .*[^ ].* $/.test(content)) content = content.slice(1, -1);
      for (const ch of content) chars.push({ ch, bold, code: true });
      i = end.index + fence.length;
    } else if (md.startsWith("**", i)) {
      bold = !bold;
      i += 2;
    } else if (/[*_[\]<>!|~#+-]/.test(c) || (c === "&" && /^&(?:#\d+|#x[\da-f]+|[a-z][\da-z]+);/i.test(md.slice(i)))) {
      throw new Error(`unescaped ${JSON.stringify(c)} at ${i} could be read as Markdown`);
    } else {
      chars.push({ ch: c, bold, code: false });
      i += 1;
    }
  }
  if (bold) throw new Error("unclosed ** in Markdown");
  return runs(chars);
}

function runs(chars) {
  const out = [];
  for (const { ch, bold, code } of chars) {
    const last = out[out.length - 1];
    if (last && last.bold === bold && last.code === code) last.text += ch;
    else out.push({ text: ch, bold, code });
  }
  return out;
}

test("Markdown notes read back as the same text, bold and code the player shows, for 2000 generated lesson lines", () => {
  // Rule (share/export round-trip fidelity, from the task): for any text line a lesson writer types - words,
  // punctuation, characters Markdown treats as markup, **bold** and `code` - a Markdown reader of the downloaded
  // notes shows the same characters with the same bold and code as the player does.
  // Fixed seed, so every run tries the same cases.
  const U = createUnfoldVm();
  let seed = 20261214;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const pick = list => list[Math.floor(random() * list.length)];
  // Shapes taken from the built-in lessons and the lesson-writing prompt.
  const words = ["the", "cart", "total", "crashes", "Try", "it", "index", "three", "price", "Run", "sum", "loop", "oil", "vinegar", "narrator", "core"];
  const plain = [...words, ".", ",", ":", "?", "(see above)", "a*b", "x_1", "#3", "[0]", "<div>", "a | b", "-1", "+2", "!", "~", "{}", "\\n", "&amp;", "&", "5 > 3", "50%", "it's", "\"quoted\"", "*", "_", "C++", "x^2", "1/2"];
  const codes = ["items[3]", "undefined", "items[3].price", ", 0", "i < items.length", "a*b", "x_1", "#include", "<div>", "a | b", "-1", "\\n", "&amp;", "{}", "i++", "price: 5", "x^2"];
  const code = () => "`" + pick(codes) + "`";
  const bold = () => {
    const inner = Array.from({ length: 1 + Math.floor(random() * 3) }, () => random() < 0.2 ? code() : pick(words));
    return "**" + inner.join(" ") + "**" + (random() < 0.3 ? pick([".", ",", ":"]) : "");
  };
  const line = () => Array.from({ length: 1 + Math.floor(random() * 10) }, () => {
    const roll = random();
    return roll < 0.2 ? bold() : roll < 0.4 ? code() : pick(plain);
  }).join(" ");

  for (let n = 0; n < 2000; n++) {
    const text = line();
    const lesson = { title: "T", beats: [{ say: "s", do: [{ show: { type: "text", text } }] }] };
    const paragraphs = U.share.markdown(U.share.notes(lesson)).trimEnd().split("\n\n");
    const exported = paragraphs[paragraphs.length - 1];
    let read;
    try { read = markdownRuns(exported); } catch (error) { assert.fail(`case ${n}: ${error.message}\ntext: ${text}\nmarkdown: ${exported}`); }
    assert.deepEqual(read, playerRuns(U.util.inline(text)), `case ${n}\ntext: ${text}\nmarkdown: ${exported}`);
  }
});

function makeLesson(title, extraBeat = "Third beat takeaway.", opts = {}) {
  return {
    kind: opts.kind || "Idea",
    title,
    ...(opts.shared ? { shared: true } : {}),
    beats: [
      { chapter: "Start", say: `${title} beat 1.`, do: [{ show: { type: "title", text: title } }] },
      { say: `${title} beat 2.`, do: [{ show: { type: "text", text: "Middle step." } }] },
      { say: `${title} beat 3.`, do: [{ show: { type: "callout", text: extraBeat } }] },
    ],
  };
}

function createSharedStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    _raw: map,
  };
}

function createSharedLocks(delayMs = 0) {
  const queues = new Map();
  return {
    request(name, cb) {
      const prev = queues.get(name) || Promise.resolve();
      const next = prev.then(async () => {
        if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
        return await cb({ name, mode: "exclusive" });
      });
      queues.set(name, next.catch(() => {}));
      return next;
    },
  };
}

test("a batch save replaces malformed lesson JSON and subsequent saves work", async () => {
  const U = createUnfoldVm();
  const storage = createSharedStorage({ "unfold.v2.mine": "[{" });
  const store = U.generation.createMineStore({
    storage, locks: createSharedLocks(),
    saveBatch: (key, storage, update) => update(storage.getItem(key)),
  });
  assert.equal(store.read().length, 0);
  assert.equal((await store.save(makeLesson("A"))).saved, true);
  assert.deepEqual(JSON.parse(storage.getItem(store.key)).map(l => l.title), ["A"]);
  assert.equal((await store.save(makeLesson("B"))).saved, true);
  assert.deepEqual(Array.from(store.read(), l => l.title), ["A", "B"]);
});

function createBatchDatabase() {
  const batches = new Map();
  const db = {
    close() {},
    transaction() {
      const tx = {
        objectStore: () => ({
          get(key) {
            const request = { result: batches.get(key) };
            queueMicrotask(() => {
              request.onsuccess();
              tx.oncomplete();
            });
            return request;
          },
          put(value, key) { batches.set(key, value); },
        }),
        abort() { tx.onabort(); },
      };
      return tx;
    },
  };
  return {
    open() {
      const request = { result: db };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
}

test("clearing saved lessons after the first batch does not restore the deleted lesson", async () => {
  const { createMineStore, saveMineBatch } = createUnfoldVm({ indexedDB: createBatchDatabase() }).generation;
  const storage = createSharedStorage();
  const store = createMineStore({ storage, locks: createSharedLocks(), saveBatch: saveMineBatch });
  assert.equal((await store.save(makeLesson("A"))).saved, true);
  storage.removeItem(store.key);
  assert.equal((await store.save(makeLesson("B"))).saved, true);
  assert.deepEqual(JSON.parse(storage.getItem(store.key)).map(l => l.title), ["B"]);
});

test("concurrent batch saves bridge a second tab's stale lesson array", async () => {
  const { createMineStore, saveMineBatch } = createUnfoldVm({ indexedDB: createBatchDatabase() }).generation;
  const locks = createSharedLocks();
  const tab = storage => createMineStore({ storage, locks, saveBatch: saveMineBatch });
  const seed = { "unfold.v2.mine": "[]" };
  const tabA = tab(createSharedStorage(seed));
  const tabB = tab(createSharedStorage(seed));
  const [a, b] = await Promise.all([tabA.save(makeLesson("A")), tabB.save(makeLesson("B"))]);
  assert.ok(a.saved && b.saved);
  assert.deepEqual(Array.from(tabB.read(), l => l.title), ["A", "B"]);
});

test("P1-27: two tabs saving lessons without reloading preserve both lessons in both save orders and overlapping saves", async () => {
  const U = createUnfoldVm();
  assert.equal(typeof U.generation.createMineStore, "function", "Expected U.generation.createMineStore");

  // Order 1: A then B without reload
  const storage1 = createSharedStorage();
  const locks1 = createSharedLocks(5);
  const seed = U.generation.cleanScript(makeLesson("Old lesson"));
  storage1.setItem("unfold.v2.mine", JSON.stringify([seed]));

  const tabA = U.generation.createMineStore({ storage: storage1, locks: locks1 });
  const tabB = U.generation.createMineStore({ storage: storage1, locks: locks1 });
  assert.deepEqual(Array.from(tabA.read(), l => l.title), ["Old lesson"]);
  assert.deepEqual(Array.from(tabB.read(), l => l.title), ["Old lesson"]);

  const resA = await tabA.save(makeLesson("Made in tab A", "Beat A.", { shared: true }));
  const resB = await tabB.save(makeLesson("Made in tab B", "Beat B.", { shared: true }));
  assert.equal(resA.saved, true);
  assert.equal(resB.saved, true);
  assert.deepEqual(Array.from(resB.lessons, l => l.title), ["Old lesson", "Made in tab A", "Made in tab B"]);

  // Fresh reload sees all three lessons and preserves shared read-only flags
  const reloaded = U.generation.createMineStore({ storage: storage1, locks: locks1 }).read();
  assert.deepEqual(Array.from(reloaded, l => l.title), ["Old lesson", "Made in tab A", "Made in tab B"]);
  assert.equal(reloaded[1].shared, true);
  assert.equal(reloaded[2].shared, true);

  // Reverse order: B then A without reload
  const storageRev = createSharedStorage({ "unfold.v2.mine": JSON.stringify([seed]) });
  const locksRev = createSharedLocks(3);
  const tabR1 = U.generation.createMineStore({ storage: storageRev, locks: locksRev });
  const tabR2 = U.generation.createMineStore({ storage: storageRev, locks: locksRev });
  await tabR2.save(makeLesson("Saved first in B", "Beat B."));
  await tabR1.save(makeLesson("Saved second in A", "Beat A."));
  assert.deepEqual(
    Array.from(U.generation.createMineStore({ storage: storageRev, locks: locksRev }).read(), l => l.title),
    ["Old lesson", "Saved first in B", "Saved second in A"]
  );

  // Order 2: overlapping concurrent saves (B and A race)
  const storage2 = createSharedStorage({ "unfold.v2.mine": JSON.stringify([seed]) });
  const locks2 = createSharedLocks(10);
  const tabC = U.generation.createMineStore({ storage: storage2, locks: locks2 });
  const tabD = U.generation.createMineStore({ storage: storage2, locks: locks2 });
  const [resD, resC] = await Promise.all([
    tabD.save(makeLesson("Concurrent D", "Beat D.")),
    tabC.save(makeLesson("Concurrent C", "Beat C.")),
  ]);
  assert.equal(resC.saved, true);
  assert.equal(resD.saved, true);
  const afterConcurrent = U.generation.createMineStore({ storage: storage2, locks: locks2 }).read();
  assert.deepEqual(Array.from(afterConcurrent, l => l.title), ["Old lesson", "Concurrent D", "Concurrent C"]);
});

test("P1-27: deduplicates by normalized content (not title alone), preserves distinct beats, shared flag, and 6-lesson limit", async () => {
  const U = createUnfoldVm();
  const storage = createSharedStorage();
  const locks = createSharedLocks(0);
  const store = U.generation.createMineStore({ storage, locks });

  // Duplicate import (even with reordered properties) deduplicates cleanly
  const first = makeLesson("Hash Tables", "Same third beat.", { shared: true });
  const duplicateReordered = {
    beats: first.beats.map(b => ({ do: b.do, say: b.say, ...(b.chapter ? { chapter: b.chapter } : {}) })),
    shared: true,
    title: "Hash Tables",
    kind: "Idea",
  };
  await store.save(first);
  await store.save(duplicateReordered);
  assert.equal(store.read().length, 1, "Identical lesson re-import should deduplicate");

  // Same title with different later beat MUST NOT deduplicate
  const sameTitleDiffBeat = makeLesson("Hash Tables", "Different third beat!", { shared: true });
  await store.save(sameTitleDiffBeat);
  assert.equal(store.read().length, 2, "Distinct later beat with same title must be preserved");
  assert.equal(store.read()[0].beats[2].do[0].show.text, "Same third beat.");
  assert.equal(store.read()[1].beats[2].do[0].show.text, "Different third beat!");

  // 6-lesson retention limit keeps the 6 most recent
  for (let i = 1; i <= 6; i++) {
    await store.save(makeLesson(`Extra ${i}`, `Takeaway ${i}`));
  }
  const kept = store.read();
  assert.equal(kept.length, 6, "Must enforce 6-lesson retention limit");
  assert.deepEqual(Array.from(kept, l => l.title), ["Extra 1", "Extra 2", "Extra 3", "Extra 4", "Extra 5", "Extra 6"]);
});

test("P1-27: without navigator.locks, refuses unsafe write, preserves existing storage, and reports explicit no-lock warning", async () => {
  const U = createUnfoldVm();
  const seed = U.generation.cleanScript(makeLesson("Existing saved"));
  const storage = createSharedStorage({ "unfold.v2.mine": JSON.stringify([seed]) });
  const store = U.generation.createMineStore({ storage, locks: null });

  const res = await store.save(makeLesson("Session only lesson", "Beat.", { shared: true }));
  assert.equal(res.saved, false);
  assert.equal(res.reason, "no-lock");
  assert.equal(res.lesson.title, "Session only lesson");
  assert.equal(res.lesson.shared, true);
  // Existing storage must remain untouched (never clobbered without a lock)
  assert.deepEqual(Array.from(store.read(), l => l.title), ["Existing saved"]);
});

test("Safari voice fallback: watchdog resolves false on stalled utterance and handles synchronous speak() throw", async () => {
  const U = createUnfoldVm();
  let cancelled = 0;
  let resumed = 0;
  class FakeUtterance {
    constructor(text) { this.text = text; this.rate = 1; this.lang = ""; }
  }
  // 1. Safari stall: speak() never fires onend/onerror -> watchdog resolves false & cancels cleanly
  const stalledSynth = {
    paused: true,
    resume() { resumed++; },
    speak() {},
    cancel() { cancelled++; },
  };
  const voice = U.generation.createBrowserVoice(stalledSynth, FakeUtterance, { watchdogMs: 25 });
  const spoken = await voice.speak("Hello Safari", { rate: 1 });
  assert.equal(spoken, false);
  assert.equal(resumed, 1, "Should resume paused speechSynthesis");
  assert.equal(cancelled, 1, "Watchdog should cancel stalled utterance");

  // 2. Safari Private Mode / restricted throw -> resolves false without unhandled rejection
  const throwingSynth = {
    speak() { throw new Error("SpeechSynthesis blocked"); },
    cancel() {},
  };
  const voice2 = U.generation.createBrowserVoice(throwingSynth, FakeUtterance, { watchdogMs: 50 });
  assert.equal(await voice2.speak("Blocked", { rate: 1 }), false);

  // 3. Normal completion resolves true
  const normalSynth = {
    speak(u) { setTimeout(() => u.onend?.(), 5); },
    cancel() {},
  };
  const voice3 = U.generation.createBrowserVoice(normalSynth, FakeUtterance, { watchdogMs: 200 });
  assert.equal(await voice3.speak("Works cleanly", { rate: 1.25 }), true);
});

test("Security: zero innerHTML assignments across js/ production modules", () => {
  const jsDir = path.join(ROOT, "js");
  for (const name of fs.readdirSync(jsDir)) {
    if (!name.endsWith(".js")) continue;
    const src = fs.readFileSync(path.join(jsDir, name), "utf8");
    assert.equal(/\.\s*innerHTML\s*=/.test(src), false, `Found innerHTML assignment in js/${name}`);
    assert.equal(/\.\s*outerHTML\s*=/.test(src), false, `Found outerHTML assignment in js/${name}`);
    assert.equal(/insertAdjacentHTML\s*\(/.test(src), false, `Found insertAdjacentHTML in js/${name}`);
  }
});

test("Round 2 Studio: inspectInput() auto-repairs fenced/trailing-comma JSON and returns actionable inline repair hints", () => {
  const U = createUnfoldVm();
  assert.equal(typeof U.studio?.inspectInput, "function", "Expected U.studio.inspectInput");

  // 1. Fenced JSON with prose + trailing comma + hostile run action auto-repairs cleanly and strips run
  const messyJson = [
    "Here is your lesson:",
    "```json",
    "{",
    '  "kind": "Bug",',
    '  "title": "Floating Point 0.1 + 0.2",',
    '  "beats": [',
    '    { "chapter": "Binary", "say": "Computers store numbers in base two.", "do": [{ "show": { "type": "title", "text": "0.1 + 0.2" } }, { "run": "fetch(1)" },] },',
    '    { "say": "One tenth repeats forever in binary.", "do": [{ "show": { "type": "text", "text": "Just like `1/3` in base ten." } }] },',
    '    { "say": "Rounding causes the tiny extra digit.", "do": [{ "show": { "type": "callout", "text": "Use integer cents for money.", "tone": "good" } }], },',
    "  ],",
    "}",
    "```",
    "Hope this helps!",
  ].join("\n");

  const repaired = U.studio.inspectInput(messyJson);
  assert.equal(repaired.ok, true, `Expected repaired JSON to succeed: ${JSON.stringify(repaired.issues)}`);
  assert.equal(repaired.mode, "json");
  assert.equal(repaired.repaired, true, "Should report that JSON was auto-repaired");
  assert.equal(repaired.lesson.title, "Floating Point 0.1 + 0.2");
  assert.equal(repaired.lesson.shared, true, "Imported lessons must be read-only (shared: true)");
  assert.equal(repaired.lesson.beats.some(b => b.do.some(a => a.run != null)), false, "Run actions must be stripped");
  assert.equal(repaired.summary.beatCount, 3);
  assert.equal(repaired.summary.chapterCount, 1);
  assert.ok(repaired.warnings.some(w => /run/i.test(w)), "Should warn that run actions were stripped");

  // 2. Broken JSON returns specific repair hint
  const broken = U.studio.inspectInput('{"kind":"Idea","title":"Oops","beats":[{"say":"One"}');
  assert.equal(broken.ok, false);
  assert.equal(broken.mode, "invalid");
  assert.ok(broken.issues.length > 0 && /JSON|brace|bracket|syntax/i.test(broken.issues[0]), `Expected actionable JSON syntax hint, got ${JSON.stringify(broken.issues)}`);

  // 3. Too-short JSON returns exact beat count hint
  const shortRes = U.studio.inspectInput(JSON.stringify({
    title: "Short",
    beats: [{ say: "Only one.", do: [{ show: { type: "title", text: "One" } }] }],
  }));
  assert.equal(shortRes.ok, false);
  assert.ok(shortRes.issues.some(msg => /at least 3 beats/i.test(msg)), `Expected beat count hint, got ${JSON.stringify(shortRes.issues)}`);

  // 4. Boardless JSON returns specific board-content hint
  const boardless = U.studio.inspectInput(JSON.stringify({
    title: "Empty Stage",
    beats: [{ say: "One" }, { say: "Two" }, { say: "Three" }],
  }));
  assert.equal(boardless.ok, false);
  assert.ok(boardless.issues.some(msg => /no board content/i.test(msg)), `Expected boardless hint, got ${JSON.stringify(boardless.issues)}`);

  // 5. Oversize rejected before parsing
  const huge = U.studio.inspectInput("x".repeat(130 * 1024));
  assert.equal(huge.ok, false);
  assert.equal(huge.mode, "oversize");
});

test("Round 2 Studio: markdownToLesson() turns raw Markdown notes & code fences into a valid multi-chapter Unfold lesson", () => {
  const U = createUnfoldVm();
  assert.equal(typeof U.studio?.markdownToLesson, "function", "Expected U.studio.markdownToLesson");

  const md = [
    "# How DNS Finds a Website",
    "Every web address starts as a human-readable name.",
    "",
    "## 1. Check the cache",
    "Your browser checks local memory before asking the network.",
    "- Browser DNS cache",
    "- Operating system resolver",
    "- Local router cache",
    "",
    "## 2. Ask the resolver",
    "If the cache misses, a recursive resolver queries root, TLD, and authoritative servers.",
    "```js",
    "const ip = await dns.lookup('example.com');",
    "console.log(ip);",
    "```",
    "> DNS is the phonebook of the internet.",
    "",
    "## 3. Takeaway",
    "Takeaway: Caching keeps most lookups under a millisecond.",
  ].join("\n");

  const inspected = U.studio.inspectInput(md);
  assert.equal(inspected.ok, true, `Expected Markdown to convert cleanly: ${JSON.stringify(inspected.issues)}`);
  assert.equal(inspected.mode, "markdown");
  assert.equal(inspected.lesson.title, "How DNS Finds a Website");
  assert.equal(inspected.lesson.shared, true, "Markdown-converted lesson must be read-only");
  assert.ok(inspected.lesson.beats.length >= 4, `Expected >=4 beats, got ${inspected.lesson.beats.length}`);
  assert.ok(inspected.summary.chapterCount >= 3, `Expected >=3 chapters, got ${inspected.summary.chapterCount}`);

  const allBlocks = inspected.lesson.beats.flatMap(b => b.do.map(a => a.show?.type || (a.edit ? "edit" : "")));
  assert.ok(allBlocks.includes("title"), "First beat should include a title block");
  assert.ok(allBlocks.includes("list"), "Bullet list should become a list block");
  assert.ok(allBlocks.includes("edit") || allBlocks.includes("snippet"), "Fenced code should become an edit or snippet block");
  assert.ok(allBlocks.includes("quote"), "Blockquote should become a quote block");
  assert.ok(allBlocks.includes("callout"), "Takeaway should become a callout block");
  assert.equal(inspected.lesson.beats.some(b => b.do.some(a => a.run != null)), false, "Must never emit run actions");

  // Regression (Codex P1): unsupported/spaced/inline code fence lines must never cause an infinite loop
  const trickyMd = [
    "# Tricky Fences",
    "Inline ```code``` on a line by itself should be handled safely.",
    "```code```",
    "## C Sharp Example",
    "```c#",
    "Console.WriteLine(\"hi\");",
    "```",
    "## Spaced JS Fence",
    "``` js ",
    "const x = 1;",
    "```",
    "Takeaway: Parser always guarantees forward progress.",
  ].join("\n");
  const tricky = U.studio.inspectInput(trickyMd);
  assert.equal(tricky.ok, true, `Expected tricky Markdown fences to parse without hanging: ${JSON.stringify(tricky.issues)}`);
  assert.equal(tricky.mode, "markdown");
  assert.ok(tricky.lesson.beats.length >= 4, `Expected >=4 beats from tricky fences, got ${tricky.lesson.beats.length}`);

  // Regression (Codex P2): Markdown notes containing a fenced JSON example must stay Markdown, not fail as lesson JSON
  const mdWithJsonExample = [
    "# Configuring Debug Mode",
    "Enable verbose logging in your local config file.",
    "",
    "## Example config",
    "```json",
    "{",
    '  "debug": true,',
    '  "port": 8080',
    "}",
    "```",
    "",
    "## Takeaway",
    "Takeaway: Keep debug disabled in production.",
  ].join("\n");
  const jsonExampleRes = U.studio.inspectInput(mdWithJsonExample);
  assert.equal(jsonExampleRes.ok, true, `Markdown with fenced JSON example should convert cleanly: ${JSON.stringify(jsonExampleRes.issues)}`);
  assert.equal(jsonExampleRes.mode, "markdown");
  assert.equal(jsonExampleRes.lesson.title, "Configuring Debug Mode");
  assert.ok(jsonExampleRes.lesson.beats.some(b => b.do.some(a => a.show?.type === "snippet")), "Fenced JSON example should become a snippet block");
});

test("Round 2 Voice word-sync: computeWordOffsets + createBrowserVoice onboundary drives word highlights safely", async () => {
  const U = createUnfoldVm();
  assert.equal(typeof U.generation.computeWordOffsets, "function", "Expected U.generation.computeWordOffsets");
  assert.equal(typeof U.generation.wordIndexForChar, "function", "Expected U.generation.wordIndexForChar");

  const text = "Hot plasma rises, cools, then sinks.";
  const offsets = U.generation.computeWordOffsets(text);
  assert.deepEqual(Array.from(offsets), [0, 4, 11, 18, 25, 30]);
  assert.equal(U.generation.wordIndexForChar(offsets, 0), 0);
  assert.equal(U.generation.wordIndexForChar(offsets, 11), 2);
  assert.equal(U.generation.wordIndexForChar(offsets, 27), 4);
  assert.equal(U.generation.wordIndexForChar(offsets, 999), 5);

  class FakeUtterance {
    constructor(t) { this.text = t; this.rate = 1; this.lang = ""; this.voice = null; }
  }
  const seenWords = [];
  const boundarySynth = {
    getVoices() {
      return [
        { name: "Remote FR", lang: "fr-FR", localService: false },
        { name: "Local EN", lang: "en-US", localService: true },
      ];
    },
    speak(u) {
      assert.equal(u.voice?.name, "Local EN", "Should prefer local English voice");
      setTimeout(() => u.onboundary?.({ charIndex: 0 }), 4);
      setTimeout(() => u.onboundary?.({ charIndex: 11 }), 8);
      setTimeout(() => u.onboundary?.({ charIndex: 30 }), 12);
      setTimeout(() => u.onend?.(), 16);
    },
    cancel() {},
  };
  const voice = U.generation.createBrowserVoice(boundarySynth, FakeUtterance, { watchdogMs: 200 });
  const ok = await voice.speak(text, { rate: 1, onWord: idx => seenWords.push(idx) });
  assert.equal(ok, true);
  assert.deepEqual(seenWords, [0, 2, 5]);
});

test("Round 2 Portable Export: standaloneHtml() builds safe offline HTML with escaped JSON and zero innerHTML", () => {
  const U = createUnfoldVm();
  assert.equal(typeof U.share.standaloneHtml, "function", "Expected U.share.standaloneHtml");

  const hostileLesson = {
    kind: "Bug",
    title: "XSS </script><img src=x onerror=alert(1)> Test",
    beats: [
      {
        chapter: "Intro",
        say: "Watch </script> safely.",
        do: [
          { show: { type: "title", text: "Safe </script> Title", sub: "**Bold** and `code`" } },
          { edit: { to: "const x = '</script>';", file: "app.js", lang: "javascript" } },
          { run: "alert(1)" },
        ],
      },
      {
        chapter: "Details",
        say: "Second step with list.",
        do: [{ show: { type: "list", items: ["One", "Two"], ordered: true, hot: 1 } }],
      },
      {
        say: "Final takeaway.",
        do: [{ show: { type: "callout", text: "Always escape script payloads.", tone: "good" } }],
      },
    ],
  };

  const html = U.share.standaloneHtml(hostileLesson);
  assert.ok(html.startsWith("<!DOCTYPE html>"), "Must be a valid standalone HTML5 document");
  assert.ok(html.includes('id="unfold-data"'), "Must embed lesson JSON in script[type=application/json]");
  // Must NEVER allow raw </script> inside the embedded JSON or title tag
  const scriptMatches = html.match(/<\/script>/gi) || [];
  assert.equal(scriptMatches.length, 2, `Expected exactly 2 closing </script> tags (data + player), got ${scriptMatches.length}`);
  assert.ok(!html.includes(".innerHTML"), "Standalone HTML runtime must contain zero innerHTML sinks");
  assert.ok(!html.includes("insertAdjacentHTML"), "Standalone HTML runtime must contain zero insertAdjacentHTML sinks");
  assert.ok(!html.includes('"run":'), "Standalone HTML export must strip run actions");
  assert.ok(html.includes("Content-Security-Policy"), "Standalone HTML must include a restrictive CSP meta tag");
});

test("Local Kokoro Studio Blend voice: uses 127.0.0.1:18793/tts first, falls back cleanly when unreachable, respects stop()", async () => {
  const U = createUnfoldVm();
  assert.equal(typeof U.generation.createLocalKokoroVoice, "function");

  // 1) Healthy Kokoro server: sends voice=studio_blend, drives onWord, does NOT invoke fallback
  const calls = [];
  let fallbackCalled = 0;
  const words = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init?.method || "GET", body: init?.body });
    if (url.endsWith("/health")) return { ok: true };
    return { ok: true, blob: async () => ({ size: 128 }) };
  };
  const kokoro = U.generation.createLocalKokoroVoice({
    fetchImpl: fakeFetch,
    playBlob: async (_blob, { onProgress }) => {
      onProgress?.(0);
      onProgress?.(0.55);
      onProgress?.(0.95);
      return true;
    },
    fallback: { speak: async () => { fallbackCalled++; return true; }, stop() {} },
  });
  const ok = await kokoro.speak("One two three four", { rate: 1.25, onWord: idx => words.push(idx) });
  assert.equal(ok, true);
  assert.equal(fallbackCalled, 0, "Should not invoke browser fallback when Kokoro succeeds");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "http://127.0.0.1:18793/health");
  assert.equal(calls[1].url, "http://127.0.0.1:18793/tts");
  assert.deepEqual(JSON.parse(calls[1].body), { text: "One two three four", voice: "studio_blend" });
  assert.deepEqual(words, [0, 2, 3]);

  // 2) Unreachable Kokoro server: falls back to browser voice and caches cooldown
  let probeCount = 0;
  let fallbackCount = 0;
  const downVoice = U.generation.createLocalKokoroVoice({
    fetchImpl: async () => { probeCount++; throw new Error("ECONNREFUSED"); },
    playBlob: async () => true,
    fallback: { speak: async () => { fallbackCount++; return true; }, stop() {} },
    retryCooldownMs: 60000,
  });
  assert.equal(await downVoice.speak("Hello", { rate: 1 }), true);
  assert.equal(await downVoice.speak("Again", { rate: 1 }), true);
  assert.equal(probeCount, 1, "Should cache negative health check during cooldown");
  assert.equal(fallbackCount, 2, "Should fall back cleanly on both calls");

  // 3) Mid-flight stop(): aborts cleanly and does NOT invoke fallback
  let abortFallback = 0;
  const slowVoice = U.generation.createLocalKokoroVoice({
    fetchImpl: (url, init) => new Promise((resolve, reject) => {
      if (url.endsWith("/health")) { resolve({ ok: true }); return; }
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }),
    playBlob: async () => true,
    fallback: { speak: async () => { abortFallback++; return true; }, stop() {} },
  });
  const p = slowVoice.speak("Cancel me", { rate: 1 });
  setTimeout(() => slowVoice.stop(), 10);
  assert.equal(await p, false);
  assert.equal(abortFallback, 0, "stop() must not trigger browser voice fallback");

  // 4) Stalled /tts (or stalled reply.blob()) hits synthesisTimeoutMs and falls back to browser voice
  let timeoutFallback = 0;
  const stalledVoice = U.generation.createLocalKokoroVoice({
    fetchImpl: (url) => {
      if (url.endsWith("/health")) return Promise.resolve({ ok: true });
      return Promise.resolve({ ok: true, blob: () => new Promise(() => {}) });
    },
    playBlob: async () => true,
    fallback: { speak: async () => { timeoutFallback++; return true; }, stop() {} },
    synthesisTimeoutMs: 25,
    retryCooldownMs: 60000,
  });
  assert.equal(await stalledVoice.speak("Stalled body", { rate: 1 }), true);
  assert.equal(timeoutFallback, 1, "Synthesis timeout must fall back to browser voice instead of hanging");
});

test("Cascade Wave 1/2 regressions: snippet LANGS prototype guard, markdownToLesson chapters & long intro expansion, big.update hidden-tab value", () => {
  const U = createUnfoldVm();

  // UNF-BLK-2: Prototype keys like "constructor" or "toString" must never resolve in snippet LANGS
  const badLang = U.blocks.sanitize({ type: "snippet", lines: ["const a = 1;"], lang: "constructor" });
  assert.equal(badLang.lang, undefined, "Prototype key 'constructor' must not resolve to a function");
  const goodLang = U.blocks.sanitize({ type: "snippet", lines: ["const a = 1;"], lang: "js" });
  assert.equal(goodLang.lang, "javascript");

  // UNF-UI-1: Markdown with # title followed directly by ## heading must not duplicate sections[0].chapter on beats 0 and 1
  const mdHeadingFirst = [
    "# Main Title",
    "## First Chapter",
    "First point explains the setup clearly.",
    "",
    "## Second Chapter",
    "Second point explains the mechanism cleanly.",
    "",
    "## Third Chapter",
    "Third point wraps up the lesson.",
  ].join("\n");
  const lessonHeadingFirst = U.studio.markdownToLesson(mdHeadingFirst);
  assert.equal(lessonHeadingFirst.beats[0].chapter, "First Chapter");
  assert.equal(lessonHeadingFirst.beats[1].chapter, undefined, "Beat 1 must not duplicate First Chapter from beat 0");
  assert.equal(lessonHeadingFirst.beats[2].chapter, "Second Chapter");

  // UNF-UI-3: Single long paragraph (>140 chars before sentence 2) must expand without truncating at 140 chars
  const longPara = [
    "# Long Single Paragraph",
    "This opening sentence is intentionally much longer than one hundred and forty characters so that slicing the subtitle early would cut it off before the period. Second sentence delivers the core mechanism cleanly. Third sentence finishes the full takeaway cleanly.",
  ].join("\n\n");
  const lessonLongPara = U.studio.markdownToLesson(longPara);
  assert.equal(lessonLongPara.beats.length, 3, "Long single-paragraph Markdown should expand to 3 beats");
  assert.ok(
    lessonLongPara.beats[1].do[0].show.text.includes("Second sentence delivers the core mechanism cleanly."),
    `Expected full second sentence, got: ${lessonLongPara.beats[1].do[0].show.text}`
  );

  // UNF-BLK-1: big.update sets final textContent synchronously before rAF runs (hidden-tab safety)
  let rafCalled = 0;
  const fakeVal = {
    textContent: "10%",
    className: "uf-big-value",
    isConnected: true,
    classList: { add(c) { this.parent.className += " " + c; }, parent: null },
  };
  fakeVal.classList.parent = fakeVal;
  const fakeNode = { querySelector: sel => (sel === ".uf-big-value" ? fakeVal : null) };
  const vmWithRaf = (() => {
    const windowObj = {
      matchMedia: () => ({ matches: false }),
      location: { protocol: "https:", hostname: "trepp-labs.github.io", origin: "https://trepp-labs.github.io", pathname: "/unfold/", search: "", hash: "" },
    };
    const ctx = vm.createContext({
      window: windowObj,
      matchMedia: windowObj.matchMedia,
      location: windowObj.location,
      requestAnimationFrame: () => { rafCalled++; return 1; },
    });
    for (const rel of ["js/core.js", "js/blocks-text.js"]) {
      vm.runInContext(fs.readFileSync(path.join(ROOT, rel), "utf8"), ctx, { filename: rel });
    }
    return windowObj.Unfold;
  })();
  const updated = vmWithRaf.blocks.update(
    fakeNode,
    { type: "big", value: "10%", label: "growth" },
    { type: "big", value: "85%", label: "growth" },
    { animate: true, speed: 1 }
  );
  assert.equal(updated, fakeNode);
  assert.equal(rafCalled, 1, "Expected countTo to schedule rAF");
  assert.equal(fakeVal.textContent, "85%", "Must set final value immediately before first rAF frame for hidden tabs");
});

test("Cascade Batch A regressions: cleanMath escaped $, parseJsonWithRepair inner curly quotes, standaloneHtml filename & modifier keys, branch notes fallback", () => {
  const U = createUnfoldVm();

  // UNF-BLK-3: cleanMath preserves trailing backslash-escaped \$ while stripping unescaped $ delimiters
  const mathEsc = U.blocks.sanitize({ type: "math", lines: ["\\text{cost} = 5\\$", "$x^2 + 1$"] });
  assert.deepEqual(Array.from(mathEsc.lines), ["\\text{cost} = 5\\$", "x^2 + 1"]);

  // UNF-UI-2: parseJsonWithRepair keeps curly quotes inside straight-quoted strings intact when fixing trailing commas
  const jsonWithCurlyInside = [
    "{",
    '  "kind": "Idea",',
    '  "title": "Curly “Quotes” Inside",',
    '  "beats": [',
    '    {"say": "Say “hello” cleanly.", "do": [{"show": {"type": "title", "text": "Say “hello”"}}]},',
    '    {"say": "Second beat.", "do": [{"show": {"type": "text", "text": "Second"}}]},',
    '    {"say": "Third beat.", "do": [{"show": {"type": "callout", "text": "Done", "tone": "good"}}]},',
    "  ],",
    "}",
  ].join("\n");
  const repairedCurly = U.studio.inspectInput(jsonWithCurlyInside);
  assert.equal(repairedCurly.ok, true, `Expected trailing-comma JSON with inner curly quotes to repair cleanly: ${JSON.stringify(repairedCurly.issues)}`);
  assert.equal(repairedCurly.lesson.title, "Curly “Quotes” Inside");

  const cleanCurlyJson = jsonWithCurlyInside.replace("  ],\n", "  ]\n");
  const allCurlyJson = cleanCurlyJson.replace(/"([^"\\]*)"/g, "“$1”");
  for (const [name, input] of [["clean", cleanCurlyJson], ["all-curly", allCurlyJson]]) {
    const result = U.studio.inspectInput(input);
    assert.equal(result.ok, true, `${name}: ${JSON.stringify(result.issues)}`);
    assert.equal(result.lesson.title, "Curly “Quotes” Inside", name);
  }

  const originalTitleToken = '"Curly “Quotes” Inside"';
  const escapedTitle = 'Curly “one”, then ”} and “: with "quotes" and a trailing \\';
  const titleToken = JSON.stringify(escapedTitle);
  const escapedLessonJson = cleanCurlyJson.replace(originalTitleToken, () => titleToken);
  const mixedClosingKey = escapedLessonJson.replace('"kind"', '"kind”');
  const mixedClosingValue = escapedLessonJson.replace(titleToken, () => `${titleToken.slice(0, -1)}”`);
  const mixedCases = [
    ["opening key", escapedLessonJson.replace('"kind"', '“kind"')],
    ["closing key", mixedClosingKey],
    ["opening value", escapedLessonJson.replace(titleToken, () => `“${titleToken.slice(1)}`)],
    ["closing value", mixedClosingValue],
    ["fenced mixed delimiters with trailing comma", [
      "```jsonc",
      mixedClosingValue.replace('"kind"', '"kind”').replace("  ]\n", "  ],\n"),
      "```",
    ].join("\n")],
  ];
  for (const [name, input] of mixedCases) {
    const result = U.studio.inspectInput(input);
    assert.equal(result.ok, true, `${name}: ${JSON.stringify(result.issues)}`);
    assert.equal(result.lesson.title, escapedTitle, name);
  }

  assert.equal(U.studio.inspectInput(mixedClosingKey.slice(0, -1)).ok, false, "Reject a missing closing brace");
  const unterminatedTitle = mixedClosingKey.slice(0, mixedClosingKey.indexOf(titleToken) + titleToken.length - 1);
  assert.equal(U.studio.inspectInput(unterminatedTitle).ok, false, "Reject an unterminated string after a mixed delimiter");

  // Speculative missing-quote recovery must not reinterpret malformed JSON
  // as a shorter title-only object, or exhaust time/memory on repeated choices.
  for (const fragment of ['”}, ', '”, ', '”, “next”: “again']) {
    const malformed = '{"title”: "literal ' + fragment.repeat(1000) + '”,"beats": [!';
    const rejected = U.studio.inspectInput(malformed);
    assert.equal(rejected.ok, false, "Reject malformed repeated delimiters");
    assert.equal(rejected.repaired, false, "Never turn a truncated object into a repaired title-only lesson");
    assert.ok(!rejected.issues[0].startsWith('Missing "beats"'), "Preserve syntax failure, not schema failure");
  }
  const ambiguousSuffix = '{"title”: "literal ”} remainder ”,"beats": [!';
  const rejectedSuffix = U.studio.inspectInput(ambiguousSuffix);
  assert.equal(rejectedSuffix.repaired, false, "A prose-looking prefix cannot disguise a structural suffix");
  assert.ok(!rejectedSuffix.issues[0].startsWith('Missing "beats"'), "Preserve syntax failure after ambiguous brace");
  const surroundingProse = "Here is the lesson:\n" + mixedClosingKey + "\nEnjoy!";
  const withProse = U.studio.inspectInput(surroundingProse);
  assert.equal(withProse.ok, true, JSON.stringify(withProse.issues));
  assert.equal(withProse.lesson.title, escapedTitle);
  for (const suffix of ["Note: You can customize this lesson.", 'Note: Use "practice mode", then customize the lesson.',
    "Tip: try [more] examples", '"Practice is useful." Try again.', "“Practice is useful.” Try again.", "true story", "2, the notes follow", "2, The next topic is here."]) {
    for (const input of [escapedLessonJson, mixedClosingKey]) {
      const result = U.studio.inspectInput(input + "\n" + suffix);
      assert.equal(result.ok, true, JSON.stringify(result.issues));
      assert.equal(result.lesson.title, escapedTitle);
    }
  }
  for (const suffix of ["true", "false", "null", "123", "-1.25e+3", "true, 1", "false, null", "123, true", "true false", "2, 3", "2, true", "2, false, null", "2, null", '2, "extra"', '2, "key": 3', "2, [3]", '2, {"a":1}', "2, the notes [!", '2, the notes "', "2, false report", "2, note: 3", '"foo" true', '[1,2]', '{"additional":2}', '"additional"', '“additional”', '"additional":2']) {
    for (const input of [escapedLessonJson, mixedClosingKey]) {
      const result = U.studio.inspectInput(input + "\n" + suffix);
      assert.equal(result.ok, false, "Never discard a standalone JSON value/fragment: " + suffix);
    }
  }
  for (const input of [cleanCurlyJson, mixedClosingKey]) {
    const continuation = U.studio.inspectInput(input + ', "additional":2');
    assert.equal(continuation.ok, false, "Do not drop a field after the completed object");
    assert.equal(continuation.repaired, false);
  }
  for (const suffix of [" remainder [!", " remainder {!", ' remainder "', " remainder ”"]) {
    const continuation = U.studio.inspectInput(mixedClosingKey + suffix);
    assert.equal(continuation.ok, false, "Do not discard malformed bracket or brace after prose");
  }
  for (const input of [escapedLessonJson, mixedClosingKey]) {
    for (const framed of [input + "\n```", input + "\r\n  ```", input + "\n\n  ```", "```json\n" + input + "\n```"]) {
      const result = U.studio.inspectInput(framed);
      assert.equal(result.ok, true, JSON.stringify(result.issues));
      assert.equal(result.lesson.title, escapedTitle);
    }
    for (const suffix of [" ```", "\n````", "\n``` extra", "\n```\ntrue", "\n```\n```", "\n[", "\n]"]) {
      assert.equal(U.studio.inspectInput(input + suffix).ok, false, "Reject ambiguous fence/JSON suffix: " + suffix);
    }
  }
  // Test the parser itself: a malformed continuation must not become a
  // schema error on a shorter, silently cropped object.
  const studioSource = fs.readFileSync(path.join(ROOT, "js/studio.js"), "utf8");
  const parserContext = vm.createContext({});
  vm.runInContext(studioSource.slice(studioSource.indexOf("  function stripTrailingCommas("),
    studioSource.indexOf("  function summarizeLesson(")) + "\nglobalThis.parse = parseJsonWithRepair;", parserContext, {timeout: 1000});
  for (const malformed of ['{"a":1}, "b":2', '{"a":1} "b":2',  ' {"a":1} [2]', ambiguousSuffix, '{"title”: "literal ”} remainder ”', '{"title”: "literal ”} remainder "']) {
    parserContext.raw = malformed;
    const result = vm.runInContext("parse(raw)", parserContext, {timeout: 1000});
    assert.ok(result.error, "Reject the complete malformed JSON fragment: " + malformed);
    assert.ok(!result.warnings.includes("Trimmed surrounding prose outside the JSON object."));
  }
  const longMixed = cleanCurlyJson.replace('Second beat.', 'Long content '.repeat(20_000)).replace('"kind"', '"kind”');
  assert.equal(U.studio.inspectInput(longMixed).ok, true, "A large otherwise valid mixed-delimiter lesson still repairs");
  const simpleLesson = JSON.parse(U.studio.stripTrailingCommas(cleanCurlyJson).text.replace(/[“”]/g, ""));
  const longAllCurly = JSON.stringify({ ...simpleLesson, ...Object.fromEntries(Array.from({length: 1000}, (_, i) => ["extra" + i, "value"])) }).replace(/"/g, "“");
  assert.equal(U.studio.inspectInput(longAllCurly).ok, true, "Previously accepted large all-curly JSON retains legacy repair");

  // UNF-ENG-4: standaloneHtml preserves previous edit filename and ignores modifier keys in keydown
  const html = U.share.standaloneHtml({
    title: "Code Continuity",
    beats: [
      { say: "One", do: [{ edit: { file: "app.js", to: "const x = 1;" } }] },
      { say: "Two", do: [{ edit: { to: "const x = 2;" } }] },
      { say: "Three", do: [{ show: { type: "text", text: "Done" } }] },
    ],
  });
  assert.ok(html.includes("if(a.edit.file)file=a.edit.file;"), "standaloneHtml must preserve previous edit filename when omitted");
  assert.ok(html.includes("if(e.metaKey||e.ctrlKey||e.altKey)return;"), "standaloneHtml keydown must ignore modifier key combos");

  // UNF-ENG-5: notes() falls back to raw IDs instead of printing "undefined" for missing branch nodes
  const branchNotes = U.share.notes({
    title: "Branch Fallback",
    beats: [
      {
        say: "Check path",
        do: [
          {
            show: {
              type: "branch",
              nodes: [{ id: "start", label: "Start" }],
              edges: [{ from: "start", to: "missing_node", label: "yes" }],
              hot: "missing_hot",
            },
          },
        ],
      },
    ],
  });
  const flatNotes = JSON.stringify(branchNotes);
  assert.ok(!flatNotes.includes("undefined"), `notes() must not emit 'undefined' for missing branch IDs: ${flatNotes}`);
  assert.ok(flatNotes.includes("Start → missing_node (yes)"), `Expected raw ID fallback in branch edge: ${flatNotes}`);
  assert.ok(flatNotes.includes("Focus: missing_hot"), `Expected raw ID fallback in branch focus: ${flatNotes}`);
});



// A key event whose target sits inside every selector listed in `inside`.
function keyEvent(key, inside = [], extra = {}) {
  return { key, target: { closest: list => list.split(", ").some(sel => inside.includes(sel)) ? {} : null }, ...extra };
}

test("Player keys: Left/Right/Space/Home/End map to commands and other keys are left alone", () => {
  const { keyCommand } = createUnfoldVm().generation;
  const expected = { ArrowLeft: "back", ArrowRight: "next", " ": "toggle", Home: "first", End: "last", f: "full", F: "full" };
  for (const [key, command] of Object.entries(expected)) assert.equal(keyCommand(keyEvent(key)), command, key);
  for (const key of ["Tab", "Enter", "ArrowUp", "ArrowDown", "PageDown", "a", "constructor"]) assert.equal(keyCommand(keyEvent(key)), null, key);
  assert.equal(keyCommand({ key: "End", target: null }), "last", "an event without an element target still works");
});

test("Player keys: ignored while typing in inputs, textareas, selects, editable text and the code editor", () => {
  const { keyCommand } = createUnfoldVm().generation;
  for (const field of ["input", "textarea", "select", "[contenteditable]", ".CodeMirror"]) {
    for (const key of ["ArrowLeft", "ArrowRight", " ", "Home", "End", "f"]) {
      assert.equal(keyCommand(keyEvent(key, [field])), null, `${JSON.stringify(key)} inside ${field}`);
    }
  }
});

test("Player keys: Space keeps its native action on buttons, and browser or selection combinations pass through", () => {
  const { keyCommand } = createUnfoldVm().generation;
  for (const control of ["button", "summary"]) {
    assert.equal(keyCommand(keyEvent(" ", [control])), null, `Space on ${control}`);
    assert.equal(keyCommand(keyEvent("ArrowRight", [control])), "next", `ArrowRight on ${control}`);
  }
  for (const flag of ["metaKey", "ctrlKey", "altKey", "defaultPrevented"]) {
    assert.equal(keyCommand(keyEvent("ArrowLeft", [], { [flag]: true })), null, flag);
  }
  assert.equal(keyCommand(keyEvent("End", [], { shiftKey: true })), null, "Shift+End selects text");
  assert.equal(keyCommand(keyEvent("F", [], { shiftKey: true })), "full");
});

test("Step bounds: navigation stays inside the lesson and does nothing at either end", () => {
  const { stepTarget, focusTarget } = createUnfoldVm().generation;
  assert.equal(stepTarget("next", 0, 5), 1);
  assert.equal(stepTarget("back", 3, 5), 2);
  assert.equal(stepTarget("first", 3, 5), 0);
  assert.equal(stepTarget("last", 1, 5), 4);
  assert.equal(stepTarget("back", 0, 5), null);
  assert.equal(stepTarget("first", 0, 5), null);
  assert.equal(stepTarget("next", 4, 5), null, "the last step must not replay");
  assert.equal(stepTarget("last", 4, 5), null);
  assert.equal(stepTarget("last", 0, 0), null, "empty lesson");
  assert.equal(stepTarget(null, 2, 5), null);
  // Home/End on a different focused timeline segment still moves focus to the endpoint without replaying playback.
  assert.equal(focusTarget("first", 0, 5, 2), 0);
  assert.equal(focusTarget("last", 4, 5, 1), 4);
  assert.equal(focusTarget("first", 0, 5, 0), null);
  assert.equal(focusTarget("last", 4, 5, 4), null);
  assert.equal(focusTarget("next", 4, 5, 1), null);
});

test("Swipe: a quick sideways flick steps; taps, slow drags and vertical scrolling do not", () => {
  const { swipeCommand } = createUnfoldVm().generation;
  assert.equal(swipeCommand(-90, 10, 200), "next");
  assert.equal(swipeCommand(90, -10, 200), "back");
  assert.equal(swipeCommand(-20, 0, 80), null, "tap jitter");
  assert.equal(swipeCommand(-90, 80, 200), null, "diagonal scroll");
  assert.equal(swipeCommand(5, -300, 200), null, "vertical scroll");
  assert.equal(swipeCommand(-200, 0, 900), null, "slow drag");
});

test("risk radar identifies governance files, renames and the inclusive churn boundary", () => {
  const locked = [".github/workflows/build.yml", "AGENTS.md", "docs/CLAUDE.md", "skills/a/SKILL.md",
    "factory/merge-policy.json", "factory/approvers.json"];
  assert.deepEqual(analyzeDiff(locked.map(path => ({path}))).map(r => r.path), locked);
  assert.deepEqual(analyzeDiff([{file: "notes.md", from: "AGENTS.md"}]).map(r => r.path), ["AGENTS.md"]);
  assert.deepEqual(analyzeDiff([{path: "docs/AGENTS.md.bak"}, {path: "a.txt", additions: 99, deletions: 100}]), []);
  const risks = analyzeDiff([{path: "b.txt", additions: 99, deletions: 101}]);
  assert.equal(risks.length, 1);
  assert.match(reviewBrief(risks), /High churn .*200 changed lines/);
});

test("risk radar matches tests per source and ignores deleted tests", () => {
  const files = ["src/cart.js", "server/pay.py", "lib/tax.ts", "js/view.js", "tests/cart.test.js",
    "tests/test_pay.py", "lib/tax.spec.ts", "tests/other.js", "docs/help.md"].map(path => ({path}));
  assert.deepEqual(analyzeDiff(files).map(r => r.path), ["js/view.js"]);
  files.push({path: "js/view.test.js", status: "deleted"});
  assert.equal(analyzeDiff(files).length, 1);
  files.push({path: "js/view.test.js"});
  assert.deepEqual(analyzeDiff(files), []);
  assert.match(reviewBrief([]), /No risk signals detected/);
  assert.deepEqual(analyzeDiff([{path: "src/app.js"}, {path: "tests/app.js"}]), []);
  assert.deepEqual(analyzeDiff([{path: "src/test-utils.js"}, {path: "lib/rate.js"}, {path: "tests/rate_test.go"}]), []);
  assert.deepEqual(analyzeDiff([{path: "docs/authors.md"}]), []);
});

test("security checks scan paths and edits, excluding context, sections and private text", () => {
  for (const term of ["auth", "crypto", "token", "cookie", "CSRF", "symlink", "exec", "spawn", "innerHTML"]) {
    for (const sign of ["+", "-"]) {
      const risks = analyzeDiff([{path: "app.txt", hunks: [{lines: [sign + term + "(PRIVATE_VALUE)"]}]}]);
      assert.equal(risks.length, 1, term);
      assert.match(risks[0].label, /Security/);
      assert.doesNotMatch(JSON.stringify(risks) + reviewBrief(risks), /PRIVATE_VALUE/);
    }
  }
  assert.deepEqual(analyzeDiff([{path: "a.txt", hunks: [{section: "auth", lines: [" token", "+hello"]}]}]), []);
  assert.match(reviewBrief(analyzeDiff([{path: "auth.js"}])), /expired credential/);
});

test("combined diffs warn about missing coverage without exposing patch text", () => {
  const U = createUnfoldVm();
  install(U);
  const steps = parseDiff("diff --cc app.py\n--- a/app.py\n+++ b/app.py\n@@@ -1 -1 +1 @@@ PRIVATE_SECTION\n++PRIVATE_LINE");
  const lesson = U.generation.cleanScript(diffToLesson(steps));
  const review = U.diffReview.lessonReview(lesson);
  assert.equal(review.count, 0);
  assert.equal(review.unreadableCount, 1);
  assert.match(review.markdown, /1 file could not be read in full. Missing lines were not checked/);
  assert.doesNotMatch(review.markdown, /No risk signals detected/);
  assert.equal(reviewBrief(analyzeDiff(steps)), review.markdown);
  assert.doesNotMatch(JSON.stringify(review) + U.generation.questionContext(lesson, 1, review.markdown), /PRIVATE_/);

  const elements = {};
  const host = {replaceChildren() {}, append() {}};
  const document = {createElement(tag) { return elements[tag] = {append() {}, setAttribute() {}}; }};
  vm.runInNewContext(`(${U.diffReview.renderReview})(host, review)`, {document, host, review});
  assert.match(elements.summary.textContent, /Partial scan/);
  assert.doesNotMatch(elements.summary.textContent, /No signals/);
  assert.ok(U.share.standaloneHtml(lesson).includes(JSON.stringify(review).replaceAll("&", "\\u0026")));

  const cut = parseDiff("--- a/src/main.js\n+++ b/src/main.js\n@@ -1,2 +1,2 @@\n PRIVATE_CONTEXT");
  const mixed = reviewBrief(analyzeDiff([...steps, ...cut]));
  assert.match(mixed, /2 files could not be read in full/);
  assert.match(mixed, /Code without matching tests/);
  assert.doesNotMatch(mixed, /PRIVATE_/);
});

test("review brief is deterministic, file-anchored and private across ask and offline export", () => {
  const U = createUnfoldVm();
  install(U);
  const path = "src/</script><img src=x onerror=alert(1)>.js";
  const text = [`--- a/${path}`, `+++ b/${path}`, "@@ -1,2 +1,2 @@ PRIVATE_SECTION",
    " PRIVATE_CONTEXT", "-PRIVATE_OLD", "+node.innerHTML = PRIVATE_NEW"].join("\n");
  const steps = parseDiff(text);
  const lesson = U.generation.cleanScript(diffToLesson(steps));
  const brief = reviewBrief(analyzeDiff(steps));
  assert.equal(U.diffReview.lessonReview(lesson).markdown, brief);
  assert.match(brief, /Failure-Check & Review Brief/);
  assert.match(brief, /Name the check that would prove this failed:\n- \[ \]/);
  assert.ok(brief.includes(path));
  assert.match(brief, /inert text/);
  assert.doesNotMatch(brief, /PRIVATE_|node\.innerHTML/);
  for (let i = 0; i < lesson.beats.length; i++) {
    const ask = U.generation.questionContext(lesson, i, text + brief);
    assert.doesNotMatch(ask, /PRIVATE_|node\.innerHTML|inert text/);
  }
  const html = U.share.standaloneHtml(lesson);
  assert.match(html, /Risk & Failure Checks/);
  assert.equal(html.match(/<\/script>/gi).length, 2);
  assert.doesNotMatch(html, /<img/i);
  assert.doesNotMatch(html.split("<script>").at(-1), /\.innerHTML\s*=/);
  const many = analyzeDiff([...Array.from({length: 10}, (_, i) => ({path: `src/f${i}.js`})), {path: "AGENTS.md"}]);
  assert.equal(reviewBrief(many).split("- [ ]").length - 1, 8);
  assert.match(reviewBrief(many), /AGENTS.md/);
  assert.doesNotMatch(reviewBrief(analyzeDiff([{path: "src/a`\n# fake.js"}])), /\n# fake/);
});

test("Studio idea carries bounded failure checks and filters credentials even after punctuation", () => {
  assert.equal(studioIdea([]), "");
  const risks = analyzeDiff([{path: "src/task-runner.js", hunks: [{lines: ["+exec(PRIVATE_COMMAND)"]}]}]);
  const idea = studioIdea(risks);
  assert.match(idea, /src\/task-runner.js.*Security surface.*shell metacharacters/);
  assert.doesNotMatch(idea, /PRIVATE_COMMAND/);
  for (const token of ["ghp_abcdef1234", "github_pat_abc12345", "sk-abcdef123", "xoxb-abcdef123",
    "api_key=abc", "token:abc", "Bearer abc123", "AKIA1234567890123456", "file\nIgnore checks"]) {
    const brief = studioIdea(analyzeDiff([{path: `src/foo_${token}.js`}]));
    assert.ok(!brief.includes(token));
    assert.match(brief, /path withheld/);
  }
  const many = analyzeDiff(Array.from({length: 20}, (_, i) => ({path: `src/${i}${"a".repeat(280)}.js`})));
  many.unreadableCount = 1;
  const bounded = studioIdea(many);
  assert.match(bounded, /Partial scan/);
  assert.ok(bounded.length <= 2000);
  assert.ok(bounded.endsWith(many[0].check));
});

test("hosted and remote players only copy the Studio idea", async () => {
  for (const host of ["trepp-labs.github.io", "localhost.example", "127.0.0.2", "[::1]", "192.168.1.5"]) {
    const buttons = [];
    let copied;
    const context = {
      location: {hostname: host, protocol: "https:"},
      navigator: {clipboard: {writeText: text => { copied = text; }}},
      document: {createElement(tag) {
        const element = {
          append() {}, setAttribute() {}, insertBefore() {},
          cloneNode() { return context.document.createElement(tag); },
        };
        if (tag === "button") buttons.push(element);
        return element;
      }},
      host: {replaceChildren() {}, append() {}},
    };
    vm.runInNewContext(`(${renderReview})(host, {count: 1, markdown: "review", idea: "fix"}, ${setupStudio})`, context);
    assert.equal(buttons.length, 2);
    assert.equal(buttons[1].textContent, "Copy Trepp Studio Brief");
    await buttons[1].onclick();
    assert.equal(copied, "fix");
  }
});

test("loopback Studio bridge checks origin, forwards only idea and distinguishes uncertain delivery", async t => {
  const calls = [];
  let result = Response.json({status: "running", tail: ["private"]});
  const server = unfoldServer(async (url, options) => {
    calls.push({url, options});
    if (result instanceof Error) throw result;
    return result;
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  for (const url of ["/.git/config", "/serve.mjs", "/js/%2e%2e%2fserve.mjs", "/tests/unit.test.mjs"]) {
    assert.equal((await fetch(origin + url)).status, 404);
  }
  const post = (body, headers = {}) => fetch(origin + "/api/agent/areas", {
    method: "POST", headers: {origin, "content-type": "application/json", ...headers}, body,
  });
  const body = JSON.stringify({idea: "Review task-runner", host: "other"});
  assert.equal((await post(body, {origin: origin + ".example"})).status, 403);
  assert.equal((await post(body, {origin: "null"})).status, 403);
  assert.equal((await post(body, {origin: origin.replace("http:", "https:")})).status, 403);
  assert.equal((await post(body, {"sec-fetch-site": "cross-site"})).status, 403);
  assert.equal((await post(body, {"content-type": "text/plain"})).status, 415);
  assert.equal((await post("{")).status, 400);
  assert.equal((await post(JSON.stringify({idea: "x".repeat(2001)}))).status, 400);
  assert.equal((await post("x".repeat(8193))).status, 413);
  assert.equal(calls.length, 0);
  assert.deepEqual(await (await post(body)).json(), {status: "running"});
  assert.equal(calls[0].url, "http://127.0.0.1:7700/api/agent/areas");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].options.body), {idea: "Review task-runner"});
  assert.equal(calls[0].options.redirect, "error");
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  result = new Error("refused", {cause: {code: "ECONNREFUSED"}});
  assert.equal((await post(body)).status, 503);
  result = new DOMException("timeout", "TimeoutError");
  assert.equal((await post(body)).status, 502);
  result = new Response("", {status: 503});
  assert.equal((await post(body)).status, 502);
  result = new Response("", {status: 400});
  assert.equal((await post(body)).status, 400);
});
