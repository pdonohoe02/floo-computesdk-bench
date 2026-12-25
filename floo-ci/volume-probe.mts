// Volume probe: what each part of the volumes bench costs, inside default-size floo sandboxes on one throwaway volume.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const compute: any = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const probe = readFileSync(new URL('./volume-probe.py', import.meta.url), 'utf8');
const name = `probe-vol-${Date.now().toString(36)}`;
const mountPath = '/mnt/bench-volume';
const volume = await compute.volume.create({ name });
const ms = async <T,>(f: () => Promise<T>): Promise<[number, T]> => { const s = performance.now(); const r = await f(); return [Math.round(performance.now() - s), r]; };
try {
  for (const steps of (process.env.STEPS ?? 'facts+starts,writes,fill,bench,parallel,ranges,bench').split(',')) {
    const [created, sb] = await ms<any>(() => compute.sandbox.create({ timeout: 600_000, volumes: [{ volume, mountPath }] }));
    try {
      const [first] = await ms(() => sb.runCommand('true'));
      console.log(`==== ${steps} create=${created}ms first command=${first}ms`);
      await sb.filesystem.writeFile('/root/probe.py', probe);
      for (const step of steps.split('+')) {
        const r: any = await sb.runCommand(`python3 /root/probe.py ${mountPath} ${step} 2>&1`, { timeout: 300_000 });
        console.log(r.stdout);
      }
    } finally {
      const [ended] = await ms(() => sb.destroy().catch((e: any) => console.log('destroy failed', String(e))));
      console.log(`end=${ended}ms`);
    }
  }
} finally {
  await compute.volume.delete(volume.id ?? name).catch((e: any) => console.log('volume delete failed', String(e)));
}
