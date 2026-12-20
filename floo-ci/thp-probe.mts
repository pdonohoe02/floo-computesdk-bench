// THP A/B inside floo sandboxes: fs-io's large mode (default size) and DAX's build (8 vCPU), each run
// with the guest's transparent_hugepage at never (as floo boots) and at always, alternating.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const fsio = read('../benchmarks/stealth/scripts/fs-io-workload.js');
const fsioOut = read('../benchmarks/stealth/scripts/fs-io-stdout.js');
const dax = read('../benchmarks/scripts/dax-benchmark.sh');
const thp = (m: string) => `echo ${m} > /sys/kernel/mm/transparent_hugepage/enabled; echo ${m} > /sys/kernel/mm/transparent_hugepage/defrag 2>/dev/null; cat /sys/kernel/mm/transparent_hugepage/enabled`;

async function inSandbox(size: any, label: string, body: (sb: any) => Promise<void>) {
  const sb: any = await floo(opts).sandbox.create({ ...size, timeout: 1_800_000 });
  try { await body(sb); } catch (e) { console.log(`${label} failed`, e); } finally { await sb.destroy().catch(() => {}); }
}

await inSandbox({}, 'fsio', async (sb) => {
  await sb.filesystem.writeFile('/root/fs-io-workload.js', fsio);
  await sb.filesystem.writeFile('/root/stdout.js', fsioOut);
  for (const m of ['never', 'always', 'never', 'always']) {
    const r = await sb.runCommand(`${thp(m)} >/dev/null; cd /root && rm -f /tmp/bench.db*; BENCH_SUITE=fs-io BENCH_MODE=large node fs-io-workload.js 2>&1 | tail -1`, { timeout: 300_000 });
    try { const j = JSON.parse(r.stdout); console.log(`FSIO thp=${m} total=${Math.round(j.metric.value)} like=${Math.round(j.meta?.likeQueriesMs ?? j.likeQueriesMs ?? -1)}`); }
    catch { console.log(`FSIO thp=${m} unparsed ${r.stdout.slice(0, 300)} ${r.stderr?.slice(0, 300)}`); }
  }
});
for (const m of ['never', 'always', 'never', 'always']) {
  await inSandbox({ cpu: 8, memoryMiB: 16384 }, `dax ${m}`, async (sb) => {
    await sb.filesystem.writeFile('/root/dax.sh', dax);
    const r = await sb.runCommand(`${thp(m)} >/dev/null; BENCH_PROVIDER=floo bash /root/dax.sh 2>&1 | grep -E 'BENCH_PHASE|BENCH_ERROR'`, { timeout: 600_000 });
    console.log(`DAX thp=${m} ${r.stdout.replace(/BENCH_PHASE\t/g, '').replace(/\t/g, '=').replace(/\n/g, ' ')}`);
  });
}
