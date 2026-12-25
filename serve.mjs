// Optional loopback server for Studio. The public site and exported decks stay static.
import {createServer} from "node:http";
import {readFile, realpath} from "node:fs/promises";
import {extname, resolve, sep} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const root = fileURLToPath(new URL("./", import.meta.url));
const mime = {
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript",
  ".bin": "application/octet-stream", ".json": "application/json", ".woff2": "font/woff2", ".mp3": "audio/mpeg",
  ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".webp": "image/webp",
};

async function startArea(req, res, send, request) {
  if (req.headers.origin !== "http://" + req.headers.host ||
      (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) return send(403);
  if (req.headers["content-type"] !== "application/json") return send(415);
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 8192) return send(413);
  }
  let idea;
  try {
    ({idea} = JSON.parse(body));
  } catch {
    return send(400);
  }
  if (typeof idea !== "string" || !idea.trim() || idea.length > 2000) return send(400);

  // Only a refused connection is safe to retry. The worker can outlive a timeout.
  try {
    const response = await request("http://127.0.0.1:7700/api/agent/areas", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: {"Content-Type": "application/json"}, body: JSON.stringify({idea}),
    });
    if (!response.ok) return send(response.status === 503 ? 502 : response.status);
    const {status} = await response.json();
    if (!["starting", "running", "blocked", "failed", "done", "stopped"].includes(status)) return send(502);
    res.setHeader("Content-Type", "application/json");
    send(200, JSON.stringify({status}));
  } catch (error) {
    send(error.cause?.code === "ECONNREFUSED" ? 503 : 502);
  }
}

export function unfoldServer(request = fetch) {
  return createServer(async (req, res) => {
    const send = (code, data) => res.writeHead(code).end(data);
    const port = req.socket.localPort;
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host)) return send(421);
    if (req.method === "POST" && req.url === "/api/agent/areas") {
      try {
        return await startArea(req, res, send, request);
      } catch {
        return send(400);
      }
    }
    if (!["GET", "HEAD"].includes(req.method)) return send(405);
    try {
      const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      const file = await realpath(resolve(root, "." + (path === "/" ? "/index.html" : path)));
      const parts = file.slice(root.length).split(sep);
      if (!file.startsWith(root) || parts.some(part => part.startsWith("."))) return send(404);
      if (file !== root + "index.html" && !["assets", "audio", "css", "js", "lessons", "vendor"].includes(parts[0])) return send(404);
      res.setHeader("X-Content-Type-Options", "nosniff");
      let data = await readFile(file);
      if (file === root + "index.html") {
        data = data.toString().replace("<head>", '<head>\n<meta name="unfold-studio-proxy" content="enabled">');
      }
      res.setHeader("Content-Type", mime[extname(file)] || "application/octet-stream");
      send(200, data);
    } catch {
      send(404);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  unfoldServer().listen(8000, "127.0.0.1", () => console.log("Unfold at http://127.0.0.1:8000"));
}
