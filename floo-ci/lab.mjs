#!/usr/bin/env node
// floo's experiment lab for the ComputeSDK rating. Every command reads GitHub Actions through `gh api`,
// so it runs anywhere `gh` is signed in (a laptop, a cloud session, a workflow) and needs no artifact
// download: each bench job's log already carries its stats and score line and the probe's timings.
//
//   node floo-ci/lab.mjs readout RUN [RUN...]        per bench: n, p50/p95/p99, score; the rating; burst/OCI phases
//   node floo-ci/lab.mjs compare A1,A2 B1,B2         per bench, A against B: medians, spread, rating points, verdict
//   node floo-ci/lab.mjs dispatch REF [k=v ...] [--repeat N] [--wait]
//                                                    start the suite on REF with inputs, N times; print the run ids
//   node floo-ci/lab.mjs baseline RUN [RUN...]       set experiments/baseline.json from these runs (latest wins per bench)
//   node floo-ci/lab.mjs telemetry RUN [--exec FLOO_CHECKOUT]
//                                                    each bench job's window, and prod's host and API timings for it
//                                                    (floo's scripts/ops/sandbox-timings.py; --exec runs it, needs gcloud)
//
// The weights are ComputeSDK's own (SANDBOX_BENCH_GROUPS in benchmarks/stealth/composite/
// provider-weekly-composite.ts, checked against computesdk/benchmarks master on 2026-12-18): five
// equal groups, each the mean of the benches that ran that day. A bench that ran without a floo row
// scores 0; a bench that didn't run that day is left out of its group (aggregateWeek). Two benches in
// the composite don't run today (PARKED), so one bench is worth 20% / (running benches in its group).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = process.env.LAB_REPO ?? process.env.GITHUB_REPOSITORY ?? 'pdonohoe02/floo-computesdk-bench';
const WORKFLOW = process.env.LAB_WORKFLOW ?? 'floo-suite.yml';
const BASELINE = new URL('../experiments/baseline.json', import.meta.url);

// Our job names for ComputeSDK's slugs, by group.
export const GROUPS = {
  startup: ['tti-burst100', 'oci-tti', 'burst-1k'],
  compute: ['cpu', 'cpu-burst', 'dax', 'ci-capabilities'],
  filesystem: ['fs-api', 'fs-io', 'rootfs', 'volumes', 'tmp-filesystem'],
  state: ['snapshot', 'snapshot-fanout', 'filesystem-snapshot', 'fidelity', 'pause-resume'],
  reliability: ['soak', 'burst-survival', 'os-capabilities'],
};
// In the composite but not run on a schedule (computesdk/benchmarks master, 2026-12-18): burst-1k's cron
// is commented out ("Parked until release"), and tmp-filesystem has no workflow at all. They count only
// on a day ComputeSDK runs them, so they are left out here; move one back when its schedule appears.
export const PARKED = ['burst-1k', 'tmp-filesystem'];
const running = (bs) => bs.filter((b) => !PARKED.includes(b));
const groupOf = Object.fromEntries(Object.entries(GROUPS).flatMap(([g, bs]) => bs.map((b) => [b, g])));
/** Rating points one bench point is worth. */
export const weight = (bench) => (groupOf[bench] && !PARKED.includes(bench) ? 1 / 5 / running(GROUPS[groupOf[bench]]).length : 0);

const gh = (path, ...extra) => execFileSync('gh', ['api', path, ...extra], { encoding: 'utf8', maxBuffer: 256 << 20 });
const ghJson = (path) => JSON.parse(gh(path));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const rank = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] : NaN; };
const ms = (x) => (Number.isFinite(x) ? Math.round(x).toLocaleString('en-US') : '—');
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '—');
const signed = (x, d = 2) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(d) : '—');

// ---------------------------------------------------------------- reading a run

/** Every JSON object written inline in a line, in order. */
function objects(text) {
  const out = [];
  for (let i = text.indexOf('{'); i >= 0; i = text.indexOf('{', i + 1)) {
    let depth = 0;
    for (let j = i; j < text.length; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}' && --depth === 0) {
        try { out.push(JSON.parse(text.slice(i, j + 1))); i = j; } catch { /* not JSON */ }
        break;
      }
    }
  }
  return out;
}

/** The bench's score from its scores (a bench grouped by dimension scores the mean, as rating.mjs does). */
function scoreOf(rows) {
  const scored = rows.filter((r) => Number.isFinite(r.compositeScore));
  if (!scored.length) return null;
  const all = scored.find((r) => r.group === 'all');
  return all ? all.compositeScore : scored.reduce((a, r) => a + r.compositeScore, 0) / scored.length;
}

