// Probe: where a sequential create and first command spend their time, as the client sees them.
// Each variant changes one thing: how long after the create the first command is sent.
import { connect } from 'node:net';
import { FlooClient } from 'floo-sandbox';

const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName(process.env.FLOO_APP_NAME!, { createIfMissing: true });
const image = client.images.fromRegistry('ubuntu:24.04');
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const timed = async <T,>(work: () => Promise<T>): Promise<[number, T]> => {
  const began = performance.now();
  const value = await work();
  return [Math.round(performance.now() - began), value];
};
const tcp = (host: string) => timed(() => new Promise<void>((done, fail) => {
  const socket = connect(443, host, () => { socket.destroy(); done(); });
  socket.on('error', fail);
}));
const command = async (sb: any, args = ['sh', '-c', 'cat /etc/os-release']) => {
  const p = await sb.exec(args);
  await Promise.all([p.stdout.readText(), p.stderr.readText(), p.wait()]);
};
if (process.env.PROBE_TCP) for (let i = 0; i < 4; i++) console.log(`tcp api=${(await tcp('api.getfloo.com'))[0]} sandbox=${(await tcp('sandbox.getfloo.com'))[0]}`);

const node = client.images.fromRegistry('node:22');
const cat = ['sh', '-c', 'cat /etc/os-release'];
const seen: Record<string, number[][]> = {};
// A fresh sandbox, left alone half a second, then `calls` one after another, each timed.
async function one(name: string, from: any, persistent: boolean, calls: ((sb: any) => Promise<unknown>)[]) {
  const sb: any = await client.sandboxes.create(app, from, persistent ? { experimentalPersistent: true } : {});
  try {
    await sleep(500);
    const took: number[] = [];
    for (const call of calls) took.push((await timed(() => call(sb)))[0]);
    (seen[name] ??= []).push(took);
  } finally {
    await sb.terminate();
  }
}
const run = (args: string[]) => (sb: any) => command(sb, args);
const stat = (sb: any) => sb.filesystem.stat('/etc/os-release').catch(() => null);
for (let round = 0; round < 9; round++) {
  await one('cat,cat,cat', image, false, [run(cat), run(cat), run(cat)]);
  await one('stat,cat,cat', image, false, [stat, run(cat), run(cat)]);
  await one('true,cat,cat', image, false, [run(['/usr/bin/true']), run(cat), run(cat)]);
  await one('sh,cat,cat', image, false, [run(['sh', '-c', ':']), run(cat), run(cat)]);
  await one('sh,python-less ls,ls', image, false, [run(['sh', '-c', ':']), run(['ls', '-la', '/usr/bin']), run(['ls', '-la', '/usr/bin'])]);
  await one('node22 cat,cat,cat', node, false, [run(cat), run(cat), run(cat)]);
}
const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)];
for (const [name, rows] of Object.entries(seen)) console.log(`median ${name}: ${rows[0].map((_, at) => median(rows.map((row) => row[at]))).join(' ')}   all first: ${rows.map((row) => row[0]).join(' ')}`);
client.close();
process.exit(0);
