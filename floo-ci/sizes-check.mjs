// Create one sandbox of each size on floo and read what it has; pause and resume the largest.
import { FlooClient } from 'floo-sandbox';
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('sizes-check', { createIfMissing: true });
const image = client.images.fromRegistry('node:22');
const sh = async (sb, cmd) => {
  const p = await sb.exec(['sh', '-c', cmd]);
  const [out, err, code] = await Promise.all([p.stdout.readText(), p.stderr.readText(), p.wait()]);
  if (code) throw new Error(`exit ${code}: ${err.slice(-300)}`);
  return out.trim();
};
const PROBE = `grep MemTotal /proc/meminfo; nproc; df -m / | tail -1; dd if=/dev/zero of=/root/g bs=1M count=1024 conv=fsync 2>&1 | tail -1; sha256sum /root/g; rm /root/g`;
let failed = 0;
for (const [cpu, memoryMiB] of [[2, 4096], [4, 8192]]) {
  let sb;
  try {
    const t = performance.now();
    sb = await client.sandboxes.create(app, image, { cpu, memoryMiB, timeoutMs: 300_000, experimentalPersistent: true });
    const made = performance.now(); await sh(sb, 'true');
    console.log(`${cpu}/${memoryMiB} ${sb.sandboxId}: create ${(made - t).toFixed(0)} ms, first command ${(performance.now() - made).toFixed(0)} ms`);
    console.log(await sh(sb, PROBE));
    if (cpu === 4) {
      await sh(sb, `nohup sh -c 'i=0; while :; do i=$((i+1)); echo $i > /root/n; sleep 0.05; done' >/dev/null 2>&1 & echo kept > /root/f`);
      const a = performance.now(); await sb.experimentalPause();
      const b = performance.now(); await sb.experimentalResume();
      const kept = await sh(sb, 'cat /root/f'), c = performance.now();
      const one = Number(await sh(sb, 'cat /root/n')); await new Promise((r) => setTimeout(r, 1000)); const two = Number(await sh(sb, 'cat /root/n'));
      console.log(`pause ${(b - a).toFixed(0)} ms, resume and first command ${(c - b).toFixed(0)} ms, file ${kept}, counter ${one} -> ${two}`);
      if (kept !== 'kept' || !(two > one)) throw new Error('lost in the pause');
    }
    console.log(`ok ${cpu}/${memoryMiB}`);
  } catch (e) { failed = 1; console.log(`FAILED ${cpu}/${memoryMiB}: ${e}`); } finally { await sb?.terminate().catch(() => {}); }
}
process.exit(failed);