/** One bench job's log, read: its summary line (stats and score) and the probe's timings. */
export function readJobLog(name, log) {
  const lines = log.split('\n').map((l) => l.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, ''));
  const summary = lines.find((l) => l.startsWith(`| ${name} | {`) || l.startsWith(`| ${name} | `) && l.includes('compositeScore'));
  let stats = null, score = null;
  if (summary) {
    const objs = objects(summary);
    stats = objs.find((o) => 'p50' in o) ?? null;
    score = scoreOf(objs.filter((o) => 'compositeScore' in o));
  }
  return { name, stats, score, phases: phases(lines) };
}

const PROBE = /^\[direct-probe\] \S+ (api|conn|part) (.*)$/;
const kv = (s) => Object.fromEntries(s.split(' ').filter((w) => w.includes('=')).map((w) => [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)]));

/**
 * Where a burst's time went, from the probe's lines (on a branch whose probe writes `api`, `conn` and
 * `part ... host=<n>` lines), as offsets from the burst's first API call, so it reads like a waterfall.
 * One Host object per sandbox, so `host=<n>` is one sandbox's chain: door connection, `run`, its output.
 */
function phases(lines) {
  const api = [], conn = {}, parts = {};
  let t0 = Infinity;
  for (const l of lines) {
    const m = l.match(PROBE);
    if (!m) continue;
    const [what, rest] = [m[1], m[2]];
    const f = kv(rest);
    const start = Date.parse(f.start), took = Number(f.ms);
    if (!Number.isFinite(start) || !Number.isFinite(took)) continue;
    if (what === 'api') {
      api.push({ call: rest.split(' ')[0], start, took, status: f.status });
      t0 = Math.min(t0, start);
    } else if (what === 'conn' && f.host) {
      (conn[f.host] ??= []).push({ start, took });
    } else if (what === 'part' && f.host) {
      (parts[f.host] ??= []).push({ call: rest.split(' ')[0], start, took });
    }
  }
  if (!api.length) return null;
  const calls = {};
  for (const a of api) (calls[a.call] ??= []).push(a.took);
  const creates = api.filter((a) => a.call === '/v1/sandbox/create');
  const chains = Object.keys(parts).map((h) => {
    const p = parts[h].sort((a, b) => a.start - b.start);
    const run = p.find((x) => x.call === 'run');
    const c = (conn[h] ?? []).sort((a, b) => a.start - b.start)[0];
    const outs = p.filter((x) => x.call === 'output' && run && x.start >= run.start);
    const lastOut = outs.length ? Math.max(...outs.map((x) => x.start + x.took)) : NaN;
    return run && {
      conn: c ? c.took : NaN,
      connAt: c ? c.start - t0 : NaN,
      runAt: run.start - t0,
      run: run.took,
      runEndToOutput: Number.isFinite(lastOut) ? lastOut - (run.start + run.took) : NaN,
      doneAt: Number.isFinite(lastOut) ? lastOut - t0 : run.start + run.took - t0,
    };
  }).filter(Boolean);
  return {
    calls: Object.fromEntries(Object.entries(calls).map(([k, v]) => [k, { n: v.length, p50: median(v), p95: rank(v, 0.95) }])),
    createEndAt: creates.map((a) => a.start + a.took - t0),
    createStartAt: creates.map((a) => a.start - t0),
    chains,
  };
}

/** A run's jobs and what each bench job's log says. Jobs that skipped their bench are left out. */
export function readRun(id) {
  const run = ghJson(`repos/${REPO}/actions/runs/${id}`);
  const jobs = ghJson(`repos/${REPO}/actions/runs/${id}/jobs?per_page=100`).jobs;
  const benches = [];
  for (const job of jobs) {
    if (!groupOf[job.name] || job.conclusion === 'skipped' || job.status !== 'completed') continue;
    let log = '';
    try { log = gh(`repos/${REPO}/actions/jobs/${job.id}/logs`); } catch { continue; }
    const read = readJobLog(job.name, log);
    if (!read.stats && read.score === null) continue; // the Pick step skipped it
    const window = benchWindow(log, job);
    benches.push({ ...read, job: job.id, window, prod: prodDuring(window) });
  }
  return { id: Number(id), branch: run.head_branch, sha: run.head_sha.slice(0, 7), created: run.created_at, conclusion: run.conclusion, benches };
}

