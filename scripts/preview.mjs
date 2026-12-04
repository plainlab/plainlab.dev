// Local preview of docs/ with caching off, reachable on this machine's network address
// (some sandboxed browsers block "localhost"). Usage: npm run preview [-- --port 4173]
// Static pages only: the waitlist form needs `npm run dev` (wrangler + local D1).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../docs");
const portArg = process.argv.indexOf("--port");
const port = Number(portArg > -1 ? process.argv[portArg + 1] : process.env.PORT || 4173);
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".xml": "application/xml", ".txt": "text/plain", ".json": "application/json", ".ico": "image/x-icon", ".woff2": "font/woff2" };

http.createServer((req, res) => {
  let rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
  let file = path.join(root, rel);
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    if (!rel.endsWith("/")) { res.writeHead(301, { Location: rel + "/" }).end(); return; }
    file = path.join(file, "index.html");
  }
  const found = fs.existsSync(file);
  if (!found) file = path.join(root, "404.html");
  res.writeHead(found ? 200 : 404, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
  fs.createReadStream(file).pipe(res);
}).listen(port, "0.0.0.0", () => {
  const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => `http://${i.address}:${port}/`);
  console.log(`Previewing docs/ (no cache):\n  http://localhost:${port}/\n${lan.map((u) => "  " + u).join("\n")}`);
});
