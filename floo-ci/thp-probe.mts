// THP probe: the guest's transparent huge pages off (floo's default today) against on, in fresh
// prod sandboxes, alternating so host load lands on both. ROUNDS: kind:thp pairs, e.g. small:never.
import { readFileSync } from 'node:fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const file = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const probe = file('./thp-probe.sh');
const rounds = (process.env.ROUNDS ?? '').split(',').filter(Boolean);
for (const [i, round] of rounds.entries()) {
  const [kind, thp] = round.split(':');
  const t0 = Date.now();
  const sb: any = await floo(opts).sandbox.create((kind === 'dax' || kind.endsWith('8')) ? { cpu: 8, memoryMiB: 16384, timeout: 900_000 } : kind.endsWith('2') ? { cpu: 2, memoryMiB: 2048, timeout: 900_000 } : { timeout: 900_000 });
  try {
    await sb.filesystem.writeFile('/root/thp-probe.sh', probe);
    if (kind === 'dax') await sb.filesystem.writeFile('/root/dax-benchmark.sh', file('../benchmarks/scripts/dax-benchmark.sh'));
    else {
      await sb.filesystem.writeFile('/root/fs-io-workload.js', file('../benchmarks/stealth/scripts/fs-io-workload.js'));
      await sb.filesystem.writeFile('/root/stdout.js', file('../benchmarks/stealth/scripts/fs-io-stdout.js'));
    }
    const r = await sb.runCommand(`PERF=${process.env.PERF ?? ""} bash /root/thp-probe.sh ${thp} ${kind} 2>&1`, { timeout: 840_000 });
    console.log(`==== round ${i + 1} ${kind} thp=${thp} ${sb.sandboxId} probe=${Date.now() - t0}ms\n${r.stdout}${r.stderr}`);
  } catch (e) {
    console.log(`==== round ${i + 1} ${kind} thp=${thp} failed: ${e}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
