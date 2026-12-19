// Guest probe: facts and micro-costs inside default-size floo sandboxes, plus fs-io's SQLite suite on /tmp and /dev/shm.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const probe = readFileSync(new URL('./guest-probe.sh', import.meta.url), 'utf8');
const fsio = readFileSync(new URL('../benchmarks/stealth/scripts/fs-io-workload.js', import.meta.url), 'utf8');
const rounds = Number(process.env.ROUNDS ?? 2);
for (let i = 0; i < rounds; i++) {
  const sb: any = await floo(opts).sandbox.create({ timeout: 900_000 });
  try {
    await sb.filesystem.writeFile('/root/guest-probe.sh', probe);
    await sb.filesystem.writeFile('/root/fs-io-workload.js', fsio);
    const t0 = Date.now();
    const r = await sb.runCommand('bash /root/guest-probe.sh 2>&1', { timeout: 840_000 });
    console.log(`==== round ${i + 1} ${sb.sandboxId} probe=${Date.now() - t0}ms\n${r.stdout}${r.stderr}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
