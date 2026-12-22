// Scan probe: what an fs-io LIKE scan's time is made of, inside default-size floo sandboxes.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
// SIZES: vCPU counts, one sandbox each, in order; 1 passes no size, as fs-io does.
const memoryMiB: Record<number, number> = { 2: 2048, 4: 4096, 8: 16384 };
const script = process.env.SCRIPT ?? 'scan-probe.sh';
for (const [round, cpu] of (process.env.SIZES ?? '1,1').split(',').map(Number).entries()) {
  const sb: any = await floo(opts).sandbox.create({ timeout: 900_000, ...(cpu > 1 ? { cpu, memoryMiB: memoryMiB[cpu] } : {}) });
  try {
    for (const name of [script, 'scan-micro.c', 'scan-like.js']) await sb.filesystem.writeFile(`/root/${name}`, read(name));
    await sb.filesystem.writeFile('/root/fs-io-workload.js', read('../benchmarks/stealth/scripts/fs-io-workload.js'));
    await sb.filesystem.writeFile('/root/stdout.js', read('../benchmarks/stealth/scripts/fs-io-stdout.js'));
    // BUILDS: a directory of scan-build.sh's programs, carried as base64.
    for (const b of process.env.BUILDS ? ['node', 'o2', 'pgo'] : []) {
      await sb.filesystem.writeFile(`/root/${b}.b64`, readFileSync(`${process.env.BUILDS}/${b}`).toString('base64'));
      await sb.runCommand(`base64 -d /root/${b}.b64 > /root/bin-${b}`);
    }
    const r = await sb.runCommand(`bash /root/${script} 2>&1`, { timeout: 840_000 });
    console.log(`==== round ${round + 1} cpu=${cpu} ${sb.sandboxId}\n${r.stdout}${r.stderr}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
