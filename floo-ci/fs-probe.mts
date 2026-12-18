// FS API write split (floo-sandbox 0.7.1): when does the guest start receiving the file's bytes?
import { randomBytes } from 'node:crypto';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const sampler = `nohup sh -c 'while :; do echo "$(date +%s%N) $(grep eth0 /proc/net/dev)"; sleep 0.05; done' > /tmp/samp.log 2>&1 &`;
const sb: any = await floo(opts).sandbox.create({});
try {
  const fs = sb.filesystem;
  await fs.writeFile('/root/w', 'x');
  await sb.runCommand(sampler);
  const content = randomBytes(128 << 20).toString('base64');
  const marks: string[] = [];
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now(); await fs.writeFile(`/root/f${i}`, content); const t1 = Date.now();
    await fs.readFile(`/root/f${i}`); const t2 = Date.now();
    marks.push(`run${i} w0=${t0} w1=${t1} r1=${t2}`);
    console.log(`RESULT run${i}: write=${t1 - t0}ms read=${t2 - t1}ms`);
  }
  await sb.runCommand(`pkill -f samp.log; true`);
  const lines = (await sb.runCommand(`cat /tmp/samp.log`)).stdout.trim().split('\n').map((l: string) => l.trim().split(/\s+/));
  let prev: string[] | null = null; const rx: string[] = [];
  for (const b of lines) { if (prev) { const d = Number(b[2]) - Number(prev[2]); if (d > 1e6) rx.push(`${Math.round(Number(b[0]) / 1e6)}:${Math.round(d / 1e5) / 10}`); } prev = b; }
  console.log('MARKS', marks.join(' | '));
  console.log('RX(ms:MB, >1MB only)', rx.join(' '));
} finally {
  await sb.destroy().catch((e: any) => console.log('destroy failed', e));
}
