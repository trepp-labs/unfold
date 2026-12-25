#!/usr/bin/env node
/* Phone load gate: 390x844, 1.6 Mbps, 150 ms latency, 4x slower CPU, cold cache.
   node tests/load.mjs                 gates this checkout
   node tests/load.mjs ../base .       interleaves checkouts for a comparison; the last one is gated
   Blocks on what is exact: bytes, library requests before the lesson shows, page errors and the checks below.
   Time and request count only advise, because time depends on how busy the machine is. BLOCK_TIME=1 on a quiet
   machine makes time block too. RUNS=11 changes the run count. Needs Playwright where Node can resolve it. */
import assert from "node:assert/strict";
import {readdir, readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {createRequire} from "node:module";
import {extname, join, relative, resolve, sep} from "node:path";
import {fileURLToPath} from "node:url";
import {gzipSync} from "node:zlib";

const {chromium} = createRequire(import.meta.url)("playwright");
const BLOCK = {kbBeforeLcp: 110, libraryRequestsBeforeLcp: 0, ...(process.env.BLOCK_TIME && {lcpMs: 1000})};
const ADVISE = {lcpMs: 1000, requestsBeforeLcp: 14};
const RUNS = Number(process.env.RUNS || 5);
assert.ok(Number.isInteger(RUNS) && RUNS > 0, "RUNS must be a positive integer");
const roots = process.argv.length > 2 ? process.argv.slice(2).map(arg => resolve(arg)) : [fileURLToPath(new URL("..", import.meta.url))];
const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".mp3": "audio/mpeg",
};

async function serve(root) {
  // Only files found under the root are served, so a request can never name a path outside it.
  const files = new Map();
  for (const entry of await readdir(root, {recursive: true, withFileTypes: true})) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    files.set("/" + relative(root, full).split(sep).join("/"), full);
  }
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
      const file = files.get(path.endsWith("/") ? path + "index.html" : path);
      if (!file) return res.writeHead(404).end();
      const type = TYPES[extname(file)] ?? "application/octet-stream";
      const raw = await readFile(file), text = /(?:^text\/)|json|svg/.test(type);
      res.writeHead(200, {"content-type": type, ...(text && {"content-encoding": "gzip"})}).end(text ? gzipSync(raw) : raw);
    } catch {
      res.writeHead(400).end();
    }
  });
  await new Promise(ready => server.listen(0, "127.0.0.1", ready));
  return {root, url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close()};
}

async function phone(browser) {
  const context = await browser.newContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, serviceWorkers: "block"});
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 93_750});
  await cdp.send("Emulation.setCPUThrottlingRate", {rate: 4});
  await page.addInitScript(() => {
    const seen = window.__load = {lcp: 0, cls: 0, live: 0, code: 0};
    new PerformanceObserver(list => { for (const entry of list.getEntries()) seen.lcp = entry.startTime; })
      .observe({type: "largest-contentful-paint", buffered: true});
    new PerformanceObserver(list => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) seen.cls += entry.value; })
      .observe({type: "layout-shift", buffered: true});
    // live: the player is wired, so Start works. code: the first characters of the lesson's code are on screen.
    (function watch() {
      if (!seen.live && window.Unfold?.engine) seen.live = performance.now();
      const code = document.querySelector(".uf-ed-code");
      const text = code?.getClientRects().length ? (code.querySelector(".CodeMirror-code") || code).innerText : "";
      if (!seen.code && /function/.test(text)) seen.code = performance.now();
      if (!seen.live || !seen.code) requestAnimationFrame(watch);
    })();
  });
  return {context, page, cdp, errors};
}

async function measureLoad(browser, site) {
  const {context, page, cdp, errors} = await phone(browser);
  const started = [], received = [];
  let origin;
  const libraries = [];
  cdp.on("Network.requestWillBeSent", event => {
    origin ??= event.timestamp;
    started.push(event.timestamp);
    if (event.request.url.includes("/vendor/")) libraries.push(event.timestamp);
  });
  // Counted as the bytes arrive, so a file still in flight at LCP counts for what it has used.
  cdp.on("Network.dataReceived", event => received.push([event.timestamp, event.encodedDataLength]));
  await page.goto(site.url, {waitUntil: "load", timeout: 60_000});
  await page.waitForTimeout(1500);
  const seen = await page.evaluate(() => ({
    ...window.__load,
    fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0,
    overflowPx: document.documentElement.scrollWidth - innerWidth,
  }));
  await context.close();
  const before = time => (time - origin) * 1000 <= seen.lcp;
  const kb = list => Math.round(list.reduce((sum, [, bytes]) => sum + bytes, 0) / 1024);
  return {
    lcpMs: Math.round(seen.lcp), fcpMs: Math.round(seen.fcp), startLiveMs: Math.round(seen.live),
    kbBeforeLcp: kb(received.filter(([time]) => before(time))), requestsBeforeLcp: started.filter(before).length,
    libraryRequestsBeforeLcp: libraries.filter(before).length,
    // The background fetch of both libraries lands here. It is reported, never gated.
    kbAfterLcp: kb(received.filter(([time]) => !before(time))), requestsTotal: started.length,
    cls: Number(seen.cls.toFixed(3)), overflowPx: seen.overflowPx, errors: errors.length,
  };
}

