// Default sandboxes and idle CPU: what one gets with 1, 2 and 4 workers, what a neighbour keeps beside
// a busy one, and how fast ten at once start. Prints numbers only.
import { FlooClient } from 'floo-sandbox';

const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('idle-cpu-check', { createIfMissing: true });
const image = client.images.fromRegistry('node:22');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const live = new Set();

async function ran(sb, cmd) {
  const p = await sb.exec(['sh', '-c', cmd]);
  const [out, code] = await Promise.all([p.stdout.readText(), p.wait()]);
  if (code !== 0) throw new Error(`exit ${code}: ${(await p.stderr.readText()).slice(-200)}`);
  return out.trim();
}
async function made() {
  const t = performance.now();
  const sb = await client.sandboxes.create(app, image, { timeoutMs: 600_000 });
  live.add(sb);
  const up = performance.now();
  const cores = await ran(sb, 'nproc');
  return { sb, create: Math.round(up - t), first: Math.round(performance.now() - up), cores };
}
// `n` workers each hash `mib` MiB, timed inside the sandbox: MiB/s of all.
async function rate(sb, n, mib = 512) {
  const ms = await ran(sb, `s=$(date +%s%N); for i in $(seq ${n}); do (head -c ${mib}M /dev/zero | openssl dgst -sha256 >/dev/null) & done; wait; e=$(date +%s%N); echo $(( (e-s)/1000000 ))`);
  return Math.round((n * mib * 1000) / Number(ms));
}
async function end(sb) { live.delete(sb); await sb.terminate(); }

try {
  for (let i = 0; i < 3; i++) {
    const { sb, ...said } = await made();
    await sleep(5000);
    const rates = [];
    for (const n of [1, 2, 4]) { rates.push(await rate(sb, n)); await sleep(4000); }
    console.log(JSON.stringify({ ...said, mibPerSecond1_2_4: rates }));
    await end(sb);
  }
  const [a, ...others] = await Promise.all([1, 2, 3, 4, 5].map(made));
  await sleep(5000);
  const three = async () => [await rate(a.sb, 1, 2048), await rate(a.sb, 1, 2048), await rate(a.sb, 1, 2048)];
  console.log('neighbour alone', JSON.stringify(await three()));
  const busy = Promise.all(others.map((o) => rate(o.sb, 4, 6144)));
  await sleep(1000);
  console.log('neighbour beside 4 busy sandboxes of 4 workers', JSON.stringify(await three()));
  console.log('each busy sandbox', JSON.stringify(await busy));
  await Promise.all([a, ...others].map((o) => end(o.sb)));
  await sleep(5000);
  const ten = await Promise.all(Array.from({ length: 10 }, made));
  console.log('ten at once: create', JSON.stringify(ten.map((x) => x.create).sort((x, y) => x - y)), 'first command', JSON.stringify(ten.map((x) => x.first).sort((x, y) => x - y)), 'cores', [...new Set(ten.map((x) => x.cores))].join());
} finally {
  await Promise.allSettled([...live].map(end));
}
