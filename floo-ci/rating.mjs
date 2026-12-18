// usage: node floo-ci/rating.mjs SCORES_DIR — fold per-bench scores (floo-ci/score.mts output, one
// <bench>.jsonl per bench) into an estimated Sandbox Provider Rating.
// The published rating (computesdk.com/benchmarks/sandboxes/ratings) is the mean of five equally
// weighted groups, each the mean of its benches (SANDBOX_BENCH_GROUPS in
// benchmarks/stealth/composite/provider-weekly-composite.ts). Checked against the Dec 12
// publication: Arker's cells give 82.02 (published 82.0), Isorun's 70.56 (70.6).
// A bench with no score here is left out of its group and listed, so the estimate is clear about
// what it stands on; the platform scores a bench that ran without floo as 0.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const GROUPS = {
  startup: ['tti-burst100', 'oci-tti', 'burst-1k'],
  compute: ['cpu', 'cpu-burst', 'dax', 'ci-capabilities'],
  filesystem: ['fs-api', 'fs-io', 'rootfs', 'volumes'],
  state: ['snapshot', 'snapshot-fanout', 'filesystem-snapshot', 'fidelity', 'pause-resume'],
  reliability: ['soak', 'burst-survival', 'os-capabilities'],
};

const dir = process.argv[2];
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

function benchScore(name) {
  const file = join(dir, `${name}.jsonl`);
  if (!existsSync(file)) return null;
  const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const scores = rows.filter((r) => Number.isFinite(r.compositeScore));
  if (!scores.length) return null;
  const all = scores.find((r) => r.group === 'all');
  return all ? all.compositeScore : mean(scores.map((r) => r.compositeScore));
}

const missing = [];
const groupScores = {};
console.log('| group | bench | weight in rating | floo |');
console.log('|---|---|---|---|');
for (const [group, benches] of Object.entries(GROUPS)) {
  const have = [];
  for (const b of benches) {
    const s = benchScore(b);
    if (s === null) missing.push(b); else have.push(s);
    console.log(`| ${group} | ${b} | ${(100 / 5 / benches.length).toFixed(1)}% | ${s === null ? '—' : s.toFixed(1)} |`);
  }
  if (have.length) groupScores[group] = mean(have);
}
console.log('');
console.log('| group | floo |');
console.log('|---|---|');
for (const g of Object.keys(GROUPS)) console.log(`| ${g} | ${groupScores[g] === undefined ? '—' : groupScores[g].toFixed(1)} |`);
const present = Object.values(groupScores);
console.log('');
console.log(`**Estimated rating: ${present.length ? mean(present).toFixed(1) : '—'}** (from ${present.length} of 5 groups)`);
if (missing.length) console.log(`\nNo score for: ${missing.join(', ')} (left out of their groups, not counted as 0).`);
// ComputeSDK scores a bench that ran without a floo row as 0, and its composite also has tmp-filesystem,
// which this suite does not run; floo-ci/lab.mjs readout gives the rating that way, over experiments/baseline.json.
console.log('\nFor the rating as ComputeSDK computes it (missing benches at 0, the rest from the baseline): `node floo-ci/lab.mjs readout <run id>`.');
