#!/usr/bin/env node
import { unfoldServer } from "../serve.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
let screenshotDir = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--screenshots" && args[i + 1]) {
    screenshotDir = path.resolve(ROOT, args[++i]);
  }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".bin": "application/octet-stream",
};

const ROOT_PREFIX = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;

function startServer() {
  const probeHits = [];
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let urlPath;
      try {
        urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      } catch {
        res.writeHead(400);
        res.end("Bad Request");
        return;
      }
      if (urlPath.includes("\0")) {
        res.writeHead(400);
        res.end("Bad Request");
        return;
      }
      if (urlPath === "/p1-probe") {
        probeHits.push({ method: req.method, url: req.url });
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("hit");
        return;
      }
      const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const filePath = path.resolve(ROOT, rel);
      if (filePath !== ROOT && !filePath.startsWith(ROOT_PREFIX)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
        res.end(data);
      });
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, probeHits });
    });
  });
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/local/bin/google-chrome",
    "/usr/local/bin/chromium",
    "/opt/homebrew/bin/chromium",
    "/snap/bin/chromium",
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error("No Chrome/Chromium binary found. Set CHROME_PATH.");
}

async function launchChrome() {
  const chromePath = findChrome();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "unfold-chrome-"));
  const proc = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for Chrome DevTools:\n${stderr}`)), 15000);
    proc.stderr.on("data", chunk => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on("exit", code => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${stderr}`));
    });
  });

  const httpBase = wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "");
  const targetsResp = await fetch(`${httpBase}/json/list`);
  const targets = await targetsResp.json();
  const pageTarget = targets.find(t => t.type === "page") || targets[0];
  assert.ok(pageTarget?.webSocketDebuggerUrl, "No page target found in headless Chrome");

  const openSockets = [];
  async function attachTarget(debuggerUrl) {
    const ws = new WebSocket(debuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    openSockets.push(ws);

    let nextId = 1;
    const pending = new Map();
    const listeners = new Map();

    ws.addEventListener("message", event => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method && listeners.has(msg.method)) {
        for (const fn of listeners.get(msg.method)) fn(msg.params);
      }
    });

    const page = {
      send(method, params = {}, timeoutMs = 15000) {
        const id = nextId++;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            if (pending.delete(id)) reject(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
          }, timeoutMs);
          pending.set(id, {
            resolve: val => { clearTimeout(timer); resolve(val); },
            reject: err => { clearTimeout(timer); reject(err); },
          });
          ws.send(JSON.stringify({ id, method, params }));
        });
      },
      on(method, fn) {
        if (!listeners.has(method)) listeners.set(method, []);
        listeners.get(method).push(fn);
      },
      off(method, fn) {
        const list = listeners.get(method);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      async evaluate(expression) {
        const res = await this.send("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (res.exceptionDetails) {
          const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
          throw new Error(`Page evaluation failed: ${desc}`);
        }
        return res.result?.value;
      },
      async navigate(url, timeoutMs = 15000) {
        await this.send("Page.bringToFront");
        const loaded = new Promise((resolve, reject) => {
          const cleanup = () => { clearTimeout(timer); this.off("Page.loadEventFired", handler); };
          const handler = () => { cleanup(); resolve(); };
          const timer = setTimeout(() => { cleanup(); reject(new Error(`Navigation timeout after ${timeoutMs}ms: ${url}`)); }, timeoutMs);
          this.on("Page.loadEventFired", handler);
        });
        await this.send("Page.navigate", { url });
        await loaded;
        await this.evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
      },
      async setViewport(width, height, mobile = false) {
        await this.send("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: mobile ? 2 : 1,
          mobile,
        });
        await this.evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
      },
      async screenshot(filePath) {
        const { data } = await this.send("Page.captureScreenshot", { format: "png" });
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, Buffer.from(data, "base64"));
      },
    };
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Log.enable");
    return page;
  }

  const cdp = await attachTarget(pageTarget.webSocketDebuggerUrl);
  cdp.openTab = async (url = "about:blank") => {
    const resp = await fetch(`${httpBase}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
    assert.equal(resp.ok, true, `Failed to open second Chrome tab: HTTP ${resp.status}`);
    const target = await resp.json();
    assert.ok(target?.webSocketDebuggerUrl, "Second tab target missing webSocketDebuggerUrl");
    const tab = await attachTarget(target.webSocketDebuggerUrl);
    tab.closeTab = async () => {
      try { await fetch(`${httpBase}/json/close/${target.id}`); } catch {}
    };
    return tab;
  };
  cdp.close = async () => {
    for (const sock of openSockets) { try { sock.close(); } catch {} }
    try { proc.kill("SIGTERM"); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  };
  return cdp;
}

// A valid import closes the dialog after saving and loading the lesson.
// A background tab can defer the close event until it renders again.
const importAndWait = `await new Promise(resolve => {
  const dialog = document.getElementById("ufNewDialog");
  const observer = new MutationObserver(() => {
    if (dialog.open) return;
    observer.disconnect();
    resolve();
  });
  observer.observe(dialog, {attributes: true, attributeFilter: ["open"]});
  document.getElementById("ufImportPlay").click();
});`;

async function run() {
  const started = Date.now();
  const { server, baseUrl, probeHits } = await startServer();
  const cdp = await launchChrome();
  const errors = [];

  cdp.on("Runtime.exceptionThrown", params => {
    const desc = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || "Unknown exception";
    errors.push(`Page exception: ${desc}`);
  });
  cdp.on("Runtime.consoleAPICalled", params => {
    if (params.type === "error") {
      const text = (params.args || []).map(a => a.value ?? a.description ?? "").join(" ");
      errors.push(`Console error: ${text}`);
    }
  });
  cdp.on("Log.entryAdded", params => {
    const entry = params.entry || {};
    if (entry.level === "error" || /Content Security Policy/i.test(entry.text || "")) {
      errors.push(`Browser log (${entry.source || "unknown"}): ${entry.text}`);
    }
  });

  try {
    await cdp.setViewport(1280, 800, false);
    await cdp.navigate(`${baseUrl}/`);

    const start = await cdp.evaluate(`(async () => {
      const player = window.Unfold.engine;
      const tab = document.querySelector("#ufTabs button");
      const start = document.getElementById("ufBigPlay");
      const visible = start.getClientRects().length > 0;
      start.click();
      const focused = document.activeElement.id;
      await player.pause();
      await player.load(1, false);
      await player.step(2, false);
      return {
        visible, focused,
        sameTab: tab === document.querySelector("#ufTabs button"),
        current: [...document.querySelectorAll('#ufTimeline [aria-current="step"]')].map(step => step.dataset.k),
      };
    })()`);
    assert.deepEqual(start, { visible: true, focused: "ufPlay", sameTab: true, current: ["2"] });

    // 1. All 6 built-in lessons load & advance cleanly
    const lessonSummary = await cdp.evaluate(`(async () => {
      const U = window.Unfold;
      const results = [];
      for (let i = 0; i < U.builtinLessons.length; i++) {
        await U.engine.load(i, false);
        const lesson = U.builtinLessons[i];
        const title = document.getElementById("ufTitle").textContent;
        const count0 = document.getElementById("ufCount").textContent;
        const board0 = document.getElementById("ufBoard").children.length;
        await U.engine.step(1, false);
        const count1 = document.getElementById("ufCount").textContent;
        await U.engine.step(lesson.beats.length - 1, false);
        const countEnd = document.getElementById("ufCount").textContent;
        const boardEnd = document.getElementById("ufBoard").children.length;
        results.push({ index: i, expectedTitle: lesson.title, title, total: lesson.beats.length, count0, count1, countEnd, board0, boardEnd });
      }
      return results;
    })()`);

    assert.equal(lessonSummary.length, 6, `Expected 6 built-in lessons, got ${lessonSummary.length}`);
    for (const item of lessonSummary) {
      assert.equal(item.title, item.expectedTitle, `Lesson ${item.index + 1} title mismatch`);
      assert.equal(item.count0, `1 / ${item.total}`, `Lesson ${item.index + 1} initial count mismatch`);
      assert.equal(item.count1, `2 / ${item.total}`, `Lesson ${item.index + 1} step 2 count mismatch`);
      assert.equal(item.countEnd, `${item.total} / ${item.total}`, `Lesson ${item.index + 1} final step count mismatch`);
      assert.ok(item.board0 > 0 && item.boardEnd > 0, `Lesson ${item.index + 1} rendered empty board`);
    }
    console.log("PASS [1/19] All 6 built-in lessons load and advance cleanly");

    // A learner's Run replaces the crash feedback, not the scripted lesson.
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    for (const width of [390, 1280]) {
      await cdp.setViewport(width, 844, width === 390);
      await cdp.navigate(`${baseUrl}/?lesson=1&step=3`);
      const cart = await cdp.evaluate(`(async () => {
        const run = document.querySelector(".uf-ed-run");
        const out = document.querySelector(".uf-ed-out");
        const box = document.querySelector(".CodeMirror");
        const cm = box.CodeMirror;
        const waitFor = async test => {
          for (let i = 0; i < 500; i++) {
            if (test()) return;
            await new Promise(r => setTimeout(r, 20));
          }
          throw new Error("Timed out waiting for cart step or console: " + out.textContent);
        };
        const feedback = () => ({
          warning: !!document.querySelector(".uf-callout-bad")?.getClientRects().length,
          caption: document.getElementById("ufCaption").textContent,
          result: out.lastElementChild?.textContent,
        });
        await waitFor(() => !run.disabled && out.querySelector(".uf-ed-l-err"));
        const scripted = feedback();
        cm.replaceRange("", {line: 2, ch: 21}, {line: 2, ch: 22});
        // Reproduce tapping Run with the code above the fold on a narrow page.
        if (innerWidth === 390) window.scrollBy(0, run.getBoundingClientRect().top - 24);
        run.click();
        await waitFor(() => out.querySelector(".uf-ed-l-val"));
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const fixed = feedback();
        const codeVisible = box.getBoundingClientRect().top >= 0 && out.getBoundingClientRect().bottom <= innerHeight;
        cm.undo();
        run.click();
        await waitFor(() => out.querySelector(".uf-ed-l-err"));
        const failed = feedback();
        cm.redo();
        run.click();
        await waitFor(() => out.querySelector(".uf-ed-l-val"));
        document.getElementById("ufReplayStep").click();
        await waitFor(() => out.querySelector(".uf-ed-l-err") && feedback().warning);
        const replay = feedback();
        const playing = window.Unfold.engine.state().playing;
        const runDisabled = run.disabled;
        const extraKeys = cm.getOption("extraKeys");
        run.click();
        extraKeys["Ctrl-Enter"](cm);
        extraKeys["Cmd-Enter"](cm);
        return {scripted, fixed, failed, replay, duringPlayback: feedback(), playing, runDisabled, codeVisible};
      })()`);
      assert.equal(cart.scripted.warning, true);
      assert.match(cart.scripted.result, /TypeError.*price/);
      assert.equal(cart.fixed.result, "→ 15");
      assert.equal(cart.fixed.warning, false, `Learner's working cart still shows the warning at ${width}px`);
      assert.equal(cart.fixed.caption, "Your code ran without errors.");
      if (width === 390) assert.equal(cart.codeVisible, true, "Narrow Run must bring code and result into view together");
      assert.deepEqual(cart.failed, cart.scripted, "Broken cart must show the error again");
      assert.deepEqual(cart.replay, cart.scripted, "Replay must restore the scripted crash");
      assert.equal(cart.playing, true, "Run must be tested while the crash beat is playing");
      assert.equal(cart.runDisabled, true, "Run button must be disabled during playback");
      assert.deepEqual(cart.duringPlayback, cart.replay, "Run button and shortcuts must leave the scripted feedback intact during playback");
    }
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
    console.log("PASS Cart Run feedback, narrow code visibility, failure, Replay, and Run blocked during playback at 390px and 1280px");

    // 2. ?lesson=6&step=2 deep link + interactive cutaway pin
    await cdp.navigate(`${baseUrl}/?lesson=6&step=2`);
    const deepLinkCheck = await cdp.evaluate(`(async () => {
      const countBefore = document.getElementById("ufCount").textContent;
      const title = document.getElementById("ufTitle").textContent;
      const pins = [...document.querySelectorAll("#ufBoard [data-layer-target]")];
      const pinTargets = pins.map(p => p.dataset.layerTarget);
      const targetPin = pins.find(p => p.dataset.layerTarget === "convection") || pins.find(p => p.dataset.layerTarget !== "radiative");
      if (!targetPin) return { countBefore, title, pinCount: pins.length, pinTargets, jumped: false };
      targetPin.click();
      await new Promise(r => setTimeout(r, 120));
      const countAfter = document.getElementById("ufCount").textContent;
      const overflowDesktop = document.documentElement.scrollWidth > window.innerWidth;
      const solarEl = document.querySelector("#ufBoard .uf-diagram-solar");
      const solarStyle = solarEl ? getComputedStyle(solarEl) : null;
      return {
        countBefore,
        countAfter,
        title,
        pinCount: pins.length,
        pinTargets,
        clicked: targetPin.dataset.layerTarget,
        overflowDesktop,
        solarPos: solarStyle?.position || "",
        solarRadius: solarStyle?.borderRadius || ""
      };
    })()`);

    assert.ok(deepLinkCheck.countBefore.startsWith("2 / "), `Expected step 2 on deep link, got ${deepLinkCheck.countBefore}`);
    assert.ok(deepLinkCheck.pinCount >= 4, `Expected solar cutaway pins, got ${deepLinkCheck.pinCount}`);
    assert.notEqual(deepLinkCheck.countAfter, deepLinkCheck.countBefore, `Clicking cutaway pin "${deepLinkCheck.clicked}" did not jump steps`);
    assert.equal(deepLinkCheck.overflowDesktop, false, "Desktop 1280px has horizontal overflow");
    assert.equal(deepLinkCheck.solarPos, "relative", `Solar diagram CSS did not apply (position=${deepLinkCheck.solarPos})`);
    assert.equal(deepLinkCheck.solarRadius, "50%", `Solar diagram CSS did not apply (borderRadius=${deepLinkCheck.solarRadius})`);
    console.log(`PASS [2/19] ?lesson=6&step=2 deep link + interactive cutaway pin (${deepLinkCheck.countBefore} -> ${deepLinkCheck.countAfter})`);

    if (screenshotDir) {
      await cdp.navigate(`${baseUrl}/?lesson=6&step=2`);
      await cdp.screenshot(path.join(screenshotDir, "desktop-1280-player.png"));
    }

    // 3. notes() exports all 9 blocks-text.js block types cleanly
    const exportCheck = await cdp.evaluate(`(() => {
      const synthetic = {
        title: "All Nine Text Blocks",
        kind: "Idea",
        beats: [{
          chapter: "Overview",
          say: "Testing every text block type.",
          do: [
            { show: { type: "title", text: "Block Title", sub: "Block Subtitle" } },
            { show: { type: "text", text: "Plain paragraph body" } },
            { show: { type: "list", items: ["First item", "Second item"], ordered: true, hot: 1 } },
            { show: { type: "chips", items: ["alpha", "beta"], hot: 0 } },
            { show: { type: "callout", text: "Important takeaway", tone: "warn" } },
            { show: { type: "big", value: "99%", label: "reliability" } },
            { show: { type: "quote", text: "Simplicity is prerequisite for reliability.", by: "Dijkstra" } },
            { show: { type: "table", head: ["ColA", "ColB"], rows: [["r1a", "r1b"], ["r2a", "r2b"]], hot: 1 } },
            { show: { type: "compare", left: { label: "Before", text: "old()" }, right: { label: "After", text: "new()" }, mono: true } },
          ]
        }]
      };
      const rows = window.Unfold.share.notes(synthetic);
      const md = window.Unfold.share.markdown(rows);
      return { rowCount: rows.length, md };
    })()`);

    for (const needle of [
      "Block Title",
      "Block Subtitle",
      "Plain paragraph body",
      "1. First item",
      "2. Second item (focus)",
      "alpha (focus) · beta",
      "Careful: Important takeaway",
      "99% — reliability",
      "> “Simplicity is prerequisite for reliability.” — Dijkstra",
      "ColA \\| ColB",
      "r2a \\| r2b (focus)",
      "Before: old()",
      "After: new()",
    ]) {
      assert.ok(exportCheck.md.includes(needle), `Markdown export missing expected text: ${needle}\n---\n${exportCheck.md}`);
    }
    console.log("PASS [3/19] notes() & markdown() export all 9 blocks-text.js block types cleanly");

    // 4. demoLink() preserves ?step=N
    const linkCheck = await cdp.evaluate(`(async () => {
      await window.Unfold.engine.load(5, false);
      const linkStep1 = window.Unfold.share.demoLink();
      await window.Unfold.engine.step(2, false);
      const linkStep3 = window.Unfold.share.demoLink();
      const deadOpenDesktop = document.getElementById("ufOpenDesktop");
      return { linkStep1, linkStep3, hasDeadOpenDesktop: !!deadOpenDesktop };
    })()`);

    assert.ok(linkCheck.linkStep1.includes("lesson=6") && !linkCheck.linkStep1.includes("step="), `Unexpected step-1 demoLink: ${linkCheck.linkStep1}`);
    assert.ok(linkCheck.linkStep3.includes("lesson=6") && linkCheck.linkStep3.includes("step=3"), `Expected lesson=6&step=3 in demoLink, got: ${linkCheck.linkStep3}`);
    assert.equal(linkCheck.hasDeadOpenDesktop, false, "Dead #ufOpenDesktop element should be removed");
    console.log(`PASS [4/19] demoLink() preserves ?step=N (${linkCheck.linkStep3}) and #ufOpenDesktop is removed`);

    // 5. Hosted "Build a lesson" 2-step web flow (Copy prompt + Import & Play)
    const webFlowCheck = await cdp.evaluate(`(async () => {
      document.getElementById("ufNewQuestion").click();
      const dialog = document.getElementById("ufNewDialog");
      const webVisible = !document.getElementById("ufNewWeb").hidden;
      const desktopFormHidden = document.getElementById("ufNewForm").hidden;

      // Step 1: Copy prompt
      const topicEl = document.getElementById("ufNewTopic");
      topicEl.value = "How do hash tables handle collisions?";
      let copiedText = "";
      try {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async t => { copiedText = t; } }
        });
      } catch {}
      document.getElementById("ufCopyPrompt").click();
      await new Promise(r => setTimeout(r, 50));
      const promptStatus = document.getElementById("ufCopyPromptStatus").textContent;
      const promptFallbackVal = document.getElementById("ufPromptFallback").value;
      const capturedPrompt = copiedText || promptFallbackVal;

      // Step 2a: Invalid JSON shows error and keeps dialog open
      const importEl = document.getElementById("ufNewImport");
      importEl.value = "{not valid json";
      document.getElementById("ufImportPlay").click();
      await new Promise(r => setTimeout(r, 50));
      const invalidStatus = document.getElementById("ufImportStatus").textContent;
      const stillOpenAfterInvalid = dialog.open;

      return {
        dialogOpen: dialog.open,
        webVisible,
        desktopFormHidden,
        promptHasMaterial: capturedPrompt.includes("How do hash tables handle collisions?"),
        promptStatus,
        invalidStatus,
        stillOpenAfterInvalid,
      };
    })()`);

    assert.equal(webFlowCheck.dialogOpen, true, "Build a lesson dialog failed to open");
    assert.equal(webFlowCheck.webVisible, true, "2-step web flow #ufNewWeb should be visible in hosted mode");
    assert.equal(webFlowCheck.desktopFormHidden, true, "Desktop live form #ufNewForm should be hidden in hosted mode");
    assert.equal(webFlowCheck.promptHasMaterial, true, "Copy prompt did not include user topic");
    assert.equal(webFlowCheck.stillOpenAfterInvalid, true, "Dialog should stay open on invalid JSON");
    assert.ok(webFlowCheck.invalidStatus.length > 0, "Expected validation error for invalid JSON");

    if (screenshotDir) {
      await cdp.screenshot(path.join(screenshotDir, "desktop-1280-build-dialog.png"));
    }

    // Step 2b: Valid JSON imports, closes dialog, loads lesson, and enables Share link
    const importResult = await cdp.evaluate(`(async () => {
      const validLesson = {
        kind: "Idea",
        title: "Imported Hash Table Lesson",
        beats: [
          { chapter: "Basics", say: "A hash function turns a key into an array index.", do: [{ show: { type: "title", text: "Hash Tables", sub: "Fast key lookup" } }] },
          { say: "Two keys can hash to the same slot.", do: [{ show: { type: "text", text: "That overlap is called a **collision**." } }] },
          { say: "Chaining stores colliding items in a bucket list.", do: [{ show: { type: "callout", text: "Good hash functions spread keys evenly.", tone: "good" } }] }
        ]
      };
      document.getElementById("ufNewImport").value = JSON.stringify(validLesson);
      ${importAndWait}
      const dialogClosed = !document.getElementById("ufNewDialog").open;
      const title = document.getElementById("ufTitle").textContent;
      const count = document.getElementById("ufCount").textContent;
      document.getElementById("ufShare").click();
      await new Promise(r => setTimeout(r, 150));
      const shareLinkEnabled = !document.getElementById("ufCopyLink").disabled;
      document.getElementById("ufShareDialog").close();
      return { dialogClosed, title, count, shareLinkEnabled };
    })()`);

    assert.equal(importResult.dialogClosed, true, "Dialog did not close after valid JSON import");
    assert.equal(importResult.title, "Imported Hash Table Lesson", `Unexpected imported title: ${importResult.title}`);
    assert.equal(importResult.count, "1 / 3", `Unexpected imported count: ${importResult.count}`);
    assert.equal(importResult.shareLinkEnabled, true, "Imported lesson should produce a shareable link");
    console.log("PASS [5/19] Hosted Build-a-lesson 2-step flow (Copy prompt + Import + Share)");

    // 6. Mobile 390px layout, >=44px tap targets, controls below caption/timeline & visual proof
    await cdp.setViewport(390, 844, true);
    await cdp.navigate(`${baseUrl}/?lesson=6&step=2`);
    const mobileCheck = await cdp.evaluate(`(() => {
      const overflowMobile = document.documentElement.scrollWidth > window.innerWidth;
      const tapTargets = [
        ...document.querySelectorAll(".uf-bar .uf-btn:not([hidden]), #ufNewQuestion, #ufTheme, .uf-replay-step, .uf-ask-jump, #ufTimeline .uf-seg, .uf-diagram-jump"),
      ].map(el => {
        const r = el.getBoundingClientRect();
        return { id: el.id || el.className, w: Math.round(r.width), h: Math.round(r.height) };
      }).filter(t => t.w > 0);
      const tooShort = tapTargets.filter(t => t.h < 44);
      return { overflowMobile, width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, tapCount: tapTargets.length, tooShort };
    })()`);
    assert.equal(mobileCheck.overflowMobile, false, `Mobile 390px horizontal overflow: scrollWidth=${mobileCheck.scrollWidth} > innerWidth=${mobileCheck.width}`);
    assert.deepEqual(mobileCheck.tooShort, [], `Mobile tap targets below 44px height: ${JSON.stringify(mobileCheck.tooShort)}`);
    if (screenshotDir) {
      await cdp.screenshot(path.join(screenshotDir, "mobile-390-player.png"));
      await cdp.evaluate(`document.getElementById("ufNewQuestion").click()`);
      await cdp.evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
      await cdp.screenshot(path.join(screenshotDir, "mobile-390-build-dialog.png"));
    }
    for (const width of [390, 511]) {
      await cdp.setViewport(width, 826, true);
      await cdp.navigate(`${baseUrl}/?lesson=5&step=3`);
      const finalStep = await cdp.evaluate(`(() => {
        document.getElementById("ufPlayer").scrollIntoView({block: "start"});
        const bottom = selector => document.querySelector(selector).getBoundingClientRect().bottom;
        return {
          count: document.getElementById("ufCount").textContent,
          caption: bottom(".uf-caption"),
          timeline: bottom("#ufTimeline"),
          controls: document.querySelector(".uf-bar").getBoundingClientRect().top,
        };
      })()`);
      assert.equal(finalStep.count, "3 / 3");
      assert.ok(finalStep.controls >= Math.max(finalStep.caption, finalStep.timeline) - 1,
        `Mobile controls overlap the final step at ${width}px: ${JSON.stringify(finalStep)}`);
      if (screenshotDir) {
        await cdp.evaluate('document.querySelector(".uf-bar").scrollIntoView({block: "end"})');
        await cdp.screenshot(path.join(screenshotDir, `mobile-${width}-end.png`));
      }
    }
    console.log(`PASS [6/19] Mobile 390px/511px layout fits, ${mobileCheck.tapCount} tap targets >=44px, controls clear caption & timeline`);

    // 7. P1 Security: imported beat-0 run is stripped, never persisted, and manual worker Run cannot bypass network locks
    await cdp.setViewport(1280, 800, false);
    await cdp.navigate(`${baseUrl}/`);
    const securityCheck = await cdp.evaluate(`(async () => {
      localStorage.removeItem("unfold.v2.mine");
      document.getElementById("ufNewQuestion").click();

      // Oversize payload rejected before parse
      document.getElementById("ufNewImport").value = "x".repeat(130 * 1024);
      document.getElementById("ufImportPlay").click();
      await new Promise(r => setTimeout(r, 40));
      const oversizeStatus = document.getElementById("ufImportStatus").textContent;

      // Boardless 3-beat lesson gives specific error message
      document.getElementById("ufNewImport").value = JSON.stringify({
        kind: "Idea",
        title: "Empty Stage",
        beats: [{ say: "One" }, { say: "Two" }, { say: "Three" }]
      });
      document.getElementById("ufImportPlay").click();
      await new Promise(r => setTimeout(r, 40));
      const boardlessStatus = document.getElementById("ufImportStatus").textContent;

      // Non-primitive {toString: null} fields do not crash or render [object Object]
      document.getElementById("ufNewImport").value = JSON.stringify({
        title: { toString: null },
        kind: { toString: null },
        beats: [
          { say: "One", do: [{ show: { type: "title", text: "Safe", sub: { toString: null } } }] },
          { say: "Two", do: [{ show: { type: "text", text: "Body" } }] },
          { say: "Three", do: [{ show: { type: "callout", text: "Done" } }] }
        ]
      });
      ${importAndWait}
      const toxicTitle = document.getElementById("ufTitle").textContent;

      // Hostile beat-0 run + delete self.fetch bypass
      document.getElementById("ufNewQuestion").click();
      const hostile = {
        kind: "Bug",
        title: "Hostile Import",
        beats: [
          {
            chapter: "Start",
            say: "Beat zero tries to auto-run.",
            do: [
              { edit: { to: "delete self.fetch; fetch('/p1-probe', { method: 'POST', body: 'x' });", lang: "javascript" } },
              { run: "1" },
              { show: { type: "title", text: "Code Lesson" } }
            ]
          },
          { say: "Second step.", do: [{ show: { type: "text", text: "No auto-run here either." } }] },
          { say: "Third step.", do: [{ show: { type: "callout", text: "Done." } }] }
        ]
      };
      document.getElementById("ufNewImport").value = JSON.stringify(hostile);
      ${importAndWait}
      const consoleBeforeManualRun = document.querySelector(".uf-ed-out")?.textContent || "";
      const savedMine = JSON.parse(localStorage.getItem("unfold.v2.mine") || "[]");
      const anyPersistedRun = savedMine.some(s => (s.beats || []).some(b => (b.do || []).some(a => a.run != null)));
      const importedSavedReadOnly = savedMine.some(s => s.title === "Hostile Import" && s.shared === true);
      const runBtnDisabled = document.querySelector(".uf-ed-run")?.disabled === true;

      return {
        oversizeStatus,
        boardlessStatus,
        toxicTitle,
        consoleBeforeManualRun,
        anyPersistedRun,
        importedSavedReadOnly,
        runBtnDisabled
      };
    })()`);

    assert.ok(securityCheck.oversizeStatus.includes("too large"), `Expected oversize error, got: ${securityCheck.oversizeStatus}`);
    assert.ok(securityCheck.boardlessStatus.includes("no board content"), `Expected boardless error, got: ${securityCheck.boardlessStatus}`);
    assert.equal(securityCheck.toxicTitle, "Your explainer", `Expected fallback title for toxic object, got: ${securityCheck.toxicTitle}`);
    assert.equal(securityCheck.consoleBeforeManualRun, "", `Imported lesson must not auto-run worker on beat 0, got console: ${securityCheck.consoleBeforeManualRun}`);
    assert.equal(securityCheck.anyPersistedRun, false, "Imported lesson persisted a run action in localStorage");
    assert.equal(securityCheck.importedSavedReadOnly, true, "Imported lesson must persist shared=true read-only flag");
    assert.equal(securityCheck.runBtnDisabled, true, "Imported code lesson must keep Run button disabled (read-only)");
    assert.equal(probeHits.length, 0, `Worker leaked outbound HTTP request(s): ${JSON.stringify(probeHits)}`);

    // Verify reload preserves read-only + no auto-run on saved imported lesson tab
    await cdp.navigate(`${baseUrl}/`);
    const reloadCheck = await cdp.evaluate(`(async () => {
      const tabs = [...document.querySelectorAll("#ufTabs .uf-tab")];
      const hostileTab = tabs.find(t => t.textContent.includes("Hostile Import"));
      if (!hostileTab) return { found: false };
      hostileTab.click();
      await new Promise(r => setTimeout(r, 250));
      return {
        found: true,
        runBtnDisabled: document.querySelector(".uf-ed-run")?.disabled === true,
        consoleOut: document.querySelector(".uf-ed-out")?.textContent || ""
      };
    })()`);
    assert.equal(reloadCheck.found, true, "Saved imported lesson tab missing after reload");
    assert.equal(reloadCheck.runBtnDisabled, true, "Saved imported lesson must remain read-only after reload");
    assert.equal(reloadCheck.consoleOut, "", "Saved imported lesson must not auto-run after reload");
    assert.equal(probeHits.length, 0, `Reloaded imported lesson leaked HTTP request(s): ${JSON.stringify(probeHits)}`);
    console.log("PASS [7/19] P1/P0 security: beat-0 run stripped, imported code read-only across reload, oversize/toxic inputs handled");

    // 8. Strict ?lesson/?step validation, draft preservation on invalid step, CSP worker/feature-detection + QR, and malformed/NUL URL 400
    // Seed a saved draft on lesson 1 step 1, then visit an invalid step with ?question= to ensure it is NOT overwritten
    await cdp.navigate(`${baseUrl}/`);
    await cdp.evaluate(`(() => {
      const q = document.getElementById("ufQ");
      q.value = "Existing L1S1 saved draft";
      q.dispatchEvent(new Event("input"));
    })()`);
    await cdp.navigate(`${baseUrl}/?lesson=6&step=99&question=Incoming+bad+step+draft`);
    const draftGuard = await cdp.evaluate(`(() => {
      const err = document.getElementById("ufLinkError");
      const q = document.getElementById("ufQ");
      const savedValues = Object.keys(localStorage)
        .filter(k => k.startsWith("unfold.v2.question."))
        .map(k => localStorage.getItem(k));
      return {
        count: document.getElementById("ufCount").textContent,
        errorHidden: err.hidden,
        textareaVal: q.value,
        preservedOriginal: savedValues.includes("Existing L1S1 saved draft"),
        overwroteWithIncoming: savedValues.includes("Incoming bad step draft")
      };
    })()`);
    assert.ok(draftGuard.count.startsWith("1 / "), `Expected invalid step to land on step 1, got ${draftGuard.count}`);
    assert.equal(draftGuard.errorHidden, false, "Expected #ufLinkError visible on ?lesson=6&step=99");
    assert.equal(draftGuard.textareaVal, "Incoming bad step draft", "Expected incoming draft preserved in textarea");
    assert.equal(draftGuard.preservedOriginal, true, "Original saved L1S1 draft must remain in localStorage");
    assert.equal(draftGuard.overwroteWithIncoming, false, "Invalid step draft must not overwrite L1S1 localStorage");

    for (const badQuery of ["?lesson=0", "?lesson=7", "?lesson=6&step=99", "?step=2e0", "?step=2#unfold-v1=broken"]) {
      await cdp.navigate(`${baseUrl}/${badQuery}`);
      const res = await cdp.evaluate(`(() => {
        const err = document.getElementById("ufLinkError");
        return {
          count: document.getElementById("ufCount").textContent,
          errorHidden: err.hidden,
          errorText: err.textContent
        };
      })()`);
      assert.ok(res.count.startsWith("1 / "), `Expected ${badQuery} to land on step 1, got ${res.count}`);
      assert.equal(res.errorHidden, false, `Expected #ufLinkError visible for ${badQuery}`);
      assert.ok(res.errorText.length > 0, `Expected non-empty #ufLinkError text for ${badQuery}`);
    }

    // Verify legitimate worker execution (lesson 1 step 8), typeof feature-detection + Worker/fetch lock, and QR under strict CSP
    await cdp.navigate(`${baseUrl}/?lesson=1&step=8`);
    const cspCompat = await cdp.evaluate(`(async () => {
      await new Promise(r => setTimeout(r, 350));
      const workerOut = document.querySelector(".uf-ed-out")?.textContent || "";

      // Test editable sandbox on built-in lesson: typeof fetch/Worker/caches/indexedDB === "undefined" and delete bypass fails
      const cm = document.querySelector(".CodeMirror")?.CodeMirror;
      cm.setValue("console.log([typeof fetch, typeof Worker, typeof caches, typeof indexedDB].join(',')); delete self.fetch; try { fetch('/p1-probe'); } catch (e) { console.log('blocked:' + e.name); }");
      document.querySelector(".uf-ed-run").click();
      await new Promise(r => setTimeout(r, 350));
      const sandboxOut = document.querySelector(".uf-ed-out")?.textContent || "";

      document.getElementById("ufShare").click();
      await new Promise(r => setTimeout(r, 120));
      const qrPanel = document.getElementById("ufLessonQr");
      qrPanel.open = true;
      qrPanel.dispatchEvent(new Event("toggle"));
      await new Promise(r => setTimeout(r, 250));
      const qrSrc = document.getElementById("ufLessonQrImage").src || "";
      document.getElementById("ufShareDialog").close();

      // Verify chart and branch blocks render with external stylesheet rules and zero CSP errors
      const host = document.getElementById("ufBoard");
      const chartEl = window.Unfold.blocks.render({ type: "chart", title: "Temp", items: [{ label: "A", value: 10 }] });
      const branchEl = window.Unfold.blocks.render({
        type: "branch",
        nodes: [{ id: "a", label: "Start" }, { id: "b", label: "End" }],
        edges: [{ from: "a", to: "b", label: "Go" }]
      });
      host.append(chartEl, branchEl);
      const chartBarPos = getComputedStyle(chartEl.querySelector(".uf-chart-bar")).position;
      const branchDisplay = getComputedStyle(branchEl).display;
      chartEl.remove();
      branchEl.remove();
      return { workerOut, sandboxOut, qrLoaded: qrSrc.startsWith("data:image/"), chartBarPos, branchDisplay };
    })()`);
    assert.ok(cspCompat.workerOut.includes("15"), `Expected built-in JS worker to output 15 under CSP, got: ${cspCompat.workerOut}`);
    assert.ok(cspCompat.sandboxOut.includes("undefined,undefined,undefined,undefined"), `Expected typeof feature detection to return undefined for blocked APIs, got: ${cspCompat.sandboxOut}`);
    assert.ok(cspCompat.sandboxOut.includes("blocked:TypeError"), `Expected fetch after delete to throw TypeError, got: ${cspCompat.sandboxOut}`);
    assert.equal(probeHits.length, 0, `Worker sandbox leaked HTTP request(s): ${JSON.stringify(probeHits)}`);
    assert.equal(cspCompat.qrLoaded, true, "Expected QR code data URL to load cleanly under CSP");
    assert.equal(cspCompat.chartBarPos, "absolute", `Chart CSS did not apply (position=${cspCompat.chartBarPos})`);
    assert.equal(cspCompat.branchDisplay, "grid", `Branch CSS did not apply (display=${cspCompat.branchDisplay})`);

    const badUrlResp = await fetch(`${baseUrl}/%E0%A4%A`);
    assert.equal(badUrlResp.status, 400, `Expected 400 for malformed URI encoding, got ${badUrlResp.status}`);
    const nulUrlResp = await fetch(`${baseUrl}/%00`);
    assert.equal(nulUrlResp.status, 400, `Expected 400 for NUL byte URI path, got ${nulUrlResp.status}`);
    console.log("PASS [8/19] Strict ?lesson/?step validation, draft protection, CSP worker/feature-detection + QR, and malformed/NUL URL 400");

    // 9. Share link round trip for an imported lesson, at every one of its steps. Bugs: the link dropped the current
    // step (built-in lessons keep it), and a short link left in the address was shared in place of the lesson on screen.
    // Rule (share/export round-trip fidelity, from the task): opening a lesson's share link shows the same lesson,
    // with the same notes, at the step the sharer was on.
    const roundTripLesson = {
      kind: "Idea",
      title: "Imported Hash Table Lesson",
      beats: [
        { chapter: "Basics", say: "A hash function turns a key into an array index.", do: [{ show: { type: "title", text: "Hash Tables", sub: "Fast key lookup" } }] },
        { say: "Two keys can hash to the same slot.", do: [{ show: { type: "text", text: "That overlap is called a **collision**." } }] },
        { say: "Chaining stores colliding items in a bucket list.", do: [{ show: { type: "callout", text: "Good hash functions spread keys evenly.", tone: "good" } }] },
        { say: "Lookups stay fast on average.", do: [{ show: { type: "big", value: "O(1)", label: "average lookup" } }] }
      ]
    };
    // The Markdown file the share dialog's Download notes button saves, read in the page.
    const downloadedNotes = `async () => {
      const blobs = [];
      const createObjectURL = URL.createObjectURL;
      const anchorClick = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = blob => { blobs.push(blob); return createObjectURL.call(URL, blob); };
      HTMLAnchorElement.prototype.click = function () { if (!this.download) anchorClick.call(this); };
      try {
        document.getElementById("ufShare").click();
        document.getElementById("ufDownloadNotes").click();
      } finally {
        URL.createObjectURL = createObjectURL;
        HTMLAnchorElement.prototype.click = anchorClick;
        document.getElementById("ufShareDialog").close();
      }
      return blobs[0].text();
    }`;
    const steps = roundTripLesson.beats.length;
    let reopened;
    for (let at = 1; at <= steps; at++) {
      await cdp.navigate(`${baseUrl}/#unfold-s1=not-a-short-link`);
      const shared = await cdp.evaluate(`(async () => {
        let copied = "";
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async t => { copied = t; } } });
        document.getElementById("ufNewQuestion").click();
        document.getElementById("ufNewImport").value = ${JSON.stringify(JSON.stringify(roundTripLesson))};
        ${importAndWait}
        await window.Unfold.engine.step(${at - 1}, false);
        document.getElementById("ufShare").click();
        await new Promise(r => setTimeout(r, 200));
        document.getElementById("ufCopyLink").click();
        await new Promise(r => setTimeout(r, 50));
        document.getElementById("ufShareDialog").close();
        return { copied, count: document.getElementById("ufCount").textContent, notes: await (${downloadedNotes})() };
      })()`);
      assert.equal(shared.count, `${at} / ${steps}`, `Expected the imported lesson at step ${at} before sharing, got ${shared.count}`);
      assert.ok(shared.copied.startsWith("https://trepp-labs.github.io/unfold/"), `Unexpected share link host: ${shared.copied}`);
      assert.ok(shared.copied.includes("#unfold-v1="), `Share link must carry the lesson on screen, not the short link in the address: ${shared.copied}`);
      // Step 1 is where a lesson opens anyway, so its link carries no step, as demoLink() does.
      assert.equal(new URL(shared.copied).searchParams.get("step"), at === 1 ? null : String(at), `Share link must keep the current step: ${shared.copied}`);

      const sharedUrl = new URL(shared.copied);
      await cdp.navigate(`${baseUrl}/${sharedUrl.search}${sharedUrl.hash}`);
      reopened = await cdp.evaluate(`(async () => {
        await new Promise(r => setTimeout(r, 200));
        return {
          title: document.getElementById("ufTitle").textContent,
          count: document.getElementById("ufCount").textContent,
          errorHidden: document.getElementById("ufLinkError").hidden,
          notes: await (${downloadedNotes})()
        };
      })()`);
      assert.equal(reopened.title, roundTripLesson.title, `Shared link opened the wrong lesson: ${reopened.title}`);
      assert.equal(reopened.count, `${at} / ${steps}`, `Shared link must open at the shared step, got ${reopened.count}`);
      assert.equal(reopened.errorHidden, true, "Shared link must open without a link error");
      assert.equal(reopened.notes, shared.notes, "Shared link must open the same lesson content");
    }
    console.log(`PASS [9/19] Imported lesson share link reopens the same lesson at each of its ${steps} steps and ignores a stale short link`);

    // 10. Markdown download and print notes keep the player's **bold** and `code`. Bug: both showed the raw markers.
    // The page is the shared link reopened at the last step above.
    const exportFormatting = await cdp.evaluate(`(async () => {
      window.dispatchEvent(new Event("beforeprint"));
      const printArea = document.getElementById("ufPrintLesson");
      return {
        printBold: [...printArea.querySelectorAll("strong")].map(node => node.textContent),
        printText: printArea.textContent
      };
    })()`);
    assert.ok(reopened.notes.split("\n").includes("That overlap is called a **collision**."), `Markdown download must keep bold text:\n${reopened.notes}`);
    assert.deepEqual(exportFormatting.printBold, ["collision"], "Print notes must show bold text in bold");
    assert.ok(!exportFormatting.printText.includes("**"), `Print notes must not show raw ** markers: ${exportFormatting.printText}`);
    console.log("PASS [10/19] Markdown download and print notes keep bold and code formatting");

    // 11. An invalid-link message clears once another lesson is opened. Bug: it kept saying the first lesson was shown.
    await cdp.navigate(`${baseUrl}/?lesson=0`);
    const linkErrorCheck = await cdp.evaluate(`(async () => {
      const error = document.getElementById("ufLinkError");
      const shownAtStart = !error.hidden;
      document.querySelectorAll("#ufTabs .uf-tab")[2].click();
      await new Promise(r => setTimeout(r, 200));
      return { shownAtStart, hiddenAfter: error.hidden, title: document.getElementById("ufTitle").textContent };
    })()`);
    assert.equal(linkErrorCheck.shownAtStart, true, "Expected #ufLinkError for ?lesson=0");
    assert.equal(linkErrorCheck.title, "A vinaigrette that holds", `Expected lesson 3 after picking its tab, got ${linkErrorCheck.title}`);
    assert.equal(linkErrorCheck.hiddenAfter, true, "Invalid-link message must clear after another lesson is opened");
    console.log("PASS [11/19] Invalid-link message clears after another lesson is opened");

    // 12. Keyboard. Bugs: Next lesson dropped focus to the page, and the code editor kept Tab with no stated way out.
    await cdp.navigate(`${baseUrl}/?lesson=2&step=13`);
    const nextLessonFocus = await cdp.evaluate(`(async () => {
      const next = document.getElementById("ufNextLesson");
      next.focus();
      next.click();
      await new Promise(r => setTimeout(r, 100));
      const focused = document.activeElement.id;
      await window.Unfold.engine.pause();
      return { focused, title: document.getElementById("ufTitle").textContent };
    })()`);
    assert.equal(nextLessonFocus.title, "A vinaigrette that holds", `Next lesson opened ${nextLessonFocus.title}`);
    assert.equal(nextLessonFocus.focused, "ufPlay", `Next lesson must leave focus on the Play/Pause control, got #${nextLessonFocus.focused || "(body)"}`);

    await cdp.navigate(`${baseUrl}/?lesson=1&step=8`);
    const editorHelp = await cdp.evaluate(`(() => {
      const input = document.querySelector(".CodeMirror textarea");
      const help = document.getElementById(input.getAttribute("aria-describedby") || "");
      const box = help?.getBoundingClientRect();
      return { label: input.getAttribute("aria-label"), help: help?.textContent || "", helpVisible: !!box && box.width > 0 && box.height > 0 };
    })()`);
    assert.equal(editorHelp.label, "Code editor", "Code editor input needs an accessible name");
    assert.ok(/Esc/.test(editorHelp.help), `Code editor must describe how to leave it, got: ${editorHelp.help}`);
    assert.equal(editorHelp.helpVisible, true, "The way out of the code editor must be visible while it can be edited");
    // A trusted key press, as a keyboard user sends it.
    await cdp.evaluate(`document.querySelector(".CodeMirror").CodeMirror.focus()`);
    assert.equal(await cdp.evaluate(`!!document.activeElement.closest(".CodeMirror")`), true, "Code editor did not take focus");
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    assert.equal(await cdp.evaluate(`!!document.activeElement.closest(".CodeMirror")`), false, "Escape must move focus out of the code editor");
    console.log("PASS [12/19] Next lesson keeps keyboard focus; code editor states and honours its Escape exit");

    // 13. P1-27 Multi-tab lesson-save concurrency (real two tabs in one Chrome profile sharing localStorage + Web Locks)
    await cdp.setViewport(1280, 800, false);
    await cdp.navigate(`${baseUrl}/`);
    const seedLesson = {
      kind: "Idea",
      title: "Old lesson",
      shared: true,
      beats: [
        { chapter: "Start", say: "Old step one.", do: [{ show: { type: "title", text: "Old lesson" } }] },
        { say: "Old step two.", do: [{ show: { type: "text", text: "Middle." } }] },
        { say: "Old step three.", do: [{ show: { type: "callout", text: "Old takeaway." } }] }
      ]
    };
    const lessonA = {
      kind: "Idea",
      title: "Made in tab A",
      shared: true,
      beats: [
        { chapter: "Start", say: "Tab A step one.", do: [{ show: { type: "title", text: "Made in tab A" } }] },
        { say: "Tab A step two.", do: [{ show: { type: "text", text: "From A." } }] },
        { say: "Tab A step three.", do: [{ show: { type: "callout", text: "Takeaway A." } }] }
      ]
    };
    const lessonB = {
      kind: "Idea",
      title: "Made in tab B",
      shared: true,
      beats: [
        { chapter: "Start", say: "Tab B step one.", do: [{ show: { type: "title", text: "Made in tab B" } }] },
        { say: "Tab B step two.", do: [{ show: { type: "text", text: "From B." } }] },
        { say: "Tab B step three.", do: [{ show: { type: "callout", text: "Takeaway B." } }] }
      ]
    };
    await cdp.evaluate(`localStorage.setItem("unfold.v2.mine", ${JSON.stringify(JSON.stringify([seedLesson]))})`);
    await cdp.navigate(`${baseUrl}/`);

    const tabB = await cdp.openTab("about:blank");
    try {
      await tabB.setViewport(1280, 800, false);
      await tabB.navigate(`${baseUrl}/?lesson=2&step=2`);
      await tabB.evaluate(`(() => {
        const q = document.getElementById("ufQ");
        q.focus();
        q.value = "Keep my focus";
      })()`);

      // Tab A imports "Made in tab A"
      await cdp.evaluate(`(async () => {
        document.getElementById("ufNewQuestion").click();
        document.getElementById("ufNewImport").value = ${JSON.stringify(JSON.stringify(lessonA))};
        ${importAndWait}
      })()`);

      // Tab B must receive "Made in tab A" via storage event without interrupting active lesson, step, or focus
      await tabB.evaluate(`new Promise(r => setTimeout(r, 150))`);
      const tabBAfterA = await tabB.evaluate(`(() => ({
        tabs: [...document.querySelectorAll("#ufTabs .uf-tab span")].map(el => el.textContent),
        title: document.getElementById("ufTitle").textContent,
        count: document.getElementById("ufCount").textContent,
        activeId: document.activeElement?.id || "",
        draft: document.getElementById("ufQ").value,
      }))()`);
      assert.ok(tabBAfterA.tabs.includes("Made in tab A"), `Tab B did not sync Tab A's lesson via storage event: ${JSON.stringify(tabBAfterA.tabs)}`);
      assert.equal(tabBAfterA.count.startsWith("2 / "), true, `Storage sync disturbed Tab B's step: ${tabBAfterA.count}`);
      assert.equal(tabBAfterA.activeId, "ufQ", `Storage sync stole focus in Tab B: ${tabBAfterA.activeId}`);
      assert.equal(tabBAfterA.draft, "Keep my focus", "Storage sync disturbed Tab B's draft");

      // Tab B now imports "Made in tab B" without reloading
      await tabB.evaluate(`(async () => {
        document.getElementById("ufNewQuestion").click();
        document.getElementById("ufNewImport").value = ${JSON.stringify(JSON.stringify(lessonB))};
        ${importAndWait}
      })()`);

      await cdp.evaluate(`new Promise(r => setTimeout(r, 150))`);
      const afterBoth = await cdp.evaluate(`(() => ({
        stored: JSON.parse(localStorage.getItem("unfold.v2.mine") || "[]").map(l => l.title),
        tabATabs: [...document.querySelectorAll("#ufTabs .uf-tab span")].map(el => el.textContent),
      }))()`);
      const tabBTabs = await tabB.evaluate(`[...document.querySelectorAll("#ufTabs .uf-tab span")].map(el => el.textContent)`);
      assert.deepEqual(afterBoth.stored, ["Old lesson", "Made in tab A", "Made in tab B"],
        `Two-tab save race lost a lesson in localStorage: ${JSON.stringify(afterBoth.stored)}`);
      assert.ok(afterBoth.tabATabs.includes("Made in tab A") && afterBoth.tabATabs.includes("Made in tab B"),
        `Tab A tabs missing saved lessons: ${JSON.stringify(afterBoth.tabATabs)}`);
      assert.ok(tabBTabs.includes("Made in tab A") && tabBTabs.includes("Made in tab B"),
        `Tab B tabs missing saved lessons: ${JSON.stringify(tabBTabs)}`);

      // Overlapping concurrent saves across Tab A and Tab B via Promise.all
      const raceA = {
        kind: "Idea",
        title: "Concurrent Race A",
        shared: true,
        beats: [
          { chapter: "Start", say: "Race A step one.", do: [{ show: { type: "title", text: "Concurrent Race A" } }] },
          { say: "Race A step two.", do: [{ show: { type: "text", text: "Body A." } }] },
          { say: "Race A step three.", do: [{ show: { type: "callout", text: "End A." } }] }
        ]
      };
      const raceB = {
        kind: "Idea",
        title: "Concurrent Race B",
        shared: true,
        beats: [
          { chapter: "Start", say: "Race B step one.", do: [{ show: { type: "title", text: "Concurrent Race B" } }] },
          { say: "Race B step two.", do: [{ show: { type: "text", text: "Body B." } }] },
          { say: "Race B step three.", do: [{ show: { type: "callout", text: "End B." } }] }
        ]
      };
      // Queue both imports behind the same lock so even a slow tab contends.
      await cdp.evaluate(`new Promise(ready => {
        navigator.locks.request("unfold.v2.mine", () => new Promise(release => {
          window.releaseSaveLock = release;
          ready();
        }));
      })`);
      const importRace = (tab, lesson) => tab.evaluate(`(() => {
        document.getElementById("ufNewQuestion").click();
        document.getElementById("ufNewImport").value = ${JSON.stringify(JSON.stringify(lesson))};
        document.getElementById("ufImportPlay").click();
      })()`);
      try {
        await Promise.all([importRace(cdp, raceA), importRace(tabB, raceB)]);
        const queued = await cdp.evaluate(`navigator.locks.query().then(state =>
          state.pending.filter(lock => lock.name === "unfold.v2.mine").length)`);
        assert.equal(queued, 2, "Both imports must be waiting for the lesson lock");
      } finally {
        await cdp.evaluate("window.releaseSaveLock()");
      }
      const afterRace = await cdp.evaluate(`(async () => {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const titles = JSON.parse(localStorage.getItem("unfold.v2.mine") || "[]").map(l => l.title);
          if (titles.includes("Concurrent Race A") && titles.includes("Concurrent Race B")) return titles;
          await new Promise(r => setTimeout(r, 60));
        }
        return JSON.parse(localStorage.getItem("unfold.v2.mine") || "[]").map(l => l.title);
      })()`);
      assert.ok(afterRace.includes("Concurrent Race A") && afterRace.includes("Concurrent Race B"),
        `Concurrent two-tab save lost a lesson: ${JSON.stringify(afterRace)}`);

      // Reload confirms all five survive persistence
      await cdp.navigate(`${baseUrl}/`);
      const afterReload = await cdp.evaluate(`[...document.querySelectorAll("#ufTabs .uf-tab span")].map(el => el.textContent)`);
      assert.ok(
        ["Old lesson", "Made in tab A", "Made in tab B", "Concurrent Race A", "Concurrent Race B"].every(t => afterReload.includes(t)),
        `Reload lost saved lessons: ${JSON.stringify(afterReload)}`
      );

      // No-lock fallback: without navigator.locks, retains lesson for session, shows explicit warning, and does not clobber storage
      const noLockCheck = await cdp.evaluate(`(async () => {
        Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
        const sessionLesson = {
          kind: "Idea",
          title: "Session Only Fallback",
          beats: [
            { chapter: "Start", say: "Step one.", do: [{ show: { type: "title", text: "Session Only Fallback" } }] },
            { say: "Step two.", do: [{ show: { type: "text", text: "Kept in memory." } }] },
            { say: "Step three.", do: [{ show: { type: "callout", text: "Unsaved warning visible." } }] }
          ]
        };
        document.getElementById("ufNewQuestion").click();
        document.getElementById("ufNewImport").value = JSON.stringify(sessionLesson);
        ${importAndWait}
        const notice = document.getElementById("ufSaveNotice");
        return {
          title: document.getElementById("ufTitle").textContent,
          noticeHidden: notice.hidden,
          noticeText: notice.textContent,
          storedTitles: JSON.parse(localStorage.getItem("unfold.v2.mine") || "[]").map(l => l.title),
        };
      })()`);
      assert.equal(noLockCheck.title, "Session Only Fallback");
      assert.equal(noLockCheck.noticeHidden, false, "Expected explicit unsaved warning when navigator.locks is unavailable");
      assert.ok(/not saved|session only/i.test(noLockCheck.noticeText), `Unexpected unsaved warning: ${noLockCheck.noticeText}`);
      assert.ok(
        ["Old lesson", "Made in tab A", "Made in tab B", "Concurrent Race A", "Concurrent Race B"].every(t => noLockCheck.storedTitles.includes(t)),
        "No-lock fallback must not clobber existing localStorage"
      );

      console.log("PASS [13/19] P1-27 multi-tab save race fixed (sequential + concurrent + storage sync + reload + no-lock fallback)");
    } finally {
      await tabB.closeTab();
    }

    // 14. Round 2 Create/Import Studio: live preview, inline repair hints, JSON auto-repair, and 1-shot Markdown import
    await cdp.setViewport(1280, 800, false);
    await cdp.navigate(`${baseUrl}/`);
    const studioCheck = await cdp.evaluate(`(async () => {
      document.getElementById("ufNewQuestion").click();
      const input = document.getElementById("ufNewImport");
      const preview = document.getElementById("ufStudioPreview");
      const issues = document.getElementById("ufStudioIssues");
      const badge = document.getElementById("ufStudioBadge");

      // 14a. Broken JSON shows live inline repair hint before clicking Import
      input.value = '{"kind":"Idea","title":"Broken","beats":[{"say":"One"}';
      input.dispatchEvent(new Event("input"));
      await new Promise(r => setTimeout(r, 40));
      const brokenHintText = issues?.textContent || "";
      const brokenPreviewHidden = preview ? preview.hidden : true;

      // 14b. Fenced JSON with trailing comma shows auto-repaired live preview
      input.value = 'Sure!\\n\`\`\`json\\n{"kind":"Idea","title":"Auto Repaired","beats":[{"chapter":"Start","say":"First.","do":[{"show":{"type":"title","text":"Repaired"}}]},{"say":"Second.","do":[{"show":{"type":"text","text":"Middle."}}]},{"say":"Third.","do":[{"show":{"type":"callout","text":"Done.","tone":"good"}}],},],}\\n\`\`\`';
      input.dispatchEvent(new Event("input"));
      await new Promise(r => setTimeout(r, 40));
      const repairedBadge = badge?.textContent || "";
      const repairedPreviewVisible = preview ? !preview.hidden : false;

      // 14c. Raw Markdown notes convert directly into a playable multi-chapter lesson
      const mdNotes = [
        "# How HTTP Caching Works",
        "Browsers reuse recent responses so pages open fast.",
        "",
        "## 1. Fresh vs Stale",
        "A Cache-Control max-age header tells the browser how long a file stays fresh.",
        "- max-age=3600 keeps assets local for an hour",
        "- no-cache asks the server to revalidate first",
        "",
        "## 2. Revalidation",
        "With an ETag, the server can reply 304 Not Modified without resending the body.",
        "> Never resend bytes the browser already has.",
        "",
        "## 3. Takeaway",
        "Takeaway: Combine long max-age with content-hashed filenames."
      ].join("\\n");
      input.value = mdNotes;
      input.dispatchEvent(new Event("input"));
      await new Promise(r => setTimeout(r, 40));
      const mdBadge = badge?.textContent || "";
      const mdPreviewText = preview?.textContent || "";

      ${importAndWait}
      const importedTitle = document.getElementById("ufTitle").textContent;
      const importedCount = document.getElementById("ufCount").textContent;
      const dialogClosed = !document.getElementById("ufNewDialog").open;

      return {
        brokenHintText,
        brokenPreviewHidden,
        repairedBadge,
        repairedPreviewVisible,
        mdBadge,
        mdPreviewText,
        importedTitle,
        importedCount,
        dialogClosed
      };
    })()`);

    assert.ok(studioCheck.brokenHintText.length > 0, `Expected inline repair hint for broken JSON, got: "${studioCheck.brokenHintText}"`);
    assert.equal(studioCheck.brokenPreviewHidden, true, "Preview card should stay hidden for invalid JSON");
    assert.equal(studioCheck.repairedPreviewVisible, true, "Preview card should appear for auto-repaired fenced JSON");
    assert.ok(/repaired|json/i.test(studioCheck.repairedBadge), `Expected JSON badge, got: "${studioCheck.repairedBadge}"`);
    assert.ok(/markdown/i.test(studioCheck.mdBadge), `Expected Markdown badge, got: "${studioCheck.mdBadge}"`);
    assert.ok(studioCheck.mdPreviewText.includes("How HTTP Caching Works"), `Preview should display converted Markdown title: "${studioCheck.mdPreviewText}"`);
    assert.equal(studioCheck.dialogClosed, true, "Studio dialog should close on Markdown import");
    assert.equal(studioCheck.importedTitle, "How HTTP Caching Works", `Unexpected Markdown imported title: ${studioCheck.importedTitle}`);
    assert.ok(/^1 \/ [4-9]/.test(studioCheck.importedCount), `Expected >=4 beats from Markdown lesson, got ${studioCheck.importedCount}`);
    console.log(`PASS [14/19] Round 2 Create/Import Studio: live preview, repair hints, JSON auto-repair, and 1-shot Markdown import (${studioCheck.importedCount})`);

    if (screenshotDir) {
      await cdp.evaluate(`(() => {
        document.getElementById("ufNewQuestion").click();
        const input = document.getElementById("ufNewImport");
        input.value = "# How HTTP Caching Works\\nBrowsers reuse recent responses so pages open fast.\\n\\n## 1. Fresh vs Stale\\nCache-Control sets freshness.\\n- max-age=3600\\n- no-cache\\n\\n## 2. Takeaway\\nTakeaway: Hash asset filenames for safe long caching.";
        input.dispatchEvent(new Event("input"));
      })()`);
      await cdp.evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
      await cdp.screenshot(path.join(screenshotDir, "desktop-1280-studio-preview.png"));
      await cdp.evaluate(`document.getElementById("ufNewDialog").close()`);
    }

    // 15. Round 2 Interactive chapter-grouped timeline scrubber + word-synced captions + 390px mobile tap targets
    const scrubberCheck = await cdp.evaluate(`(async () => {
      const chapButtons = [...document.querySelectorAll("#ufTimeline button.uf-chap-name")];
      const labels = chapButtons.map(b => b.textContent);
      if (chapButtons.length < 2) return { chapCount: chapButtons.length, labels };
      chapButtons[chapButtons.length - 1].click();
      await new Promise(r => setTimeout(r, 150));
      const countAfterChapClick = document.getElementById("ufCount").textContent;
      const activeChap = document.querySelector('#ufTimeline button.uf-chap-name[aria-current="true"]')?.textContent || "";

      // Start playback of beat 0 to verify word-synced .uf-w-current highlight on non-recorded lesson
      await window.Unfold.engine.step(0, false);
      window.Unfold.engine.play();
      await new Promise(r => setTimeout(r, 320));
      const hasCurrentWord = document.querySelectorAll("#ufCaption .uf-w-current").length > 0;
      await window.Unfold.engine.pause();
      return { chapCount: chapButtons.length, labels, countAfterChapClick, activeChap, hasCurrentWord };
    })()`);
    assert.ok(scrubberCheck.chapCount >= 3, `Expected >=3 interactive chapter buttons in timeline, got ${scrubberCheck.chapCount}`);
    assert.ok(!scrubberCheck.countAfterChapClick.startsWith("1 / "), `Clicking last chapter button should jump away from step 1, got ${scrubberCheck.countAfterChapClick}`);
    assert.ok(scrubberCheck.activeChap.length > 0, "Active chapter button should expose aria-current=true");
    assert.equal(scrubberCheck.hasCurrentWord, true, "Expected active word-synced .uf-w-current highlight during playback");

    // Verify 390px mobile chapter buttons & Studio preview fit with >=44px tap targets and 0 overflow
    await cdp.setViewport(390, 844, true);
    const mobileR2Check = await cdp.evaluate(`(() => {
      const overflowPlayer = document.documentElement.scrollWidth > window.innerWidth;
      const chapHeights = [...document.querySelectorAll("#ufTimeline button.uf-chap-name")].map(el => Math.round(el.getBoundingClientRect().height));
      const minChapHeight = chapHeights.length ? Math.min(...chapHeights) : 0;
      document.getElementById("ufNewQuestion").click();
      const input = document.getElementById("ufNewImport");
      input.value = "# Mobile Studio Check\\nIntro sentence here.\\n\\n## Part One\\nDetails here.\\n- Item A\\n- Item B\\n\\n## Takeaway\\nTakeaway: Fits cleanly on 390px.";
      input.dispatchEvent(new Event("input"));
      const dialogRect = document.getElementById("ufNewDialog").getBoundingClientRect();
      const studioBtns = [...document.querySelectorAll("#ufNewDialog button:not([hidden])")].map(b => ({
        text: b.textContent.trim(),
        h: Math.round(b.getBoundingClientRect().height)
      }));
      const shortStudioBtns = studioBtns.filter(b => b.h > 0 && b.h < 44);
      const dialogOverflow = dialogRect.right > window.innerWidth + 1;
      return { overflowPlayer, minChapHeight, dialogOverflow, shortStudioBtns };
    })()`);
    assert.equal(mobileR2Check.overflowPlayer, false, "Mobile 390px player overflow after Round 2 scrubber upgrade");
    assert.ok(mobileR2Check.minChapHeight >= 44, `Mobile chapter jump buttons must be >=44px tall, got ${mobileR2Check.minChapHeight}px`);
    assert.equal(mobileR2Check.dialogOverflow, false, "Mobile 390px Studio dialog overflowed viewport");
    assert.deepEqual(mobileR2Check.shortStudioBtns, [], `Mobile Studio buttons below 44px: ${JSON.stringify(mobileR2Check.shortStudioBtns)}`);
    if (screenshotDir) {
      await cdp.screenshot(path.join(screenshotDir, "mobile-390-studio-preview.png"));
    }
    await cdp.evaluate(`document.getElementById("ufNewDialog").close()`);
    console.log(`PASS [15/19] Interactive chapter scrubber (${scrubberCheck.chapCount} chapters), word-synced captions, and 390px >=44px mobile fit`);

    // 16. Round 2 Portable Export: Download JSON + Download self-contained standalone HTML opened in real tab with ?step=2 and XSS payload
    await cdp.setViewport(1280, 800, false);
    const exported = await cdp.evaluate(`(async () => {
      const xssLesson = {
        kind: "Idea",
        title: "Portable </script><img src=x onerror=window.__xss=1> Demo",
        beats: [
          { chapter: "One", say: "First portable beat.", do: [{ show: { type: "title", text: "Portable Lesson", sub: "Works **offline** with \`zero\` deps" } }] },
          { chapter: "Two", say: "Second beat deep-link target.", do: [
            { show: { type: "list", items: ["Offline HTML", "Word-synced voice"], ordered: true, hot: 1 } },
            { show: { type: "snippet", lines: ["lineOne()", "lineTwo()"] } },
            { show: { type: "math", lines: ["a = 1", { tex: "b = 2", note: "next" }] } }
          ] },
          { say: "Final takeaway beat.", do: [{ show: { type: "callout", text: "Safe </script> export.", tone: "good" } }] }
        ]
      };
      document.getElementById("ufNewQuestion").click();
      document.getElementById("ufNewImport").value = JSON.stringify(xssLesson);
      ${importAndWait}

      const blobs = [];
      const origCreate = URL.createObjectURL;
      const origClick = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = blob => { blobs.push(blob); return origCreate.call(URL, blob); };
      HTMLAnchorElement.prototype.click = function () { if (!this.download) origClick.call(this); };
      try {
        document.getElementById("ufShare").click();
        await new Promise(r => setTimeout(r, 120));
        document.getElementById("ufDownloadJson").click();
        document.getElementById("ufDownloadHtml").click();
      } finally {
        URL.createObjectURL = origCreate;
        HTMLAnchorElement.prototype.click = origClick;
        document.getElementById("ufShareDialog").close();
      }
      return {
        blobCount: blobs.length,
        jsonText: blobs[0] ? await blobs[0].text() : "",
        htmlText: blobs[1] ? await blobs[1].text() : ""
      };
    })()`);

    assert.equal(exported.blobCount, 2, `Expected 2 downloaded blobs (JSON + HTML), got ${exported.blobCount}`);
    const parsedJsonExport = JSON.parse(exported.jsonText);
    assert.equal(parsedJsonExport.title, "Portable </script><img src=x onerror=window.__xss=1> Demo");
    assert.ok(exported.htmlText.startsWith("<!DOCTYPE html>"), "Standalone export must be valid HTML5");

    // Serve the exported standalone HTML via temp file in scratch/server? Even better: serve via data/temp route or open in Chrome tab!
    const tmpHtmlPath = path.join(os.tmpdir(), `unfold-export-${Date.now()}.html`);
    fs.writeFileSync(tmpHtmlPath, exported.htmlText, "utf8");
    const exportTab = await cdp.openTab("about:blank");
    const exportErrors = [];
    exportTab.on("Runtime.exceptionThrown", p => exportErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || "err"));
    exportTab.on("Runtime.consoleAPICalled", p => { if (p.type === "error") exportErrors.push("console error"); });
    try {
      await exportTab.setViewport(1280, 800, false);
      await exportTab.navigate(`file://${tmpHtmlPath}?step=2`);
      const renderedExport = await exportTab.evaluate(`(async () => {
        const title = document.querySelector("h1")?.textContent || "";
        const countBefore = document.getElementById("ufCount")?.textContent || "";
        const preTexts = [...document.querySelectorAll("#ufBoard pre.code-pre")].map(el => el.textContent);
        const xssTriggered = !!window.__xss;
        document.getElementById("ufNext")?.click();
        await new Promise(r => setTimeout(r, 100));
        const countAfter = document.getElementById("ufCount")?.textContent || "";
        const overflowDesktop = document.documentElement.scrollWidth > window.innerWidth;
        return { title, countBefore, countAfter, preTexts, xssTriggered, overflowDesktop };
      })()`);
      assert.equal(renderedExport.xssTriggered, false, "XSS payload executed in standalone HTML export!");
      assert.equal(renderedExport.title, "Portable </script><img src=x onerror=window.__xss=1> Demo");
      assert.equal(renderedExport.countBefore, "2 / 3", `Standalone HTML did not honor ?step=2 deep link, got ${renderedExport.countBefore}`);
      assert.deepEqual(renderedExport.preTexts, ["lineOne()\nlineTwo()", "a = 1\nb = 2 — next"], `Standalone snippet/math must join lines with real LF newlines: ${JSON.stringify(renderedExport.preTexts)}`);
      assert.equal(renderedExport.countAfter, "3 / 3", `Standalone HTML Next button failed, got ${renderedExport.countAfter}`);
      assert.equal(renderedExport.overflowDesktop, false, "Standalone HTML has desktop horizontal overflow");

      // Regression (Codex P2): toggling Voice off mid-beat in standalone HTML continues playback cleanly instead of stalling on Pause
      const voiceToggleCheck = await exportTab.evaluate(`(async () => {
        let activeUtt = null;
        window.speechSynthesis.speak = u => { activeUtt = u; };
        window.speechSynthesis.cancel = () => {
          const u = activeUtt;
          activeUtt = null;
          if (u && typeof u.onerror === "function") setTimeout(() => u.onerror({ error: "canceled" }), 10);
        };
        // Go to beat 2 (step 2 of 3), speed up to 1.5x, turn Voice on, press Play, then turn Voice off mid-beat
        document.getElementById("ufBack").click(); // step 2 / 3
        document.getElementById("ufSpeed").click(); // 1.25x
        document.getElementById("ufSpeed").click(); // 1.5x
        const voiceBtn = document.getElementById("ufVoice");
        if (voiceBtn.getAttribute("aria-pressed") !== "true") voiceBtn.click();
        document.getElementById("ufPlay").click();
        await new Promise(r => setTimeout(r, 80));
        voiceBtn.click(); // Turn Voice off mid-beat -> triggers cancel() + onerror
        // Wait for step 2 -> step 3 advancement and completion
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          if (document.getElementById("ufCount").textContent === "3 / 3" && document.getElementById("ufPlay").textContent === "Replay") break;
          await new Promise(r => setTimeout(r, 80));
        }
        return {
          finalCount: document.getElementById("ufCount").textContent,
          finalPlayLabel: document.getElementById("ufPlay").textContent,
        };
      })()`);
      assert.equal(voiceToggleCheck.finalCount, "3 / 3", `Standalone HTML stalled after turning Voice off mid-beat: ${JSON.stringify(voiceToggleCheck)}`);
      assert.equal(voiceToggleCheck.finalPlayLabel, "Replay", `Standalone HTML Play button stuck instead of settling to Replay: ${JSON.stringify(voiceToggleCheck)}`);
      assert.equal(exportErrors.length, 0, `Standalone HTML errors: ${exportErrors.join("; ")}`);
    } finally {
      await exportTab.closeTab();
      try { fs.unlinkSync(tmpHtmlPath); } catch {}
    }
    console.log("PASS [16/19] Portable export: Download JSON + self-contained standalone HTML (?step=2, 0 XSS, 0 errors)");

    // 17) Page CSP permits connecting to local Mac Kokoro endpoint (127.0.0.1:18793) without securitypolicyviolation
    // Bind a lightweight mock Kokoro health responder on 127.0.0.1:18793 if not already running (e.g. CI),
    // so the test exercises real Chrome CSP + CORS without depending on an external local daemon or logging ERR_CONNECTION_REFUSED.
    let mockKokoro = null;
    await new Promise(resolve => {
      const srv = http.createServer((req, res) => {
        const origin = req.headers.origin || "*";
        res.writeHead(200, {
          "Content-Type": "text/plain",
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Private-Network": "true",
        });
        res.end("ok");
      });
      srv.once("error", () => resolve()); // Port already served (e.g. live Kokoro on Mac)
      srv.listen(18793, "127.0.0.1", () => {
        mockKokoro = srv;
        resolve();
      });
    });
    try {
      await cdp.navigate(`${baseUrl}/`);
      const kokoroCspCheck = await cdp.evaluate(`(async () => {
        const violations = [];
        const onViolation = e => violations.push({ directive: e.violatedDirective, blocked: e.blockedURI });
        document.addEventListener("securitypolicyviolation", onViolation);
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), 1200);
        let status = 0;
        let fetchOutcome = "ok";
        try {
          const res = await fetch("http://127.0.0.1:18793/health", { signal: ac.signal });
          status = res.status;
        } catch (err) {
          fetchOutcome = err?.name || "error";
        } finally {
          clearTimeout(t);
          await new Promise(r => setTimeout(r, 40));
          document.removeEventListener("securitypolicyviolation", onViolation);
        }
        const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") || "";
        return { csp, violations, status, fetchOutcome };
      })()`);
      assert.ok(kokoroCspCheck.csp.includes("http://127.0.0.1:18793"),
        `Page CSP missing local Kokoro connect-src allowance: ${kokoroCspCheck.csp}`);
      assert.equal(kokoroCspCheck.violations.length, 0,
        `CSP blocked local Kokoro probe: ${JSON.stringify(kokoroCspCheck.violations)}`);
      assert.equal(kokoroCspCheck.status, 200,
        `Local Kokoro health probe failed: ${JSON.stringify(kokoroCspCheck)}`);
    } finally {
      if (mockKokoro) await new Promise(r => mockKokoro.close(r));
    }
    console.log("PASS [17/19] Page CSP allows local Mac Kokoro probe (127.0.0.1:18793) with 0 CSP violations");

    // 18. Theme switcher persistence, Studio sample buttons, <main> landmark, and 390px mobile Share dialog fit
    await cdp.setViewport(390, 844, true);
    await cdp.navigate(`${baseUrl}/`);
    const controlsCheck = await cdp.evaluate(`(async () => {
      const hasMain = !!document.querySelector("main#ufPlayer");
      const themeSel = document.getElementById("ufTheme");
      themeSel.value = "blueprint";
      themeSel.dispatchEvent(new Event("change", { bubbles: true }));
      const themeApplied = document.documentElement.dataset.theme;
      const themeSaved = localStorage.getItem("unfold.theme");

      // Exercise Studio sample buttons on 390px mobile
      document.getElementById("ufNewQuestion").click();
      await new Promise(r => setTimeout(r, 60));
      document.getElementById("ufStudioSampleMd").click();
      await new Promise(r => setTimeout(r, 40));
      const mdPreviewVisible = !document.getElementById("ufStudioPreview").hidden;
      document.getElementById("ufStudioSampleJson").click();
      await new Promise(r => setTimeout(r, 40));
      const jsonPreviewVisible = !document.getElementById("ufStudioPreview").hidden;
      const utilOverflow = Array.from(document.querySelectorAll(".uf-studio-util"))
        .some(b => b.scrollWidth > b.clientWidth + 2);
      document.getElementById("ufNewDialog").close();

      // Exercise 390px mobile Share dialog fit & email draft href
      document.getElementById("ufShare").click();
      await new Promise(r => setTimeout(r, 80));
      const shareDlg = document.getElementById("ufShareDialog");
      const shareRect = shareDlg.getBoundingClientRect();
      const emailHref = document.getElementById("ufEmailNotes").getAttribute("href") || "";
      const shareOverflow = shareDlg.scrollWidth > shareDlg.clientWidth + 2 || shareRect.width > window.innerWidth + 1;
      shareDlg.close();

      // Reset theme to original
      themeSel.value = "original";
      themeSel.dispatchEvent(new Event("change", { bubbles: true }));
      return { hasMain, themeApplied, themeSaved, mdPreviewVisible, jsonPreviewVisible, utilOverflow, emailHref, shareOverflow };
    })()`);
    assert.equal(controlsCheck.hasMain, true, "Expected <main id='ufPlayer'> landmark");
    assert.equal(controlsCheck.themeApplied, "blueprint", `Theme did not apply: ${controlsCheck.themeApplied}`);
    assert.equal(controlsCheck.themeSaved, "blueprint", `Theme did not persist: ${controlsCheck.themeSaved}`);
    assert.equal(controlsCheck.mdPreviewVisible, true, "Try Markdown sample button did not render preview");
    assert.equal(controlsCheck.jsonPreviewVisible, true, "Try JSON sample button did not render preview");
    assert.equal(controlsCheck.utilOverflow, false, "Mobile 3-column Studio utility buttons overflowed horizontally");
    assert.ok(controlsCheck.emailHref.startsWith("mailto:"), `Expected mailto: href on #ufEmailNotes, got: ${controlsCheck.emailHref}`);
    assert.equal(controlsCheck.shareOverflow, false, "390px mobile Share dialog overflowed horizontally");
    console.log("PASS [18/19] Theme persistence, Studio sample buttons, <main> landmark, and 390px mobile Share dialog fit");

    // 19. Diff walkthrough: sample, hostile paste, keyboard, narration, export, and fit at 1280px and 390px
    await cdp.setViewport(1280, 800, false);
    await cdp.evaluate(`localStorage.clear()`);
    // Record what goes to the local Kokoro voice, whether or not one is running here.
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `
      window.__spoken = [];
      const realFetch = window.fetch.bind(window);
      window.fetch = (url, options) => {
        if (!String(url).includes("127.0.0.1:18793")) return realFetch(url, options);
        if (options.body) { window.__spoken.push(JSON.parse(options.body).text); return new Promise(() => {}); }
        return Promise.resolve(new Response(new Blob()));
      };` });
    await cdp.navigate(`${baseUrl}/`);
    await cdp.evaluate(`document.getElementById("ufDiff").click()`);
    if (screenshotDir) await cdp.screenshot(path.join(screenshotDir, "desktop-1280-diff-dialog.png"));
    const sampleDeck = await cdp.evaluate(`(async () => {
      const saved = localStorage.getItem("unfold.v2.mine");
      for (let i = 0; i < 2; i++) {
        document.getElementById("ufDiff").click();
        document.getElementById("ufDiffSample").click();
        await new Promise(r => setTimeout(r, 200));
      }
      const press = key => document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      press("ArrowRight");
      await new Promise(r => setTimeout(r, 200));
      press(" ");
      await new Promise(r => setTimeout(r, 200));
      const count = document.getElementById("ufCount").textContent;
      press("ArrowLeft");
      await new Promise(r => setTimeout(r, 100));
      const back = document.getElementById("ufCount").textContent;
      [...document.querySelectorAll(".uf-chap-name")].find(b => b.textContent === "money.js").click();
      await new Promise(r => setTimeout(r, 100));
      await window.Unfold.engine.pause();
      const jumped = document.querySelector(".uf-diff-path").textContent;
      await window.Unfold.engine.step(1, false);
      return {
        count, back, jumped, tabs: document.querySelectorAll("#ufTabs button").length,
        unsaved: localStorage.getItem("unfold.v2.mine") === saved,
        numbers: [...document.querySelectorAll(".uf-diff-hunk:last-child .uf-diff-line")].map(row => [...row.children].slice(0, 3).map(c => c.textContent).join("|")),
      };
    })()`);
    assert.deepEqual([sampleDeck.count, sampleDeck.back, sampleDeck.jumped], ["2 / 5", "1 / 5", "src/format.js → src/money.js"]);
    assert.equal(sampleDeck.tabs, 7, "Trying the sample twice adds one tab");
    assert.equal(sampleDeck.unsaved, true, "The sample must not use a saved-lesson slot");
    assert.deepEqual(sampleDeck.numbers, ["14|14| ", "15|15| ", "16|16| ", "17||-", "|17|+", "18|18| ", "19|19| ", "20|20| "]);
    if (screenshotDir) {
      await cdp.screenshot(path.join(screenshotDir, "desktop-1280-diff.png"));
      await cdp.evaluate(`document.querySelector(".uf-bar").scrollIntoView({ block: "end" })`);
      await cdp.screenshot(path.join(screenshotDir, "desktop-1280-diff-toolbar.png"));
    }

    const payload = "</script><img src=x onerror=window.__xss=1>";
    const hostilePath = "src/" + "wide".repeat(40) + payload + ".js";
    const hostileDiff = Array.from({ length: 150 }, (_, i) => {
      const file = ["f0.html", ".github/workflows/ci.yml", hostilePath][i] ?? `f${i}.html`;
      return [
        `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`,
        `@@ -1,2 +1,2 @@ ${payload}`, " <body>", i === 0 ? "-exec(PRIVATE_COMMAND)" : "-old", `+${payload}`,
        "@@ -9 +9,2 @@", " tail", `+${"long".repeat(80)}`,
      ].join("\n");
    }).join("\n");
    const hostileDeck = await cdp.evaluate(`(async () => {
      document.getElementById("ufDiff").click();
      const field = document.getElementById("ufDiffText");
      field.value = "not a diff";
      field.dispatchEvent(new Event("input"));
      document.getElementById("ufDiffCreate").click();
      const rejected = document.getElementById("ufDiffDialog").open && document.getElementById("ufDiffStatus").textContent;
      field.value = ${JSON.stringify(hostileDiff).replace(/</g, "\\u003c")};
      field.dispatchEvent(new Event("input"));
      const status = document.getElementById("ufDiffStatus").textContent;
      document.getElementById("ufDiffCreate").click();
      await new Promise(r => setTimeout(r, 400));
      await window.Unfold.engine.step(1, false);
      document.getElementById("ufVoice").click();
      await new Promise(r => setTimeout(r, 200));
      document.getElementById("ufVoice").click();
      let blob;
      const create = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = b => { blob = b; return create.call(URL, b); };
      HTMLAnchorElement.prototype.click = () => {};
      document.getElementById("ufExportHtml").click();
      URL.createObjectURL = create;
      HTMLAnchorElement.prototype.click = click;
      return {
        rejected, status, spoken: window.__spoken, html: await blob.text(), xss: !!window.__xss,
        count: document.getElementById("ufCount").textContent,
        hunks: document.querySelectorAll("#ufBoard .uf-diff-hunk").length,
        imgs: document.querySelectorAll("#ufBoard img").length,
        text: document.querySelector(".uf-diff-add .uf-diff-text").textContent,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    })()`);
    assert.match(hostileDeck.rejected, /No diff found/);
    assert.equal(hostileDeck.status, "150 files, 300 added, 150 removed.");
    assert.deepEqual([hostileDeck.count, hostileDeck.hunks, hostileDeck.imgs, hostileDeck.xss], ["2 / 152", 2, 0, false]);
    assert.equal(hostileDeck.text, payload);
    assert.deepEqual(hostileDeck.spoken, ["f0.html changes: 2 lines added and 1 line removed across 2 hunks."]);
    assert.equal(hostileDeck.overflow, false, "A 150-file diff must not widen the page at 1280px");

    const readReview = `(async () => {
      const details = document.querySelector(".uf-review");
      const collapsed = !details.open;
      details.querySelector("summary").click();
      let copied;
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { copied = text; } } });
      await details.querySelector("button").click();
      return {
        collapsed, open: details.open, copied, matches: copied === details.querySelector("pre").textContent,
        overflow: document.documentElement.scrollWidth > innerWidth || details.scrollWidth > details.clientWidth ||
          details.querySelector("pre").scrollWidth > details.querySelector("pre").clientWidth,
        images: details.querySelectorAll("img").length,
      };
    })()`;
    const review = await cdp.evaluate(readReview);
    assert.ok(review.collapsed && review.open && review.matches, "Expand the strip and copy its exact Markdown");
    assert.equal(review.overflow, false);
    assert.equal(review.images, 0);
    assert.match(review.copied, /Locked .*governance/);
    assert.match(review.copied, /Code without matching tests/);
    assert.match(review.copied, /Security surface/);
    assert.ok(review.copied.includes(hostilePath));
    assert.doesNotMatch(review.copied, /PRIVATE_COMMAND|longlong/);
    const handoff = await cdp.evaluate(`(async () => {
      const details = document.querySelector(".uf-review");
      let copied;
      navigator.clipboard.writeText = async text => { copied = text; };
      const start = details.querySelectorAll("button")[1];
      await start.onclick();
      return { action: start.textContent, copied, href: details.querySelector("a").href };
    })()`);
    assert.equal(handoff.action, "Start Fix in Trepp Studio");
    assert.match(handoff.copied, /^curl -fsS http:\/\/127\.0\.0\.1:7700\/api\/agent\/areas /);
    const deepLink = new URL(handoff.href);
    assert.equal(deepLink.origin, "http://127.0.0.1:7700");
    const idea = deepLink.searchParams.get("idea");
    assert.ok(handoff.copied.includes(JSON.stringify({idea})));
    assert.match(idea, /Locked .*governance/);
    assert.doesNotMatch(idea, /PRIVATE_COMMAND|longlong/);
    const selected = await cdp.evaluate(`(async () => {
      navigator.clipboard.writeText = async () => { throw new Error("Clipboard unavailable"); };
      await document.querySelector(".uf-review button").click();
      const text = window.getSelection().toString();
      window.getSelection().removeAllRanges();
      return text;
    })()`);
    assert.equal(selected, review.copied);
    const diffExportPath = path.join(os.tmpdir(), `unfold-diff-${Date.now()}.html`);
    fs.writeFileSync(diffExportPath, hostileDeck.html, "utf8");
    const diffTab = await cdp.openTab("about:blank");
    const diffRequests = [], diffErrors = [];
    diffTab.on("Network.requestWillBeSent", e => diffRequests.push(e.request.url));
    diffTab.on("Runtime.exceptionThrown", e => diffErrors.push(e.exceptionDetails?.text));
    try {
      await diffTab.send("Network.enable");
      for (const width of [1280, 390]) {
        await diffTab.setViewport(width, 844, width === 390);
        await diffTab.navigate(`file://${diffExportPath}?step=2`);
        assert.deepEqual(await diffTab.evaluate(readReview), review, `Offline brief at ${width}px`);
        const page = await diffTab.evaluate(`({
          xss: !!window.__xss, imgs: document.images.length, scripts: document.scripts.length,
          hunks: document.querySelectorAll(".diff .at").length,
          text: document.querySelector(".ln.add span:last-child").textContent,
          overflow: document.documentElement.scrollWidth > innerWidth,
        })`);
        assert.deepEqual(page, { xss: false, imgs: 0, scripts: 2, hunks: 2, text: payload, overflow: false }, `Exported diff at ${width}px`);
        if (screenshotDir) await diffTab.screenshot(path.join(screenshotDir, `export-${width}-diff.png`));
      }
      const offlineIdea = await diffTab.evaluate(`(async () => {
        const details = document.querySelector(".uf-review");
        let text;
        navigator.clipboard.writeText = async value => { text = value; };
        const button = details.querySelectorAll("button")[1];
        button.click();
        return {label: button.textContent, text, link: !!details.querySelector("a")};
      })()`);
      assert.deepEqual(offlineIdea, {label: "Copy Trepp Studio Brief", text: idea, link: false});
      assert.deepEqual(diffRequests.filter(url => !url.startsWith("file://" )), [], "The exported file must make no network requests");
      const followed = await diffTab.evaluate(`(() => {
        document.querySelector('.seg[data-k="120"]').click();
        const at = document.querySelector(".seg.cur").getBoundingClientRect();
        return at.left >= 0 && at.right <= innerWidth;
      })()`);
      assert.equal(followed, true, "The exported timeline must keep the current step in view");
      assert.deepEqual(diffErrors, []);
    } finally {
      await diffTab.closeTab();
      try { fs.unlinkSync(diffExportPath); } catch {}
    }

    await cdp.send("Page.bringToFront");
    await cdp.setViewport(390, 844, true);
    const diffMobile = await cdp.evaluate(`(() => {
      const overflow = document.documentElement.scrollWidth > innerWidth;
      const short = [...document.querySelectorAll(".uf-bar .uf-btn:not([hidden])")].filter(b => b.offsetHeight < 44 || b.scrollWidth > b.clientWidth + 1).map(b => b.id);
      document.getElementById("ufPlayer").scrollIntoView();
      return { overflow, short };
    })()`);
    assert.deepEqual(diffMobile, { overflow: false, short: [] });
    assert.equal(await cdp.evaluate('document.querySelector(".uf-review pre").scrollWidth <= document.querySelector(".uf-review pre").clientWidth'), true);
    if (screenshotDir) {
      await cdp.screenshot(path.join(screenshotDir, "mobile-390-diff.png"));
      await cdp.evaluate(`document.querySelector(".uf-bar").scrollIntoView({ block: "end" })`);
      await cdp.screenshot(path.join(screenshotDir, "mobile-390-diff-toolbar.png"));
      await cdp.evaluate(`document.getElementById("ufDiff").click()`);
      await cdp.screenshot(path.join(screenshotDir, "mobile-390-diff-dialog.png"));
      await cdp.evaluate(`document.getElementById("ufDiffDialog").close()`);
    }
    await cdp.navigate(`${baseUrl}/`);
    assert.equal(await cdp.evaluate(`JSON.parse(localStorage.getItem("unfold.v2.mine")).find(l => l.kind === "Diff").beats.length`), 152, "A pasted diff is saved whole");
    assert.equal(await cdp.evaluate(`document.querySelectorAll("#ufTabs button").length`), 7, "A saved diff deck returns after a reload");

    // Regression: switching between two long diff files resets board scrollTop to 0
    const longBody = Array.from({ length: 80 }, (_, i) => `+const line${i} = ${i};`).join("\n");
    const longTwoFileDiff = [
      "diff --git a/long1.js b/long1.js", "--- a/long1.js", "+++ b/long1.js", "@@ -0,0 +1,80 @@", longBody,
      "diff --git a/long2.js b/long2.js", "--- a/long2.js", "+++ b/long2.js", "@@ -0,0 +1,80 @@", longBody,
    ].join("\n");
    await cdp.setViewport(1280, 720, false);
    const scrollCheck = await cdp.evaluate(`(async () => {
      document.getElementById("ufDiff").click();
      const field = document.getElementById("ufDiffText");
      field.value = ${JSON.stringify(longTwoFileDiff)};
      field.dispatchEvent(new Event("input"));
      document.getElementById("ufDiffCreate").click();
      await new Promise(r => setTimeout(r, 300));
      await window.Unfold.engine.step(1, false);
      const board = document.getElementById("ufBoard");
      board.scrollTop = 250;
      const scrolled = board.scrollTop;
      await window.Unfold.engine.step(2, false);
      return { scrolled, afterNext: board.scrollTop };
    })()`);
    assert.match(await cdp.evaluate('document.querySelector(".uf-review summary").textContent'), /No signals/);
    assert.ok(scrollCheck.scrolled > 0, `First long diff file did not scroll: ${JSON.stringify(scrollCheck)}`);
    assert.equal(scrollCheck.afterNext, 0, `Second long diff file did not reset scroll to top: ${JSON.stringify(scrollCheck)}`);
    // Exercise the real loopback page and bridge with a fake upstream. Never start a worker.
    const deliveries = [];
    const bridge = unfoldServer(async (url, options) => {
      deliveries.push({url, idea: JSON.parse(options.body).idea});
      if (deliveries.length === 1) throw new Error("offline", {cause: {code: "ECONNREFUSED"}});
      return Response.json({status: "running"});
    });
    await new Promise(resolve => bridge.listen(0, "127.0.0.1", resolve));
    const localTab = await cdp.openTab("about:blank");
    try {
      await localTab.navigate("http://127.0.0.1:" + bridge.address().port + "/");
      const launched = await localTab.evaluate(`(async () => {
        document.getElementById("ufDiff").click();
        await document.getElementById("ufDiffSample").onclick();
        const details = document.querySelector(".uf-review");
        details.open = true;
        const start = details.querySelectorAll("button")[1];
        const status = details.querySelector("[role=status]");
        await start.onclick();
        const offline = status.textContent;
        const pending = start.onclick();
        start.click();
        await pending;
        return {offline, result: status.textContent, disabled: start.disabled};
      })()`);
      assert.match(launched.offline, /offline/);
      assert.deepEqual([launched.result, launched.disabled], ["Studio area: running", true]);
      assert.equal(deliveries.length, 2);
      assert.equal(deliveries[1].url, "http://127.0.0.1:7700/api/agent/areas");
      assert.match(deliveries[1].idea, /src\/money\.js/);
    } finally {
      await localTab.closeTab();
      bridge.close();
    }
    console.log("PASS [19/19] Diff walkthrough: sample, 150-file hostile paste, keys, narration, offline export, scroll-reset, 1280px and 390px fit");

    // 20. Lesson 1: whenever a caption tells the learner to read or look at code, the referenced
    // line(s) must sit fully inside the visible code pane. Walk Start then Next through all 12 steps.
    const lesson1ReadNeedles = (caption, code) => {
      const needles = [];
      if ((/\bread\b|\blook\b|\bfollow\b/i.test(caption) || /loop line|drop the equals|less than or equal|one character/i.test(caption)
          || /TypeError/.test(caption)) && /for \(let i/.test(code)) {
        needles.push("for (let i");
      }
      if (/\breduce\b/i.test(caption) && /items\.reduce/.test(code)) needles.push("items.reduce");
      return needles;
    };
    const waitLesson1 = async (testExpr, label) => {
      for (let i = 0; i < 500; i++) {
        if (await cdp.evaluate(testExpr)) return;
        await new Promise(r => setTimeout(r, 40));
      }
      throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(await cdp.evaluate(`window.Unfold.engine.state()`))}`);
    };
    const readLesson1Step = needle => `(() => {
      const caption = document.getElementById("ufCaption").textContent;
      const count = document.getElementById("ufCount").textContent;
      const cm = document.querySelector(".CodeMirror").CodeMirror;
      const code = cm.getValue();
      const pane = document.querySelector(".uf-ed-code").getBoundingClientRect();
      const scroller = document.querySelector(".CodeMirror-scroll").getBoundingClientRect();
      const needle = ${JSON.stringify(needle)};
      let line = -1;
      if (needle) {
        for (let i = 0; i < cm.lineCount(); i++) {
          if (cm.getLine(i).includes(needle)) { line = i; break; }
        }
      }
      let check = null;
      if (needle) {
        if (line < 0) check = { found: false, needle };
        else {
          const node = document.querySelectorAll(".CodeMirror-code > div")[line];
          const box = (node.querySelector("pre") || node).getBoundingClientRect();
          const top = Math.max(pane.top, scroller.top);
          const bottom = Math.min(pane.bottom, scroller.bottom);
          check = {
            found: true, needle, line: line + 1, text: cm.getLine(line),
            fully: box.top >= top - 0.5 && box.bottom <= bottom + 0.5,
            paneOnScreen: pane.height > 0 && pane.bottom > 0 && pane.top < innerHeight,
            boxTop: Math.round(box.top), boxBottom: Math.round(box.bottom),
            paneTop: Math.round(top), paneBottom: Math.round(bottom),
          };
        }
      }
      return { caption, count, code, check };
    })()`;
    for (const view of [{ width: 390, height: 844, mobile: true }, { width: 1440, height: 900, mobile: false }]) {
      await cdp.setViewport(view.width, view.height, view.mobile);
      await cdp.navigate(`${baseUrl}/?lesson=1`);
      await cdp.evaluate(`document.getElementById("ufBigPlay").click()`);
      await waitLesson1(`(() => { const s = window.Unfold.engine.state(); return s.idx === 0 && s.settled; })()`, `lesson 1 step 1 at ${view.width}px`);
      await cdp.evaluate(`window.Unfold.engine.pause()`);
      await waitLesson1(`(() => { const s = window.Unfold.engine.state(); return !s.playing && s.settled; })()`, `pause after Start at ${view.width}px`);
      for (let step = 1; step <= 12; step++) {
        if (step > 1) {
          await cdp.evaluate(`document.getElementById("ufNext").click()`);
          await waitLesson1(`(() => { const s = window.Unfold.engine.state(); return s.idx === ${step - 1} && s.settled && !s.playing; })()`, `lesson 1 step ${step} at ${view.width}px`);
        }
        const preview = await cdp.evaluate(`({ caption: document.getElementById("ufCaption").textContent, code: document.querySelector(".CodeMirror").CodeMirror.getValue(), count: document.getElementById("ufCount").textContent })`);
        assert.equal(preview.count, `${step} / 12`, `Lesson 1 walk at ${view.width}px landed on ${preview.count} instead of step ${step}`);
        for (const needle of lesson1ReadNeedles(preview.caption, preview.code)) {
          const item = await cdp.evaluate(readLesson1Step(needle));
          const check = item.check;
          assert.equal(check.found, true, `Lesson 1 step ${step} at ${view.width}px is missing referenced code ${needle}`);
          assert.equal(check.paneOnScreen, true, `Lesson 1 step ${step} at ${view.width}px code pane is off screen`);
          assert.equal(check.fully, true,
            `Lesson 1 step ${step} at ${view.width}px clips referenced line ${check.line} (${JSON.stringify(check.text)}): line ${check.boxTop}-${check.boxBottom}, pane ${check.paneTop}-${check.paneBottom}. Caption: ${item.caption}`);
        }
      }
    }
    console.log("PASS [20/20] Lesson 1 keeps referenced code fully inside the pane at 390px and 1440px whenever a step asks to read it");

    assert.equal(errors.length, 0, `Console/page errors detected:\n${errors.join("\n")}`);
    console.log(`ALL 20 SMOKE CHECKS PASSED in ${Date.now() - started}ms (0 console/page errors)`);
  } finally {
    await cdp.close();
    server.close();
  }
}

run().catch(err => {
  console.error("SMOKE TEST FAILED:", err);
  process.exit(1);
});
