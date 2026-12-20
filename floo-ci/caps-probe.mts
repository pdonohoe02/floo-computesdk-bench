// OS caps probe: runs docker-preflight.sh and the checks behind its warns in a floo sandbox (FLOO_PRESET picks the preset, as the rated run uses docker).
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const probe = readFileSync(new URL('./caps-probe.sh', import.meta.url), 'utf8');
const preflight = readFileSync(new URL('../benchmarks/stealth/sandbox/docker-preflight.sh', import.meta.url), 'utf8');
const sb: any = await floo(opts).sandbox.create({ timeout: 900_000 });
try {
  await sb.filesystem.writeFile('/root/caps-probe.sh', probe);
  await sb.filesystem.writeFile('/root/docker-preflight.sh', preflight);
  const r = await sb.runCommand('bash /root/caps-probe.sh 2>&1', { timeout: 600_000 });
  console.log(`==== ${sb.sandboxId}\n${r.stdout}${r.stderr}`);
} finally {
  await sb.destroy().catch((e: any) => console.log('destroy failed', e));
}
