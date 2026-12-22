// Diagnostic: does a sandbox's read carry more with more parts at once? Reads one 128 MiB file's
// text (171 MB) with 1, 2, 4 and 8 parts at once, then 8 at once on each of two sandboxes together.
import { randomBytes } from 'node:crypto';
import { FlooClient, } from 'floo-sandbox';
// @ts-ignore deep import, past the package's exports
const { Remote } = await import(new URL('../node_modules/floo-sandbox/dist/remote.js', import.meta.url).href);
const remotes: any[] = [];
const call = Remote.prototype.call;
Remote.prototype.call = function (...a: any[]) { if (!remotes.includes(this)) remotes.push(this); return call.apply(this, a); };
const P = 4 << 20;
const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
async function made() {
  const client: any = new FlooClient(opts);
  const app = await client.apps.fromName(process.env.FLOO_APP_NAME ?? 'computesdk-bench', { createIfMissing: true });
  const sandbox: any = await client.sandboxes.create(app, client.images.fromRegistry('node:22'), {});
  const before = remotes.length;
  await sandbox.filesystem.writeText(randomBytes(128 << 20).toString('base64'), '/root/big.b64');
  return { sandbox, remote: remotes[before] ?? remotes[remotes.length - 1] };
}
async function read(remote: any, id: string, at: number) {
  const whole = Math.ceil((128 << 20) / 3) * 4;
  const offsets: number[] = []; for (let o = 0; o < whole; o += P) offsets.push(o);
  const times: number[] = []; let next = 0; const t = performance.now();
  await Promise.all(Array.from({ length: at }, async () => {
    for (let i = next++; i < offsets.length; i = next++) {
      const s = performance.now();
      await remote.call('read', { sandbox_id: id, path: '/root/big.b64', offset: offsets[i], size: P });
      times.push(performance.now() - s);
    }
  }));
  const ms = performance.now() - t; times.sort((a, b) => a - b);
  return `${at} at once: ${Math.round(ms)} ms, ${Math.round(whole / 1e3 / ms)} MB/s, part median ${Math.round(times[times.length >> 1])} max ${Math.round(times[times.length - 1])}`;
}
const a = await made(); const b = await made();
const ida = a.sandbox.sandboxId, idb = b.sandbox.sandboxId;
console.log(`CONC sandboxes ${ida} ${idb}, remotes ${remotes.length}`);
try {
  for (let round = 0; round < 2; round++) for (const at of [1, 2, 4, 8]) console.log(`CONC r${round} ${await read(a.remote, ida, at)}`);
  for (let round = 0; round < 2; round++) {
    const [x, y] = await Promise.all([read(a.remote, ida, 8), read(b.remote, idb, 8)]);
    console.log(`CONC r${round} two sandboxes together: A ${x} | B ${y}`);
  }
} finally {
  await Promise.all([a.sandbox.terminate?.(), b.sandbox.terminate?.()].map((p) => p?.catch?.(() => {})));
}
