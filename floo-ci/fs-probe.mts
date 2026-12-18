// Creates default floo sandboxes the way the fs benches do and runs the fs-io workload cold,
// and after the guest's memory was touched once, to price the first touch.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const dir = new URL('../benchmarks/stealth/scripts/', import.meta.url);
const workload = Buffer.from(readFileSync(new URL('fs-io-workload.js', dir))).toString('base64');
const stdout = Buffer.from(readFileSync(new URL('fs-io-stdout.js', dir))).toString('base64');
const pick = (s: string) => { const m = s.match(/"totalMs":([\d.]+)/); const l = s.match(/"likeQueriesMs":([\d.]+)/); return `totalMs=${m ? Math.round(+m[1]) : '?'} likeMs=${l ? Math.round(+l[1]) : '?'}`; };
for (const mode of ['default', 'fsync', 'large']) {
  for (const pre of [false, true, false, true]) {
    const compute = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
    const sb: any = await compute.sandbox.create({});
    try {
      await sb.runCommand(`mkdir -p /tmp/bench && echo ${stdout} | base64 -d > /tmp/bench/stdout.js && echo ${workload} | base64 -d > /tmp/bench/fs-io-workload.js`);
      if (pre) await sb.runCommand(`node -e 'Buffer.alloc(380<<20, 1)'`);
      const t0 = performance.now();
      const r = await sb.runCommand(`BENCH_SUITE=fs-io BENCH_MODE=${mode} node /tmp/bench/fs-io-workload.js`, { timeout: 600_000 });
      console.log(`${mode} ${pre ? 'pretouched' : 'cold      '} ${sb.sandboxId} wall=${Math.round(performance.now() - t0)} ${pick(r.stdout ?? '')}`);
    } finally {
      await sb.destroy().catch((e: any) => console.log('destroy failed', e));
    }
  }
}
