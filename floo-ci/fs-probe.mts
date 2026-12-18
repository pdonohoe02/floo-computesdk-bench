// First touch of a fresh sandbox's memory: default (file-mapped) vs 4 vCPU (THP + uffd handler).
import { floo } from '../benchmarks/src/floo.ts';

const variants: [string, any][] = [
  ['default', {}], ['4x4096', { cpu: 4, memoryMiB: 4096 }],
  ['default', {}], ['4x4096', { cpu: 4, memoryMiB: 4096 }],
  ['default', {}], ['4x4096', { cpu: 4, memoryMiB: 4096 }],
];
const timed = async (sb: any, cmd: string) => { const t0 = performance.now(); const r = await sb.runCommand(cmd); return `${Math.round(performance.now() - t0)}ms${r.exitCode ? ' exit=' + r.exitCode : ''}`; };
for (const [name, opts] of variants) {
  const compute = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
  const sb: any = await compute.sandbox.create(opts);
  try {
    const inner = `s=$(date +%s%N); node -e 'Buffer.alloc(350<<20, 1)'; echo $(( ($(date +%s%N)-s)/1000000 ))`;
    const v1 = await timed(sb, 'node -v'); const v2 = await timed(sb, 'node -v');
    const a1 = (await sb.runCommand(inner)).stdout.trim(); const a2 = (await sb.runCommand(inner)).stdout.trim();
    const info = (await sb.runCommand(`echo $(nproc) vCPU $(free -m | awk '/Mem:/{print $2}') MiB`)).stdout.trim();
    console.log(`RESULT ${name.padEnd(8)} ${sb.sandboxId} (${info}) node -v first=${v1} second=${v2} | alloc 350MiB in-guest first=${a1}ms second=${a2}ms`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