/** When the bench step itself ran (its "Run <name>" step), for scoping prod telemetry to it. */
function benchWindow(log, job) {
  const stamp = (l) => l.match(/^\uFEFF?(\d{4}-\d\d-\d\dT[\d:.]+Z)/)?.[1];
  const lines = log.split('\n');
  const probes = lines.filter((l) => l.includes('[direct-probe]') || l.includes('[floo] Task'));
  const first = probes.length ? stamp(probes[0]) : job.started_at;
  const last = probes.length ? stamp(probes.at(-1)) : job.completed_at;
  return { since: new Date(Date.parse(first) - 30_000).toISOString().replace(/\.\d+Z$/, 'Z'), until: new Date(Date.parse(last) + 30_000).toISOString().replace(/\.\d+Z$/, 'Z') };
}

// ---------------------------------------------------------------- conditions

const FLOO = process.env.LAB_FLOO_REPO ?? 'getfloo/floo';
let releases;
/** Prod releases (floo's deploy.yml, "Release to prod: <sha>"), newest first. */
function prodReleases() {
  releases ??= ghJson(`repos/${FLOO}/actions/workflows/deploy.yml/runs?per_page=100`).workflow_runs
    .map((r) => ({ sha: (r.display_title.match(/[0-9a-f]{9,40}/) ?? ['?'])[0].slice(0, 9), from: r.created_at, to: r.updated_at, ok: r.conclusion === 'success', done: r.status === 'completed' }));
  return releases;
}

/** What prod ran during a window: the last release done before it, and any release that overlapped it. */
export function prodDuring({ since, until }) {
  const all = prodReleases();
  const serving = all.find((r) => r.ok && r.to <= since);
  const during = all.filter((r) => r.from <= until && (!r.done || r.to >= since));
  return { serving: serving ? `${serving.sha} (released ${serving.to.slice(11, 16)}Z)` : '?', during: during.map((r) => `${r.sha} ${r.from.slice(11, 16)}–${r.to.slice(11, 16)}Z`) };
}

// ---------------------------------------------------------------- the rating

export function loadBaseline() {
  return existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : { benches: {} };
}

/** The rating from a map of bench → score; a bench with no score is filled from the baseline, else 0. */
export function rating(scores, baseline = loadBaseline()) {
  const filled = [], zero = [];
  const groups = Object.fromEntries(Object.entries(GROUPS).map(([g, bs]) => {
    const vals = running(bs).map((b) => {
      if (Number.isFinite(scores[b])) return scores[b];
      const base = baseline.benches[b]?.score;
      if (Number.isFinite(base)) { filled.push(b); return base; }
      zero.push(b); return 0;
    });
    return [g, vals.reduce((a, v) => a + v, 0) / vals.length];
  }));
  const total = Object.values(groups).reduce((a, v) => a + v, 0) / 5;
  return { total, groups, filled, zero };
}

// ---------------------------------------------------------------- printing

function printPhases(name, p) {
  if (!p) return;
  const c = p.chains;
  const row = (label, xs, note = '') => console.log(`| ${label} | ${ms(rank(xs, 0.5))} | ${ms(rank(xs, 0.95))} | ${ms(Math.max(...xs))} | ${note} |`);
  console.log(`\n**${name}: where the time went** (ms; "at" = from the burst's first API call; one row per sandbox chain, n=${c.length})\n`);
  console.log('| step | p50 | p95 | max | note |');
  console.log('|---|---|---|---|---|');
  for (const [call, s] of Object.entries(p.calls)) {
    if (call !== '/v1/sandbox/create') console.log(`| API ${call} (n=${s.n}) | ${ms(s.p50)} | ${ms(s.p95)} | | ${s.n <= 2 ? 'serial: every task waits for it' : ''} |`);
  }
  if (p.createStartAt.length) row('create leaves the client, at', p.createStartAt);
  if (p.calls['/v1/sandbox/create']) row('API create, client-timed', p.createEndAt.map((e, i) => e - p.createStartAt[i]), 'includes queueing in front of the API');
  if (p.createEndAt.length) row('create returns, at', p.createEndAt);
  if (c.length) {
    row('host door connection (TLS + token)', c.map((x) => x.conn).filter(Number.isFinite));
    row('first `run` leaves, at', c.map((x) => x.runAt));
    row('first `run` part (host waits for the machine)', c.map((x) => x.run));
    row('run returned → last output', c.map((x) => x.runEndToOutput).filter(Number.isFinite));
    row('chain done, at', c.map((x) => x.doneAt));
  }
}

