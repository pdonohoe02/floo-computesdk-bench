// Volumes: what each place a volume could live would score (floo-ci/vol-probe.sh), on prod.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const compute: any = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const script = readFileSync(new URL('./vol-probe.sh', import.meta.url), 'utf8');
const volume = await compute.volume.create({ name: `vol-probe-${Date.now().toString(36)}` });
try {
  for (const round of [1, 2]) {
    const sb: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: '/mnt/bench-volume' }] });
    console.log(`round ${round} sandbox ${sb.sandboxId}`);
    try {
      const r = await sb.runCommand(script, { timeout: 900_000 });
      console.log(r.stdout); console.log(r.stderr);
    } finally {
      await sb.destroy().catch((e: any) => console.log('destroy failed', e));
    }
  }
} finally {
  await compute.volume.delete(volume.id ?? volume.name).catch((e: any) => console.log('volume delete failed', e));
}
