// FS API: is a big transfer bound by one connection (TCP window x RTT) or by the host?
// 4 files of 43 MB (base64 of 32 MiB): one after another on one client, then all at once on 4 clients.
import { randomBytes } from 'node:crypto';
import { FlooClient } from 'floo-sandbox';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const files = [0, 1, 2, 3].map(() => randomBytes(32 << 20).toString('base64'));
const ms = async (f: () => Promise<any>) => { const t = performance.now(); await f(); return Math.round(performance.now() - t); };
for (const round of [1, 2]) {
  const sb: any = await floo(opts).sandbox.create({});
  try {
    const id = sb.sandboxId;
    const handles = await Promise.all([0, 1, 2, 3].map(async () => (new FlooClient(opts) as any).sandboxes.fromId(id)));
    const one = handles[0];
    const home = (await sb.runCommand('pwd')).stdout.trim();
    const p = (i: number, tag: string) => `${home}/${tag}${i}.b64`;
    await one.filesystem.writeText('warm', p(9, 'w')); await handles.forEach(async (h: any) => h.filesystem.readText(p(9, 'w')));
    await Promise.all(handles.map((h: any) => h.filesystem.readText(p(9, 'w'))));
    const seqW = await ms(async () => { for (const i of [0, 1, 2, 3]) await one.filesystem.writeText(files[i], p(i, 's')); });
    const parW = await ms(() => Promise.all(handles.map((h: any, i: number) => h.filesystem.writeText(files[i], p(i, 'p')))));
    const seqR = await ms(async () => { for (const i of [0, 1, 2, 3]) await one.filesystem.readText(p(i, 's')); });
    const parR = await ms(() => Promise.all(handles.map((h: any, i: number) => h.filesystem.readText(p(i, 'p')))));
    const parR1 = await ms(() => Promise.all([0, 1, 2, 3].map((i) => one.filesystem.readText(p(i, 's')))));
    console.log(`RESULT round${round} ${id}: 4x43MB write: one client in turn ${seqW} ms, 4 clients at once ${parW} ms | read: one client in turn ${seqR} ms, 4 clients at once ${parR} ms, one client 4 at once ${parR1} ms`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
