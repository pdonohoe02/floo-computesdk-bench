// Scan probe: what an fs-io LIKE scan's time is made of, inside default-size floo sandboxes.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
for (let round = 1; round <= Number(process.env.ROUNDS ?? 2); round++) {
  const sb: any = await floo(opts).sandbox.create({ timeout: 900_000 });
  try {
    for (const name of ['scan-probe.sh', 'scan-micro.c', 'scan-like.js']) await sb.filesystem.writeFile(`/root/${name}`, read(name));
    await sb.filesystem.writeFile('/root/fs-io-workload.js', read('../benchmarks/stealth/scripts/fs-io-workload.js'));
    await sb.filesystem.writeFile('/root/stdout.js', read('../benchmarks/stealth/scripts/fs-io-stdout.js'));
    const r = await sb.runCommand('bash /root/scan-probe.sh 2>&1', { timeout: 840_000 });
    console.log(`==== round ${round} ${sb.sandboxId}\n${r.stdout}${r.stderr}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
