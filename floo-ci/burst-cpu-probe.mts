// cpu-burst's own workload at floo's default size and at 2 and 4 vCPUs, its provisioned CPU held at 1
// as the bench holds it: the headroom a default sandbox with more vCPUs (same request) would score.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';
import { cpuBurstScore, SUITE_CONFIG } from '../benchmarks/stealth/sandbox/sandbox-cpu-burst.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const work = readFileSync(new URL('../benchmarks/stealth/scripts/cpu-burst-workload.js', import.meta.url), 'utf8');
const out = readFileSync(new URL('../benchmarks/stealth/scripts/cpu-burst-stdout.js', import.meta.url), 'utf8');
const sizes: [string, any][] = [['1', {}], ['2', { cpu: 2, memoryMiB: 2048 }], ['4', { cpu: 4, memoryMiB: 4096 }]];
for (const [name, size] of sizes) {
  const sb: any = await floo(opts).sandbox.create({ ...size, timeout: 600_000 });
  try {
    await sb.filesystem.writeFile('/tmp/bench/cpu-burst-workload.js', work);
    await sb.filesystem.writeFile('/tmp/bench/cpu-burst-stdout.js', out);
    for (let i = 0; i < 3; i++) {
      const r = await sb.runCommand('cd /tmp/bench && BENCH_SUITE=cpu-burst CPU_BURST_PROVISIONED_CPU=1 CPU_BURST_PROVISIONED_MEMORY_MB=2048 node cpu-burst-workload.js 2>&1 | tail -1', { timeout: 120_000 });
      try {
        const j = JSON.parse(r.stdout); const m = j.meta ?? j; const h = j.metric?.value ?? m.burstHeadroom;
        console.log(`BURSTCPU vcpus=${name} headroom=${h?.toFixed(2)} eff=${m.effectiveCores?.toFixed?.(2)} baselineMs=${m.baselineMs} score=${cpuBurstScore(h, SUITE_CONFIG).toFixed(1)}`);
      } catch { console.log(`BURSTCPU vcpus=${name} unparsed ${r.stdout.slice(0, 400)}`); }
    }
  } finally { await sb.destroy().catch(() => {}); }
}
