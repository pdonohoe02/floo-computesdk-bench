// Guest probe: facts and micro-costs inside default-size floo sandboxes, plus fs-io's SQLite suite on /tmp and /dev/shm.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const probe = readFileSync(new URL('./guest-probe.sh', import.meta.url), 'utf8');
const disk = readFileSync(new URL(`./${process.env.DISK_ONLY || 'disk'}-probe.py`, import.meta.url), 'utf8');
const fsio = readFileSync(new URL('../benchmarks/stealth/scripts/fs-io-workload.js', import.meta.url), 'utf8');
const fsioOut = readFileSync(new URL('../benchmarks/stealth/scripts/fs-io-stdout.js', import.meta.url), 'utf8');
// SIZES: comma list of vCPU counts; 1 = floo's default size (no size passed), as fs-io runs.
const sizes = (process.env.SIZES ?? '1,2,8').split(',').map(Number);
const mem: Record<number, number> = { 2: 2048, 4: 4096, 8: 16384 };
for (const [i, cpu] of sizes.entries()) {
  const sb: any = await floo(opts).sandbox.create(cpu === 1 ? { timeout: 900_000 } : { cpu, memoryMiB: mem[cpu], timeout: 900_000 });
  try {
    await sb.filesystem.writeFile('/root/guest-probe.sh', probe);
    await sb.filesystem.writeFile('/root/fs-io-workload.js', fsio);
    await sb.filesystem.writeFile('/root/stdout.js', fsioOut);
    const t0 = Date.now();
    if (process.env.DISK_ONLY) {
      await sb.filesystem.writeFile('/root/disk-probe.py', disk);
      const d = await sb.runCommand('python3 /root/disk-probe.py 2>&1', { timeout: 600_000 });
      console.log(`==== round ${i + 1} cpu=${cpu} ${sb.sandboxId}\n${d.stdout}${d.stderr}`);
      continue;
    }
    const r = await sb.runCommand(`NODE_ONLY=${process.env.NODE_ONLY ?? ''} FSIO=${cpu === 1 ? 1 : 0} bash /root/guest-probe.sh 2>&1`, { timeout: 840_000 });
    console.log(`==== round ${i + 1} cpu=${cpu} ${sb.sandboxId} probe=${Date.now() - t0}ms\n${r.stdout}${r.stderr}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
