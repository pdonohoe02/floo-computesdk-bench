// Where a start's time goes: 5 default sandboxes one after another, then 4 bursts of 30.
// Prints the create and the first command of each apart. N sets a burst's size, 30 at most.
// SDK names the module to time, ROW how many go one after another first (0: none).
const { FlooClient } = await import(process.env.SDK ?? 'floo-sandbox');
const rows = Number(process.env.ROW ?? 9);
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('burst-split-check', { createIfMissing: true });
const image = client.images.fromRegistry('node:22');
const n = Math.min(30, Number(process.env.N ?? 30));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const live = new Set();
async function one() {
  const began = performance.now();
  const sb = await client.sandboxes.create(app, image, { timeoutMs: 120_000 });
  live.add(sb);
  const made = performance.now();
  const p = await sb.exec(['sh', '-c', 'node -v']);
  const [, code] = await Promise.all([p.stdout.readText(), p.wait()]);
  if (code !== 0) throw new Error(`exit ${code}`);
  return { sb, create: made - began, first: performance.now() - made };
}
const q = (values, p) => { const v = [...values].sort((a, b) => a - b); return Math.round(v[Math.min(v.length - 1, Math.floor(v.length * p))]); };
const said = (what, got) => {
  for (const [name, of] of [['create', (x) => x.create], ['first command', (x) => x.first], ['both', (x) => x.create + x.first]]) {
    const v = got.map(of);
    console.log(`${what} ${name}: p0 ${q(v, 0)} p50 ${q(v, 0.5)} p95 ${q(v, 0.95)} max ${q(v, 1)}`);
  }
};
async function ended(got) { await Promise.all(got.map(async ({ sb }) => { await sb.terminate(); live.delete(sb); })); }
try {
  const row = [];
  for (let i = 0; i < rows; i++) { const x = await one(); if (i) row.push(x); await ended([x]); await sleep(1000); console.log(new Date().toISOString(), i, Math.round(x.create), Math.round(x.first)); }
  if (row.length) said('one after another', row);
  for (let i = 1; i <= Number(process.env.BURSTS ?? 4); i++) {
    await sleep(30_000);
    const got = await Promise.all(Array.from({ length: n }, one));
    said(`burst ${i} of ${n}`, got);
    await ended(got);
  }
} finally {
  await Promise.allSettled([...live].map((sb) => sb.terminate()));
}
