// usage: tsx floo-ci/score.mts BENCHFILE LOGFILE — score a bench locally from its runner log, as the runner would on ingest.
(globalThis as any).__BENCH_VERSION__ = "local";
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const { score, scoringConfigToSpec, lowerIsBetter, higherIsBetter } = await import(new URL('../packages/benchsdk-runner/src/index.ts', import.meta.url).href);
const [bench, log] = process.argv.slice(2);
const mod: any = await import(pathToFileURL(bench).href);
const config = mod.config;
const records: any[] = [];
for (const line of readFileSync(log, 'utf8').split('\n')) {
  const m = line.match(/\[floo\] Task (\d+)\/\d+: (success|FAILED)(?: — (\S+))?\s*(\{.*\})?/);
  if (!m) continue;
  const data = m[4] ? JSON.parse(m[4]) : {};
  records.push({ taskIndex: Number(m[1]) - 1, status: m[2] === 'success' ? 'success' : 'error', errorCode: m[3] ?? null, latencyMs: data.latencyMs ?? data.ttiMs, data });
}
const spec = config.onScore ? await config.onScore(lowerIsBetter, higherIsBetter) : scoringConfigToSpec(config.scoring, config.dimensions, config.display);
const out = score({ runId: 'local', dashboardUrl: '', participants: [{ participant: 'floo', records }], config: {} as any }, spec, config.display?.metrics);
for (const r of out as any[]) console.log(JSON.stringify({ group: r.dimensions?.[spec.groupBy as string] ?? r.group ?? 'all', compositeScore: r.compositeScore, successRate: r.successRate, n: records.length }));
