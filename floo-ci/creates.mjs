// How long a create takes by size, and with a volume: one sandbox after another, each kind in turn,
// so a slow moment falls on all of them. Every other one also has a name. N rounds, the first uncounted.
import { FlooClient } from 'floo-sandbox';
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('creates-check', { createIfMissing: true });
const image = client.images.fromRegistry('node:22');
const run = Date.now().toString(36);
const volume = await client.volumes.fromName(`creates-${run}`, { createIfMissing: true });
const kinds = {
  'default': {},
  '2x4096': { cpu: 2, memoryMiB: 4096 },
  '4x8192': { cpu: 4, memoryMiB: 8192 },
  '8x16384': { cpu: 8, memoryMiB: 16384 },
  'volume': { volumes: { '/data': volume } },
};
const rounds = Number(process.env.N ?? 13);
const took = {};
try {
  for (let round = 0; round < rounds; round++) {
    for (const [kind, size] of Object.entries(kinds)) {
      for (const named of [false, true]) {
        const began = performance.now();
        const sb = await client.sandboxes.create(app, image, { timeoutMs: 120_000, ...size, ...(named ? { name: `c-${run}-${round}-${kind}` } : {}) });
        const made = performance.now();
        try {
          const p = await sb.exec(['true']);
          if ((await p.wait()) !== 0) throw new Error('the command failed');
          if (round) (took[`${kind}${named ? ' named' : ''}`] ??= []).push([made - began, performance.now() - made]);
        } finally {
          await sb.terminate();
        }
      }
    }
  }
} finally {
  await client.volumes.delete(`creates-${run}`);
}
for (const [kind, got] of Object.entries(took)) {
  const [create, first] = [0, 1].map((at) => got.map((x) => Math.round(x[at])).sort((a, b) => a - b));
  const mid = (v) => v[Math.floor(v.length / 2)];
  console.log(`CREATE ${kind}: median ${mid(create)} least ${create[0]} most ${create.at(-1)}, first command median ${mid(first)}, of ${got.length}`);
}