/* Someone who taps Start the moment it appears. */
async function measureTap(browser, site) {
  const {context, page, errors} = await phone(browser);
  await page.goto(site.url, {waitUntil: "commit"});
  await page.locator("#ufBigPlay").tap({timeout: 60_000});
  const tapped = await page.evaluate(() => performance.now());
  await page.waitForFunction(() => window.__load.code, null, {timeout: 60_000});
  const code = await page.evaluate(() => window.__load.code);
  await context.close();
  return {tapMs: Math.round(tapped), firstCodeMs: Math.round(code), errors: errors.length};
}

/* ---------- what must still work when the libraries are late, missing, or the network is off ---------- */
const VENDOR = "**/vendor/**";
async function desk(browser, width = 390) {
  const context = await browser.newContext({viewport: {width, height: 844}, serviceWorkers: "block"});
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  return {context, page, errors};
}
const ready = page => page.waitForFunction(() => window.Unfold?.engine);
// Positions are inside the editor, because the whole stage slides in when a step opens.
const codeLines = page => page.evaluate(() => [...document.querySelectorAll(".uf-ed-plain > div, .CodeMirror-line")].map(line => {
  const pane = document.querySelector(".uf-ed-code").getBoundingClientRect();
  const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT), range = document.createRange();
  let text = "", box = null;
  for (let node; (node = walk.nextNode());) {
    if (node.parentNode.getAttribute("aria-hidden")) continue;
    range.selectNodeContents(node);
    box ??= range.getBoundingClientRect();
    text += node.data.replaceAll("\u00a0", " ");   // CodeMirror keeps runs of spaces with these
  }
  return {text, x: box ? box.x - pane.x : 0, y: box ? box.y - pane.y : 0};
}));

