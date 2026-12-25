#!/usr/bin/env node
/* Phone load gate: 390x844, 1.6 Mbps, 150 ms latency, 4x slower CPU, cold cache.
   node tests/load.mjs                 gates this checkout
   node tests/load.mjs ../base .       interleaves checkouts for a comparison; the last one is gated
   Needs Playwright where Node can resolve it. RUNS=9 changes the run count. */
import assert from "node:assert/strict";
import {readdir, readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {createRequire} from "node:module";
import {extname, join, relative, resolve, sep} from "node:path";
import {fileURLToPath} from "node:url";
import {gzipSync} from "node:zlib";

const {chromium} = createRequire(import.meta.url)("playwright");
const TARGET = {lcpMs: 1000, kbBeforeLcp: 110, requestsBeforeLcp: 14};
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
      const raw = await readFile(file), text = /^text|json|svg/.test(type);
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
  cdp.on("Network.requestWillBeSent", event => { origin ??= event.timestamp; started.push(event.timestamp); });
  cdp.on("Network.loadingFinished", event => received.push([event.timestamp, event.encodedDataLength]));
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
    // A transfer still in flight at LCP is not in the KB, but its request is in the count.
    kbBeforeLcp: kb(received.filter(([time]) => before(time))), requestsBeforeLcp: started.filter(before).length,
    kbTotal: kb(received), requestsTotal: started.length,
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
  return {tapMs: Math.round(tapped), tapToCodeMs: Math.round(code - tapped), errors: errors.length};
}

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
    return {root: site.root, runs: RUNS, median: mid, lcpMs: runs.map(run => run.lcpMs).sort((a, b) => a - b)};
  });
  for (const report of reports) console.log(JSON.stringify(report));
  const {median: got} = reports.at(-1);
  for (const [key, limit] of Object.entries(TARGET)) {
    if (got[key] > limit) failures.push(`${key} is ${got[key]}, over the ${limit} limit`);
  }
  if (got.overflowPx > 0) failures.push(`the page overflows sideways by ${got.overflowPx}px`);
  if (got.errors) failures.push(`${got.errors} page errors`);
} finally {
  await browser.close();
  for (const site of sites) site.close();
}
for (const failure of failures) console.error("FAIL " + failure);
console.log(failures.length ? `LOAD GATE FAILED: ${failures.length}` : "LOAD GATE PASSED");
process.exitCode = failures.length ? 1 : 0;
