// Creates default floo sandboxes the way the fs benches do and runs fs-probe.sh in each.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const script = readFileSync(new URL('./fs-probe.sh', import.meta.url), 'utf8');
const variants: [string, any, any][] = [
  ['cold A', {}, {}], ['pretouched A', {}, {}],
  ['cold B', {}, {}], ['pretouched B', {}, {}],
  ['cold C', {}, {}], ['pretouched C', {}, {}],
];
for (const [name, cfg, opts] of variants) {
  const compute = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID, ...cfg });
  const t0 = performance.now();
  const sb: any = await compute.sandbox.create(opts);
  console.log(`\n######## ${name}: ${sb.sandboxId} created in ${Math.round(performance.now() - t0)} ms`);
  try {
    const b64 = Buffer.from(script).toString('base64');
    const r = await sb.runCommand(`echo ${b64} | base64 -d > /tmp/fs-probe.sh && PRETOUCH=${name.startsWith('pretouched') ? 1 : 0} bash /tmp/fs-probe.sh 2>&1`, { timeout: 600_000 });
    console.log(r.stdout);
    if (r.stderr) console.log('STDERR', r.stderr.slice(-3000));
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
