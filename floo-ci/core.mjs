// How fast one CPU of each of six sandboxes hashes, in MB/s: the hosts' speed beside a score.
import { FlooClient } from 'floo-sandbox';

const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('idle-cpu-check', { createIfMissing: true });
const image = client.images.fromRegistry('node:22');
for (let i = 0; i < 6; i++) {
  const sb = await client.sandboxes.create(app, image, { timeoutMs: 120_000 });
  try {
    const p = await sb.exec(['sh', '-c', 'head -c 256M /dev/zero > /dev/shm/f; nproc; for i in 1 2 3; do s=$(date +%s%N); openssl dgst -sha256 /dev/shm/f >/dev/null; e=$(date +%s%N); echo $(( 268435456000 / (e-s) )); done']);
    const [out] = await Promise.all([p.stdout.readText(), p.wait()]);
    console.log('cpus, MB/s:', out.trim().split('\n').join(' '));
  } finally {
    await sb.terminate();
  }
}