const CHECKS = {
  async "code is on screen before CodeMirror, and does not move when it arrives"(browser, url) {
    for (const width of [390, 1280]) {
      const {context, page, errors} = await desk(browser, width);
      let release;
      const held = new Promise(go => { release = go; });
      await page.route(VENDOR, async route => { await held; await route.continue(); });
      await page.goto(url + "?lesson=1&step=9", {waitUntil: "commit"});
      await ready(page);
      await page.waitForFunction(() => /reduce/.test(document.querySelector(".uf-ed-plain")?.innerText));
      const before = await codeLines(page);
      release();
      await page.waitForSelector(".CodeMirror-line .cm-keyword");
      const after = await codeLines(page);
      assert.deepEqual(after.map(line => line.text), before.map(line => line.text));
      after.forEach((line, i) => assert.ok(Math.abs(line.x - before[i].x) <= 1 && Math.abs(line.y - before[i].y) <= 1,
        `${width}px: line ${i + 1} moved from ${before[i].x},${before[i].y} to ${line.x},${line.y}`));
      assert.equal(await page.locator(".uf-ed-plain").count(), 0);
      assert.equal(await page.locator(".uf-ed-chip").innerText(), "YOUR SANDBOX");
      assert.deepEqual(errors, []);
      await context.close();
    }
  },
  async "CodeMirror can take over in the middle of typing"(browser, url) {
    const {context, page, errors} = await desk(browser);
    let release;
    const held = new Promise(go => { release = go; });
    await page.route(VENDOR, async route => { await held; await route.continue(); });
    await page.goto(url, {waitUntil: "commit"});
    await ready(page);
    await page.locator("#ufBigPlay").click();
    await page.waitForFunction(() => /total/.test(document.querySelector(".uf-ed-plain")?.innerText));
    release();
    await page.waitForSelector(".CodeMirror");
    const caught = await page.evaluate(() => document.querySelector(".CodeMirror").CodeMirror.getValue());
    const want = await page.evaluate(() => window.Unfold.demos[0].beats[0].do.find(action => action.edit).edit.to);
    assert.ok(caught.length < want.length, "The takeover came after the typing, so this check proved nothing");
    await page.waitForFunction(text => document.querySelector(".CodeMirror").CodeMirror.getValue() === text, want, {timeout: 8000});
    assert.deepEqual(errors, []);
    await context.close();
  },
  async "a button pressed before the engine is ready still works"(browser, url) {
    for (const [button, worked] of [
      ["#ufShare", () => document.getElementById("ufShareDialog").open],
      ["#ufNewQuestion", () => document.getElementById("ufNewDialog").open],
      ["#ufVoice", () => document.getElementById("ufVoice").getAttribute("aria-pressed") === "true"],
      ["#ufNext", () => document.getElementById("ufCount").textContent.startsWith("2 /")],
      ["#ufAskJump", () => document.activeElement.id === "ufQ"],
      ["#ufBigPlay", () => document.getElementById("ufPlay").textContent === "Pause"],
    ]) {
      const {context, page, errors} = await desk(browser);
      let release;
      const held = new Promise(go => { release = go; });
      await page.route("**/js/engine.js", async route => { await held; await route.continue(); });
      await page.goto(url, {waitUntil: "commit"});
      await page.waitForSelector("#ufPlayer.uf-fresh[data-cart]");   // the first thing a viewer can see to press
      await page.evaluate(selector => document.querySelector(selector).click(), button);
      assert.equal(await page.evaluate(() => !!window.Unfold?.engine), false);
      release();
      await page.waitForFunction(worked, null, {timeout: 8000}).catch(() => assert.fail(button + " lost its press"));
      assert.deepEqual(errors, []);
      await context.close();
    }
  },
  async "the lesson plays, and the editor arrives, when lazy.js is the last file in"(browser, url) {
    const {context, page, errors} = await desk(browser);
    let release;
    const held = new Promise(go => { release = go; });
    await page.route("**/js/lazy.js", async route => { await held; await route.continue(); });
    await page.goto(url, {waitUntil: "commit"});
    await ready(page);
    assert.equal(await page.locator("#ufTabs button").count(), 6);
    release();
    await page.waitForFunction(() => window.Unfold.lazy?.codemirror.now);
    assert.equal(await page.locator("#ufTabs button").count(), 6);
    await page.locator("#ufNext").click();
    await page.waitForSelector(".CodeMirror-line .cm-keyword");
    assert.deepEqual(errors, []);
    await context.close();
  },
  async "marked lines survive the takeover, and a failed CodeMirror is tried again"(browser, url) {
    const {context, page} = await desk(browser);
    let blocked = true;
    await page.route(VENDOR, route => blocked ? route.abort() : route.continue());
    await page.goto(url + "?lesson=1&step=4");
    await page.waitForSelector(".uf-ed-plain .uf-ed-mark");
    const marked = () => page.evaluate(() => [...document.querySelectorAll(".uf-ed-plain > div, .CodeMirror-code > div")]
      .flatMap((line, i) => line.matches(".uf-ed-mark") || line.querySelector(".uf-ed-mark") ? [i] : []));
    const before = await marked();
    blocked = false;
    await page.evaluate(() => window.Unfold.engine.step(3, false));
    await page.waitForSelector(".CodeMirror .uf-ed-mark");
    assert.deepEqual(await marked(), before);
    await context.close();
  },
  async "one missing language file leaves the editor usable"(browser, url) {
    const {context, page} = await desk(browser);
    await page.route("**/mode/clike.js", route => route.abort());
    await page.goto(url + "?lesson=1&step=9");
    await page.waitForSelector(".CodeMirror-line .cm-keyword");
    assert.equal(await page.locator(".uf-ed-chip").innerText(), "YOUR SANDBOX");
    await context.close();
  },
  async "maths shows as TeX while KaTeX stalls, then is typeset"(browser, url) {
    const {context, page} = await desk(browser);
    let release;
    const held = new Promise(go => { release = go; });
    await page.route("**/katex.min.js", async route => { await held; await route.continue(); });
    await page.goto(url + "?lesson=2&step=4", {waitUntil: "commit"});
    await page.waitForFunction(() => /x/.test(document.querySelector(".uf-math-raw")?.innerText));
    release();
    await page.waitForSelector(".uf-math .katex");
    assert.equal(await page.locator(".uf-math-raw").count(), 0);
    await context.close();
  },
  async "with both libraries blocked, code runs and maths stays readable"(browser, url) {
    const {context, page} = await desk(browser);
    await page.route(VENDOR, route => route.abort());
    await page.goto(url + "?lesson=1&step=8");
    await page.waitForFunction(() => /15/.test(document.querySelector(".uf-ed-out").textContent));
    assert.match(await page.locator(".uf-ed-code").innerText(), /i < items\.length/);
    await page.goto(url + "?lesson=2&step=4");
    await page.waitForFunction(() => document.querySelectorAll(".uf-math-raw").length > 0);
    assert.match(await page.locator(".uf-math").first().innerText(), /x/);
    await context.close();
  },
  async "maths is typeset when KaTeX arrives after the step"(browser, url) {
    const {context, page, errors} = await desk(browser);
    let release;
    const held = new Promise(go => { release = go; });
    await page.route(VENDOR, async route => { await held; await route.continue(); });
    await page.goto(url + "?lesson=2&step=4", {waitUntil: "commit"});
    await ready(page);
    await page.waitForSelector(".uf-math-line");
    const board = () => page.evaluate(() => document.querySelector(".uf-math").getBoundingClientRect().height);
    const before = await board();
    assert.equal(await page.locator(".uf-math .katex").count(), 0);
    release();
    await page.waitForSelector(".uf-math .katex");
    assert.equal(await page.locator(".uf-math .katex-display").count(), await page.locator(".uf-math-line").count());
    assert.ok(Math.abs(await board() - before) <= 8, `The maths block moved from ${before}px to ${await board()}px`);
    assert.deepEqual(errors, []);
    await context.close();
  },
  async "an exported deck shows its code and maths with the network off"(browser, url) {
    const {context, page} = await desk(browser);
    await page.goto(url);
    await ready(page);
    const decks = await page.evaluate(() => [0, 1].map(i => window.Unfold.share.standaloneHtml(window.Unfold.demos[i])));
    await context.close();
    for (const [i, html] of decks.entries()) {
      const offline = await desk(browser);
      const requests = [];
      offline.page.on("request", request => requests.push(request.url()));
      await offline.context.setOffline(true);
      await offline.page.setContent(html);
      if (i === 0) assert.match(await offline.page.locator("#ufCode").innerText(), /function total/);
      else {
        for (let step = 0; step < 4 && !await offline.page.locator(".code-pre", {hasText: "x^2"}).count(); step++) await offline.page.locator("#ufNext").click();
        assert.ok(await offline.page.locator(".code-pre", {hasText: "x^2"}).count(), "The exported maths lesson never showed its maths");
      }
      assert.deepEqual(requests, []);
      assert.deepEqual(offline.errors, []);
      await offline.context.close();
    }
  },
};

