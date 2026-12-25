// Times the DAX build's steps inside floo sandboxes, and its type check under one guest setting at a time.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const probe = readFileSync(new URL('./dax-probe.sh', import.meta.url), 'utf8');
const bench = readFileSync(new URL('../benchmarks/scripts/dax-benchmark.sh', import.meta.url), 'utf8');
for (const plan of (process.env.PLANS ?? 'main').split(',')) {
  const sb: any = await floo(opts).sandbox.create({ cpu: plan === 'cpu0' ? 2 : 8, memoryMiB: plan === 'cpu0' ? 2048 : 16384, timeout: 900_000 });
  try {
    await sb.filesystem.writeFile('/tmp/dax-probe.sh', probe);
    await sb.filesystem.writeFile('/tmp/dax-benchmark.sh', bench);
    const r = await sb.runCommand(`PLAN=${plan} bash /tmp/dax-probe.sh 2>&1`, { timeout: 840_000 });
    console.log(`==== plan=${plan} ${sb.sandboxId} exit=${r.exitCode}\n${r.stdout}${r.stderr}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
