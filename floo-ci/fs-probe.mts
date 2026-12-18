// FS API upload throughput on several connections: 4 MiB single-call writes, N at once (what parallel upload parts look like).
import { randomBytes } from 'node:crypto';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const sb: any = await floo(opts).sandbox.create({});
try {
  const fs = sb.filesystem;
  await fs.writeFile('/root/w', 'x');
  const part = randomBytes(3 << 20).toString('base64'); // 4 MiB of base64, one call
  const big = randomBytes(128 << 20).toString('base64');
  for (let round = 0; round < 2; round++) {
    for (const atOnce of [1, 4, 8]) {
      const t = performance.now(); let next = 0;
      await Promise.all(Array.from({ length: atOnce }, async () => { for (let i = next++; i < 41; i = next++) await fs.writeFile(`/root/p${i}`, part); }));
      const ms = Math.round(performance.now() - t);
      console.log(`RESULT round${round} 41x4MiB atOnce=${atOnce}: ${ms}ms = ${Math.round(41 * 4 * 1.048576 / (ms / 1000))} MB/s`);
    }
    const t = performance.now(); await fs.writeFile('/root/big', big); const w = Math.round(performance.now() - t);
    console.log(`RESULT round${round} one 171MB write (0.7.1, parts in order on one connection): ${w}ms = ${Math.round(171 / (w / 1000))} MB/s`);
  }
} finally {
  await sb.destroy().catch((e: any) => console.log('destroy failed', e));
}
