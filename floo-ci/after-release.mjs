// A few sandboxes after a release: the kernel each runs, its files after a pause, and how fast it starts.
import { FlooClient } from 'floo-sandbox';

const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('after-release-check', { createIfMissing: true });
const image = client.images.fromRegistry('node:22');
async function ran(sb, cmd) {
  const p = await sb.exec(['sh', '-c', cmd]);
  const [out, code] = await Promise.all([p.stdout.readText(), p.wait()]);
  if (code !== 0) throw new Error(`exit ${code}: ${(await p.stderr.readText()).slice(-200)}`);
  return out.trim();
}
for (let i = 0; i < 14; i++) {
  const t = performance.now();
  const sb = await client.sandboxes.create(app, image, { timeoutMs: 300_000 });
  const up = performance.now();
  try {
    const kernel = await ran(sb, 'uname -rv');
    const first = performance.now();
    await ran(sb, 'head -c 30000000 /dev/urandom > /root/f; sha256sum /root/f > /root/s; sync; sha256sum -c /root/s; getent hosts github.com >/dev/null');
    console.log(new Date().toISOString().slice(11, 23), sb.sandboxId, JSON.stringify({ create: Math.round(up - t), first: Math.round(first - up), kernel, all: Math.round(performance.now() - t) }));
  } finally {
    await sb.terminate();
    await new Promise((done) => setTimeout(done, 2500));
  }
}
