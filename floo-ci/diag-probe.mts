// Diagnostic: where a large write hangs. Published floo-sandbox 0.7.14 only, on a sandbox it
// makes itself: disk speed inside the sandbox, then writes of growing size, each timed.
import { randomBytes } from 'node:crypto';
import { FlooClient as Old } from 'floo-sandbox-old';
import { FlooClient as New } from 'floo-sandbox';
const FlooClient: any = process.env.DIAG_SDK === 'new' ? New : Old;
console.log(`DIAG sdk=${process.env.DIAG_SDK ?? 'old'}`);
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const t0 = performance.now();
const ms = () => Math.round(performance.now() - t0);
const made: any = await floo(opts).sandbox.create({});
const id = made.sandboxId ?? made.getInstance?.()?.sandboxId ?? made.instance?.sandboxId;
const sandbox: any = await new FlooClient(opts).sandboxes.fromId(id);
console.log(`DIAG ${ms()} created ${id}`);
const run = async (cmd: string) => {
  const t = performance.now();
  const proc = await sandbox.exec(['sh', '-c', cmd]);
  const [out, err, code] = await Promise.all([proc.stdout.readText(), proc.stderr.readText(), proc.wait()]);
  console.log(`DIAG ${ms()} run ${JSON.stringify(cmd)} code=${code} took=${Math.round(performance.now() - t)} ${out.trim()} ${err.trim()}`.slice(0, 400));
};
const timed = async (label: string, f: () => Promise<unknown>) => {
  const t = performance.now();
  const tick = setInterval(() => console.log(`DIAG ${ms()} still ${label} after ${Math.round(performance.now() - t)}`), 10_000);
  try { await f(); console.log(`DIAG ${ms()} ${label} ok took=${Math.round(performance.now() - t)}`); }
  catch (e) { console.log(`DIAG ${ms()} ${label} FAILED took=${Math.round(performance.now() - t)} ${e}`); }
  finally { clearInterval(tick); }
};
try {
  await run('df -h /root /tmp | tail -n +1; mount | grep -E " / | /root " ; uname -r');
  await run('dd if=/dev/zero of=/root/dd.bin bs=1M count=128 conv=fsync 2>&1 | tail -1; rm -f /root/dd.bin');
  for (const mib of [1, 8, 9, 16, 32, 64, 128]) {
    const data = randomBytes(mib << 20).toString('base64');
    await timed(`write ${mib}MiB`, () => sandbox.filesystem.writeText(data, `/root/w-${mib}.txt`));
    await timed(`read ${mib}MiB`, () => sandbox.filesystem.readText(`/root/w-${mib}.txt`));
  }
  await run('ls -la /root | head -30');
} finally {
  await made.destroy?.().catch?.(() => {});
  await sandbox.terminate?.().catch?.(() => {});
}
