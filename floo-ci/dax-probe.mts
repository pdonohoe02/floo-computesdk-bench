// DAX probe: the DAX build in fresh xlarge sandboxes one after another, as the bench runs it,
// with CPU, steal and memory sampled inside, and in some rounds a first-touch test first.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const probe = readFileSync(new URL('./dax-probe.sh', import.meta.url), 'utf8');
const dax = readFileSync(new URL('../benchmarks/scripts/dax-benchmark.sh', import.meta.url), 'utf8');
const rounds = (process.env.ROUNDS ?? 'tmp,disk').split(',');
for (const [i, where] of rounds.entries()) {
  const root = where === 'disk' ? '/root/opencode-provider-benchmark' : '/tmp/opencode-provider-benchmark';
  const t0 = Date.now();
  const sb: any = await floo(opts).sandbox.create({ cpu: 8, memoryMiB: 16384, timeout: 900_000 });
  const created = Date.now();
  try {
    await sb.filesystem.writeFile('/root/dax-probe.sh', probe);
    await sb.filesystem.writeFile('/root/dax-benchmark.sh', dax);
    const first = Date.now();
    await sb.runCommand('true');
    const booted = Date.now();
    const r = await sb.runCommand(`TMP_ON_DISK=${process.env.TMP_ON_DISK ?? ''} MGLRU=${process.env.MGLRU ?? ''} bash /root/dax-probe.sh 0 ${root} 2>&1`);
    console.log(`==== round ${i + 1} root=${root} ${sb.sandboxId} create=${created - t0}ms first_cmd=${booted - first}ms probe=${Date.now() - booted}ms\n${r.stdout}${r.stderr}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
