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

async function one(name: string, wait: number, persistent: boolean) {
  const [create, sb]: [number, any] = await timed(() => client.sandboxes.create(app, image, persistent ? { experimentalPersistent: true } : {}));
  try {
    if (wait > 0) await sleep(wait);
    const [first] = await timed(() => command(sb));
    const [second] = await timed(() => command(sb));
    const [third] = await timed(() => command(sb, ['true']));
    const [poll] = await timed(() => sb.poll());
    const [stat] = await timed(() => sb.filesystem.stat('/etc/os-release').catch(() => null));
    console.log(`${new Date().toISOString()} ${name} ${sb.sandboxId} create=${create} first=${first} second=${second} true=${third} poll=${poll} stat=${stat}`);
  } finally {
    await sb.terminate();
  }
}
// Three creates in this process, then the same in fresh processes: at once after one another, and after a rest.
for (let i = 0; i < 3; i++) await one(process.env.PROBE_NAME ?? 'process', 0, true);
client.close();
process.exit(0);
