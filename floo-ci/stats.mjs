// usage: node floo-ci/stats.mjs LOGFILE — p50/p95/p99 of ttiMs (or latencyMs) from a runner log's "[floo] Task" lines.
import { readFileSync } from 'node:fs';
const v = [];
let fail = 0;
for (const line of readFileSync(process.argv[2], 'utf8').split('\n')) {
  const m = line.match(/\[floo\] Task \d+\/\d+: (success|FAILED)\s*(?:— \S+)?\s*(\{.*\})?/);
  if (!m) continue;
  if (m[1] !== 'success') { fail++; continue; }
  const d = m[2] ? JSON.parse(m[2]) : {}; const x = d.ttiMs ?? d.latencyMs; if (typeof x === 'number') v.push(x);
}
v.sort((a, b) => a - b);
const q = (p) => (v.length ? v[Math.min(v.length - 1, Math.ceil(p * v.length) - 1)] : NaN);
console.log(JSON.stringify({ ok: v.length, failed: fail, p50: Math.round(q(0.5)), p95: Math.round(q(0.95)), p99: Math.round(q(0.99)), max: Math.round(v.at(-1) ?? NaN) }));
