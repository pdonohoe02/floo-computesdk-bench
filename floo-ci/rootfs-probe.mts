// Rootfs probe: run rootfs-probe.sh in a fresh default sandbox (twice) and a 2048 MiB one.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const script = readFileSync(new URL('./rootfs-probe.sh', import.meta.url), 'utf8');
const runs: [string, any][] = [['default-a', {}], ['default-b', {}], ['mem2048', { memoryMiB: 2048 }]];
await Promise.all(runs.map(async ([name, o]) => {
  const sb: any = await floo(opts).sandbox.create(o);
  try {
    await sb.filesystem.writeFile('/root/probe.sh', script);
    const r = await sb.runCommand('bash /root/probe.sh 2>&1');
    console.log(`==== ${name} ${sb.sandboxId}\n${r.stdout}${r.stderr}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}));
