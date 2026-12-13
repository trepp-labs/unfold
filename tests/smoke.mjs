#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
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

function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const filePath = path.resolve(ROOT, rel);
      if (!filePath.startsWith(ROOT)) {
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
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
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
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    try {
      const found = execFileSync("which", [name], { encoding: "utf8" }).trim();
      if (found && fs.existsSync(found)) return found;
    } catch {}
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

  const targetsResp = await fetch(wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"));
  const targets = await targetsResp.json();
  const pageTarget = targets.find(t => t.type === "page") || targets[0];
  assert.ok(pageTarget?.webSocketDebuggerUrl, "No page target found in headless Chrome");

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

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

  const cdp = {
    send(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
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
    async navigate(url) {
      const loaded = new Promise(resolve => {
        const handler = () => resolve();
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
    async close() {
      try { ws.close(); } catch {}
      try { proc.kill("SIGTERM"); } catch {}
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    },
  };

  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  return cdp;
}

async function run() {
  const started = Date.now();
  const { server, baseUrl } = await startServer();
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

  try {
    await cdp.setViewport(1280, 800, false);
    await cdp.navigate(`${baseUrl}/`);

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
    console.log("PASS [1/6] All 6 built-in lessons load and advance cleanly");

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
      return { countBefore, countAfter, title, pinCount: pins.length, pinTargets, clicked: targetPin.dataset.layerTarget, overflowDesktop };
    })()`);

    assert.ok(deepLinkCheck.countBefore.startsWith("2 / "), `Expected step 2 on deep link, got ${deepLinkCheck.countBefore}`);
    assert.ok(deepLinkCheck.pinCount >= 4, `Expected solar cutaway pins, got ${deepLinkCheck.pinCount}`);
    assert.notEqual(deepLinkCheck.countAfter, deepLinkCheck.countBefore, `Clicking cutaway pin "${deepLinkCheck.clicked}" did not jump steps`);
    assert.equal(deepLinkCheck.overflowDesktop, false, "Desktop 1280px has horizontal overflow");
    console.log(`PASS [2/6] ?lesson=6&step=2 deep link + interactive cutaway pin (${deepLinkCheck.countBefore} -> ${deepLinkCheck.countAfter})`);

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
    console.log("PASS [3/6] notes() & markdown() export all 9 blocks-text.js block types cleanly");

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
    console.log(`PASS [4/6] demoLink() preserves ?step=N (${linkCheck.linkStep3}) and #ufOpenDesktop is removed`);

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
      document.getElementById("ufImportPlay").click();
      await new Promise(r => setTimeout(r, 150));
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
    console.log("PASS [5/6] Hosted Build-a-lesson 2-step flow (Copy prompt + Import & Play + Share)");

    // 6. Mobile 390px layout & visual proof
    await cdp.setViewport(390, 844, true);
    await cdp.navigate(`${baseUrl}/?lesson=6&step=2`);
    const mobileCheck = await cdp.evaluate(`(() => {
      const overflowMobile = document.documentElement.scrollWidth > window.innerWidth;
      return { overflowMobile, width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth };
    })()`);
    assert.equal(mobileCheck.overflowMobile, false, `Mobile 390px horizontal overflow: scrollWidth=${mobileCheck.scrollWidth} > innerWidth=${mobileCheck.width}`);
    if (screenshotDir) {
      await cdp.screenshot(path.join(screenshotDir, "mobile-390-player.png"));
      await cdp.evaluate(`document.getElementById("ufNewQuestion").click()`);
      await cdp.evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
      await cdp.screenshot(path.join(screenshotDir, "mobile-390-build-dialog.png"));
    }
    console.log("PASS [6/6] Mobile 390px layout has zero horizontal overflow");

    assert.equal(errors.length, 0, `Console/page errors detected:\n${errors.join("\n")}`);
    console.log(`ALL 6 SMOKE CHECKS PASSED in ${Date.now() - started}ms (0 console/page errors)`);
  } finally {
    await cdp.close();
    server.close();
  }
}

run().catch(err => {
  console.error("SMOKE TEST FAILED:", err);
  process.exit(1);
});
