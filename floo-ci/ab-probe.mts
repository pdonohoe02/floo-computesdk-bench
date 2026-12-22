// A/B of two floo-sandbox builds on one runner and one sandbox: writeText then readText of the
// fs-api bench's 128 MiB and 64 MiB content (base64), alternating builds, 5 rounds.
import { randomBytes } from 'node:crypto';
import { FlooClient as New } from 'floo-sandbox';
import { FlooClient as Old } from 'floo-sandbox-old';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const made: any = await floo(opts).sandbox.create({});
const id = made.sandboxId ?? made.getInstance?.()?.sandboxId ?? made.instance?.sandboxId;
if (typeof id !== 'string') throw new Error(`no sandbox id: ${Object.keys(made)}`);
const clients: Record<string, any> = {
  new: await new New(opts).sandboxes.fromId(id),
  old: await new Old(opts).sandboxes.fromId(id),
};
const ms = (t: number) => Math.round(performance.now() - t);
try {
  for (const mib of [128, 64]) {
    const content = randomBytes(mib << 20).toString('base64');
    const seen: Record<string, number[][]> = { new: [], old: [] };
    for (let round = 0; round < 5; round++) {
      for (const which of round % 2 ? ['old', 'new'] : ['new', 'old']) {
        const fs = clients[which].filesystem;
        const path = `/root/ab-${which}-${mib}.txt`;
        let t = performance.now(); await fs.writeText(content, path); const w = ms(t);
        t = performance.now(); const back = await fs.readText(path); const r = ms(t);
        if (back !== content) throw new Error(`${which} read back other content`);
        await fs.remove(path);
        seen[which].push([w, r]);
        console.log(`AB ${mib}MiB round=${round} ${which} write=${w} read=${r}`);
      }
    }
    const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    for (const which of ['old', 'new']) console.log(`AB-SUMMARY ${mib}MiB ${which} write_p50=${med(seen[which].map((x) => x[0]))} read_p50=${med(seen[which].map((x) => x[1]))}`);
  }
} finally {
  await made.destroy?.().catch?.(() => {});
  await clients.new.terminate?.().catch?.(() => {});
}
