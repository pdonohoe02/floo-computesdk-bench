// FS API with floo-sandbox 0.7.1 (pipelined upload parts, reads 4 at once) vs 0.6.1's one part per round trip.
import { randomBytes } from 'node:crypto';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const ms = async (f: () => Promise<any>) => { const t = performance.now(); await f(); return Math.round(performance.now() - t); };
const sb: any = await floo(opts).sandbox.create({});
try {
  const fs = sb.filesystem;
  await fs.writeFile('/root/w', 'x');
  for (const mb of [1, 16, 64, 128]) {
    const content = randomBytes(mb << 20).toString('base64');
    for (let i = 0; i < 3; i++) {
      const w = await ms(() => fs.writeFile(`/root/f${mb}`, content));
      const r = await ms(() => fs.readFile(`/root/f${mb}`));
      console.log(`RESULT ${mb}m run${i}: write=${w}ms read=${r}ms`);
    }
  }
} finally {
  await sb.destroy().catch((e: any) => console.log('destroy failed', e));
}
