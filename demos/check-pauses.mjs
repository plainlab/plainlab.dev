#!/usr/bin/env node
// Lists every span of a rendered demo that is both silent (below -40 dB) and frozen (no visible change)
// for 1.1 s or more. The only expected hit is the 2.5 s branding card at the end.
//
//   node demos/check-pauses.mjs demos/out/rra-tracker/output/rra-tracker.mp4
//
// Needs ffmpeg and ffprobe on PATH. Exits 1 if any other span is found.
import { execFileSync, spawnSync } from "node:child_process";

const file = process.argv[2];
if (!file) { console.error("usage: node demos/check-pauses.mjs <video.mp4>"); process.exit(2); }
const MIN = 1.1;
const BRANDING_S = 2.5;

const log = spawnSync("ffmpeg", ["-hide_banner", "-i", file, "-af", `silencedetect=n=-40dB:d=${MIN}`, "-vf", `freezedetect=n=0.003:d=${MIN}`, "-f", "null", "-"], { encoding: "utf8" }).stderr;
const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" }));
const spans = (kind) => {
  const starts = [...log.matchAll(new RegExp(`${kind}_start: ([\\d.]+)`, "g"))].map((m) => Number(m[1]));
  const ends = [...log.matchAll(new RegExp(`${kind}_end: ([\\d.]+)`, "g"))].map((m) => Number(m[1]));
  return starts.map((s, i) => [s, ends[i] ?? duration]);
};

const hits = [];
for (const [a, b] of spans("silence")) {
  for (const [c, d] of spans("lavfi.freezedetect.freeze")) {
    const lo = Math.max(a, c), hi = Math.min(b, d);
    if (hi - lo >= MIN) hits.push([lo, hi]);
  }
}
const fmt = ([a, b]) => `${a.toFixed(2)}–${b.toFixed(2)} s (${(b - a).toFixed(2)} s)`;
const isBranding = ([a, b]) => b >= duration - 0.05 && b - a <= BRANDING_S + 0.1;
const other = hits.filter((h) => !isBranding(h));

console.log(`${file}: ${duration.toFixed(2)} s`);
console.log(`silent and frozen for ${MIN} s or more: ${hits.length ? hits.map((h) => fmt(h) + (isBranding(h) ? " branding card" : "")).join(", ") : "none"}`);
process.exit(other.length ? 1 : 0);
