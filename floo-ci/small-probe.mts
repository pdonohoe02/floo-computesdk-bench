// Small-file probe: time a small-file op's parts in default floo sandboxes (floo-ci/small-probe.sh).
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const probe = readFileSync(new URL('./small-probe.sh', import.meta.url), 'utf8');
for (let i = 0; i < 2; i++) {
  const sb: any = await floo(opts).sandbox.create({ timeout: 600_000 });
  try {
    await sb.filesystem.writeFile('/root/small-probe.sh', probe);
    const r = await sb.runCommand('bash /root/small-probe.sh 2>&1', { timeout: 540_000 });
    console.log(`==== round ${i + 1} ${sb.sandboxId}\n${r.stdout}${r.stderr}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