function cmdReadout(ids) {
  const runs = ids.map(readRun);
  for (const r of runs) {
    console.log(`\n### Run [${r.id}](https://github.com/${REPO}/actions/runs/${r.id}) · ${r.branch} @ ${r.sha} · ${r.created} · ${r.conclusion}\n`);
    console.log('| bench | ok | failed | p50 | p95 | p99 | score | rating pts per bench pt | prod | release during the bench |');
    console.log('|---|---|---|---|---|---|---|---|---|---|');
    for (const b of r.benches) {
      const s = Number.isFinite(b.stats?.p50) ? b.stats : {};
      console.log(`| ${b.name} | ${s.ok ?? '—'} | ${s.failed ?? '—'} | ${ms(s.p50)} | ${ms(s.p95)} | ${ms(s.p99)} | ${f1(b.score)} | ${weight(b.name).toFixed(4)} | ${b.prod.serving} | ${b.prod.during.length ? '**' + b.prod.during.join(', ') + '** (confounded)' : 'none'} |`);
    }
    const scores = Object.fromEntries(r.benches.map((b) => [b.name, b.score]));
    const est = rating(scores);
    console.log(`\n**Rating with this run's benches over the baseline: ${f1(est.total)}** (${Object.entries(est.groups).map(([g, v]) => `${g} ${f1(v)}`).join(', ')})`);
    if (est.filled.length) console.log(`From the baseline (experiments/baseline.json): ${est.filled.join(', ')}.`);
    if (est.zero.length) console.log(`No score anywhere, counted 0 as the platform would: ${est.zero.join(', ')}.`);
    console.log(`Not counted (in the composite, but ComputeSDK runs no schedule for them): ${PARKED.join(', ')}.`);
    for (const b of r.benches) if (GROUPS.startup.includes(b.name)) printPhases(b.name, b.phases);
  }
  return runs;
}

/**
 * A against B, bench by bench. A difference counts only when the two sets do not overlap (every B run
 * beats every A run, or the reverse); with one run a side, it is a reading, not a result.
 */
function cmdCompare(aIds, bIds) {
  const A = aIds.map(readRun), B = bIds.map(readRun);
  const names = [...new Set([...A, ...B].flatMap((r) => r.benches.map((b) => b.name)))];
  const pick = (runs, n, f) => runs.flatMap((r) => r.benches.filter((b) => b.name === n).map(f)).filter(Number.isFinite);
  console.log(`A: ${A.map((r) => `${r.id} (${r.branch})`).join(', ')}\nB: ${B.map((r) => `${r.id} (${r.branch})`).join(', ')}\n`);
  console.log('| bench | A score (min–max) | B score (min–max) | Δ median | Δ rating | A p50 ms | B p50 ms | verdict |');
  console.log('|---|---|---|---|---|---|---|---|');
  let total = 0;
  for (const n of names) {
    const a = pick(A, n, (b) => b.score), b = pick(B, n, (x) => x.score);
    const ap = pick(A, n, (x) => x.stats?.p50), bp = pick(B, n, (x) => x.stats?.p50);
    if (!a.length || !b.length) { console.log(`| ${n} | ${a.length ? f1(median(a)) : '—'} | ${b.length ? f1(median(b)) : '—'} | | | | | one side only |`); continue; }
    const d = median(b) - median(a), dr = d * weight(n);
    const verdict = Math.min(...b) > Math.max(...a) ? 'B better' : Math.max(...b) < Math.min(...a) ? 'B worse' : 'overlaps: no call';
    const thin = a.length < 2 || b.length < 2 ? ' (1 run a side: a reading)' : '';
    if (verdict !== 'overlaps: no call') total += dr;
    console.log(`| ${n} | ${f1(median(a))} (${f1(Math.min(...a))}–${f1(Math.max(...a))}) | ${f1(median(b))} (${f1(Math.min(...b))}–${f1(Math.max(...b))}) | ${signed(d, 1)} | ${signed(dr)} | ${ms(median(ap))} | ${ms(median(bp))} | ${verdict}${thin} |`);
  }
  console.log(`\n**Rating points from benches with a clear difference: ${signed(total)}**`);
  const confounded = [...A, ...B].flatMap((r) => r.benches.filter((b) => b.prod.during.length).map((b) => `${r.id} ${b.name} (${b.prod.during.join(', ')})`));
  if (confounded.length) console.log(`\nA prod release ran during: ${confounded.join('; ')}. Rerun those before calling it.`);
  const prods = new Set([...A, ...B].flatMap((r) => r.benches.map((b) => b.prod.serving.split(' ')[0])));
  if (prods.size > 1) console.log(`\nProd changed between these runs (${[...prods].join(', ')}): the difference may be prod's, not the variant's.`);
}

