#!/usr/bin/env node
// Serves the app for a demo recording: a fresh local D1, one `wrangler pages dev`, and a small relay in
// front of it on http://localhost:8811 that can move the app's "today" while the demo is running.
//
// The app reads its test date (RRA_TEST_TODAY, SHORTLETS_TEST_TODAY) from bindings, which are fixed
// when wrangler starts, and two wranglers can't share one local D1 (SQLITE_BUSY). So the relay owns the
// address the browser sees, and `POST /__demo/day/15` restarts wrangler on the same database with the
// day-15 dates. Requests that arrive during the restart wait for it instead of failing. The session
// cookie stays valid because the database is the same. The test dates only work on localhost.
//
//   day 1:  RRA_TEST_TODAY=2027-03-18, SHORTLETS_TEST_TODAY=2027-01-04
//   day 15: RRA_TEST_TODAY=2027-04-01, SHORTLETS_TEST_TODAY=2027-01-18
//
// Usage:
//   node demos/stage.mjs                      serve until Ctrl+C
//   node demos/stage.mjs -- <command...>      serve, run the command, stop everything, exit with its code
//
// Nothing is deployed. The database lives in a temp folder that is deleted on exit.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PORT = 8811;
const INNER = 8813;
const DAYS = {
  1: { RRA_TEST_TODAY: "2027-03-18", SHORTLETS_TEST_TODAY: "2027-01-04" },
  15: { RRA_TEST_TODAY: "2027-04-01", SHORTLETS_TEST_TODAY: "2027-01-18" },
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = path.join(root, "apps/app");
const wrangler = path.join(root, "node_modules/.bin/wrangler");
const state = mkdtempSync(path.join(os.tmpdir(), "plainlab-demo-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;
let relay = null;
let starting = null; // a promise while wrangler is (re)starting
let day = 1;

async function innerReady() {
  for (let i = 0; i < 160; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${INNER}/rra/`, { headers: { host: `localhost:${PORT}` } });
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  return false;
}

function kill() {
  const s = server;
  server = null;
  if (!s || s.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    s.once("exit", resolve);
    try { process.kill(-s.pid, "SIGTERM"); } catch { resolve(); }
    setTimeout(() => { try { process.kill(-s.pid, "SIGKILL"); } catch { /* gone */ } }, 4000);
  });
}

function start(d) {
  starting = (async () => {
    await kill();
    const args = ["pages", "dev", "dist", "--ip", "127.0.0.1", "--port", String(INNER), "--inspector-port", String(INNER + 500), "--persist-to", state];
    for (const [k, v] of Object.entries(DAYS[d])) args.push("--binding", `${k}=${v}`);
    const s = spawn(wrangler, args, { cwd: app, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    s.log = "";
    s.stdout.on("data", (x) => { s.log += x; });
    s.stderr.on("data", (x) => { s.log += x; });
    server = s;
    if (!(await innerReady())) throw new Error(`wrangler did not start on day ${d}:\n${s.log.slice(-2000)}`);
    day = d;
  })();
  return starting.finally(() => { starting = null; });
}

// PlainTake installs one fixed <style> element on every page (no animations or transitions, no
// caret, no scrollbars) so recordings are deterministic. The app's CSP is `style-src 'self'`, which
// blocks it and logs a console error on every page. The relay allows exactly that stylesheet by its
// hash, for the recording only; the app and its _headers file are unchanged.
const PLAINTAKE_CSS = "'sha256-X/9OiaGnCs8TFwGLuniTVDKLKULE/ZyV34bHNZ5JqT0='";

function forward(req, res, body) {
  const p = http.request({ host: "127.0.0.1", port: INNER, method: req.method, path: req.url, headers: req.headers }, (r) => {
    const csp = r.headers["content-security-policy"];
    if (typeof csp === "string") r.headers["content-security-policy"] = csp.replace("style-src 'self'", `style-src 'self' ${PLAINTAKE_CSS}`);
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  p.on("error", (e) => { res.writeHead(502, { "content-type": "text/plain" }); res.end(`relay: ${e.message}`); });
  p.end(body);
}

function startRelay() {
  relay = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const m = /^\/__demo\/day\/(1|15)$/.exec(req.url ?? "");
    if (m && req.method === "POST") {
      const t0 = Date.now();
      try {
        await start(Number(m[1]));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, day, ms: Date.now() - t0, ...DAYS[day] }));
      } catch (e) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end(String(e.message));
      }
      return;
    }
    if (starting) { try { await starting; } catch { /* reported below by the 502 */ } }
    forward(req, res, body);
  });
  return new Promise((r) => relay.listen(PORT, "127.0.0.1", r));
}

async function stopAll() {
  await kill();
  relay?.close();
  rmSync(state, { recursive: true, force: true });
}

async function main() {
  const sep = process.argv.indexOf("--");
  const cmd = sep === -1 ? null : process.argv.slice(sep + 1);

  execFileSync(process.execPath, [path.join(app, "scripts/build.mjs")], { cwd: root, stdio: "ignore" });
  for (const db of ["rra_app", "shortlets_app"]) {
    execFileSync(wrangler, ["d1", "migrations", "apply", db, "--local", "--persist-to", state], { cwd: app, stdio: "ignore" });
  }
  await startRelay();
  await start(1);
  console.error(`demo stage: http://localhost:${PORT} on day 1 ${JSON.stringify(DAYS[1])}; POST /__demo/day/15 moves to ${JSON.stringify(DAYS[15])}`);

  if (!cmd) {
    console.error("Serving. Ctrl+C stops it.");
    return;
  }
  const child = spawn(cmd[0], cmd.slice(1), { stdio: "inherit" });
  const code = await new Promise((r) => child.on("exit", (c) => r(c ?? 1)));
  await stopAll();
  process.exit(code);
}

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stopAll().finally(() => process.exit(130)); });
main().catch(async (e) => { console.error(e.message); await stopAll(); process.exit(1); });
