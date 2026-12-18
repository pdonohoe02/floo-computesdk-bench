// FS API: where a big file's time goes. tmpfs (/dev/shm) vs disk, cold vs touched memory.
import { randomBytes } from 'node:crypto';
import { floo } from '../benchmarks/src/floo.ts';

const content = randomBytes(128 << 20).toString('base64'); // the bench's 128m file: ~171 MB of base64
const small = randomBytes(16 << 20).toString('base64');
const ms = async (f: () => Promise<any>) => { const t = performance.now(); await f(); return Math.round(performance.now() - t); };
for (const round of [1, 2]) {
  const compute = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
  const sb: any = await compute.sandbox.create({});
  try {
    const fs = sb.filesystem;
    const home = (await sb.runCommand('pwd')).stdout.trim();
    const out: string[] = [];
    out.push(`cold disk write128=${await ms(() => fs.writeFile(`${home}/c.b64`, content))}`);
    out.push(`read128=${await ms(() => fs.readFile(`${home}/c.b64`))}`);
    await sb.runCommand(`rm -f ${home}/c.b64; sync; node -e 'Buffer.alloc(380<<20,1)'`);
    for (const i of [1, 2]) {
      out.push(`| shm write128=${await ms(() => fs.writeFile(`/dev/shm/a${i}.b64`, content))} read128=${await ms(() => fs.readFile(`/dev/shm/a${i}.b64`))}`);
      await sb.runCommand(`rm -f /dev/shm/a${i}.b64`);
      out.push(`disk write128=${await ms(() => fs.writeFile(`${home}/d${i}.b64`, content))} read128=${await ms(() => fs.readFile(`${home}/d${i}.b64`))}`);
      await sb.runCommand(`rm -f ${home}/d${i}.b64; sync`);
    }
    out.push(`| write16=${await ms(() => fs.writeFile(`${home}/s.b64`, small))} read16=${await ms(() => fs.readFile(`${home}/s.b64`))}`);
    out.push(`| in-guest cat 171MB from cache: ${(await sb.runCommand(`head -c 179000000 /dev/urandom > ${home}/g; s=$(date +%s%N); cat ${home}/g >/dev/null; echo $(( ($(date +%s%N)-s)/1000000 ))`)).stdout.trim()}ms`);
    console.log(`RESULT round${round} ${sb.sandboxId}: ${out.join(' ')}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