function cmdDispatch(ref, rest) {
  const inputs = {};
  let repeat = 1, wait = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--repeat') repeat = Number(rest[++i]);
    else if (rest[i] === '--wait') wait = true;
    else { const [k, ...v] = rest[i].split('='); inputs[k] = v.join('='); }
  }
  const ids = [];
  for (let n = 0; n < repeat; n++) {
    const before = new Date(Date.now() - 5_000).toISOString();
    const args = ['-X', 'POST', '-f', `ref=${ref}`, ...Object.entries(inputs).flatMap(([k, v]) => ['-f', `inputs[${k}]=${v}`])];
    gh(`repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, ...args);
    let id;
    for (let t = 0; t < 30 && !id; t++) {
      execFileSync('sleep', ['3']);
      const runs = ghJson(`repos/${REPO}/actions/workflows/${WORKFLOW}/runs?branch=${encodeURIComponent(ref)}&event=workflow_dispatch&created=${encodeURIComponent(">=" + before)}&per_page=10`).workflow_runs;
      id = runs.map((r) => r.id).find((x) => !ids.includes(x));
    }
    if (!id) throw new Error('dispatched, but no new run showed up within 90 s');
    ids.push(id);
    console.log(`run ${id}: https://github.com/${REPO}/actions/runs/${id}`);
    // The suite queues runs one at a time (concurrency group floo-bench), so repeats run back to back.
  }
  if (wait) {
    for (const id of ids) {
      while (ghJson(`repos/${REPO}/actions/runs/${id}`).status !== 'completed') execFileSync('sleep', ['30']);
    }
    cmdReadout(ids);
  }
}

/** Write experiments/baseline.json: each bench's score from the latest of these runs that has one. */
function cmdBaseline(ids) {
  const runs = ids.map(readRun).sort((a, b) => a.created.localeCompare(b.created));
  const base = loadBaseline();
  for (const r of runs) for (const b of r.benches) {
    if (b.score !== null) base.benches[b.name] = { score: Number(b.score.toFixed(2)), p50: b.stats?.p50 ?? null, run: r.id, branch: r.branch, at: r.created };
  }
  base.updated = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  writeFileSync(BASELINE, JSON.stringify(base, null, 2) + '\n');
  const est = rating(Object.fromEntries(Object.entries(base.benches).map(([k, v]) => [k, v.score])), { benches: {} });
  console.log(`baseline: ${Object.keys(base.benches).length} benches, rating ${f1(est.total)}${est.zero.length ? ` (0 for ${est.zero.join(', ')})` : ''}`);
}

/**
 * Prod's side of a run: each bench job's window, and floo's own reader of the hosts' and the API's
 * timing lines for it (scripts/ops/sandbox-timings.py: SANDBOX_CREATE_TIMING per create, SANDBOX_BOOT
 * per machine boot with its phases, SANDBOX_HOST every 10 s per host). With --exec FLOO_CHECKOUT it
 * runs them, which needs gcloud signed in with read access to floo-prod's logs.
 */
function cmdTelemetry(id, rest) {
  const at = rest.indexOf('--exec');
  const floo = at >= 0 ? rest[at + 1] : null;
  const r = readRun(id);
  console.log(`Prod timings for run ${r.id} (${r.branch} @ ${r.sha}), bench by bench.\n`);
  for (const b of r.benches) {
    const args = ['scripts/ops/sandbox-timings.py', '--project', 'floo-prod', '--since', b.window.since, '--until', b.window.until];
    console.log(`#### ${b.name} (job ${b.job}), ${b.window.since} to ${b.window.until}\n`);
    if (!floo) { console.log(`    python3 ${args.join(' ')}\n`); continue; }
    try { console.log('```\n' + execFileSync('python3', args, { cwd: floo, encoding: 'utf8', maxBuffer: 64 << 20 }).trim() + '\n```\n'); }
    catch (e) { console.log(`not read: ${(e.stderr || e.message).toString().trim().split('\n').at(-1)}\n`); }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  const ids = (s) => (s ?? '').split(',').filter(Boolean);
  if (cmd === 'readout' && args.length) cmdReadout(args.flatMap(ids));
  else if (cmd === 'compare' && args.length === 2) cmdCompare(ids(args[0]), ids(args[1]));
  else if (cmd === 'dispatch' && args.length) cmdDispatch(args[0], args.slice(1));
  else if (cmd === 'baseline' && args.length) cmdBaseline(args.flatMap(ids));
  else if (cmd === 'telemetry' && args.length) cmdTelemetry(args[0], args.slice(1));
  else {
    console.error(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(2);
  }
}
