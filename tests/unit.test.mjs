#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function createUnfoldVm() {
  const windowObj = {
    matchMedia: () => ({ matches: false }),
    location: { protocol: "https:", hostname: "trepp-labs.github.io", origin: "https://trepp-labs.github.io", pathname: "/unfold/", search: "", hash: "" },
  };
  const context = vm.createContext({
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