const median = values => [...values].sort((a, b) => a - b)[values.length >> 1];
const sites = await Promise.all(roots.map(serve));
const browser = await chromium.launch();
const failures = [];
try {
  const loads = sites.map(() => []), taps = sites.map(() => []);
  for (let run = 0; run < RUNS; run++) {
    for (const [i, site] of sites.entries()) {
      loads[i].push(await measureLoad(browser, site));
      taps[i].push(await measureTap(browser, site));
    }
  }
  const reports = sites.map((site, i) => {
    const runs = loads[i].map((load, run) => ({...load, ...taps[i][run], errors: load.errors + taps[i][run].errors}));
    const mid = Object.fromEntries(Object.keys(runs[0]).map(key => [key, median(runs.map(run => run[key]))]));
    mid.errors = runs.reduce((sum, run) => sum + run.errors, 0);
    return {root: site.root, runs: RUNS, median: mid, lcpMs: runs.map(run => run.lcpMs)};
  });
  for (const report of reports) console.log(JSON.stringify(report));
  const {median: got} = reports.at(-1);
  for (const [key, limit] of Object.entries(BLOCK)) {
    if (got[key] > limit) failures.push(`${key} is ${got[key]}, over the ${limit} limit`);
  }
  for (const [key, limit] of Object.entries(ADVISE)) {
    if (got[key] > limit) console.log(`ADVICE ${key} is ${got[key]}, over the ${limit} target`);
  }
  if (reports.length > 1) console.log(`LCP is ${(got.lcpMs / reports[0].median.lcpMs * 100).toFixed(0)}% of the first checkout's, same machine and session`);
  if (got.overflowPx > 0) failures.push(`the page overflows sideways by ${got.overflowPx}px`);
  if (got.errors) failures.push(`${got.errors} page errors`);
  // Timing is done, so these can share the machine.
  await Promise.all(Object.entries(CHECKS).map(async ([name, check]) => {
    try {
      await check(browser, sites.at(-1).url);
      console.log("PASS " + name);
    } catch (error) {
      failures.push(`${name}: ${error.message}`);
    }
  }));
} finally {
  await browser.close();
  for (const site of sites) site.close();
}
for (const failure of failures) console.error("FAIL " + failure);
console.log(failures.length ? `LOAD GATE FAILED: ${failures.length}` : "LOAD GATE PASSED");
process.exitCode = failures.length ? 1 : 0;
