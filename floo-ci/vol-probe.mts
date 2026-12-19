// Volumes: does a terminated sandbox's write reach the next sandbox on the volume, and when?
import { floo } from '../benchmarks/src/floo.ts';

const compute: any = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const dir = '/mnt/bench-volume';
const check = `cat ${dir}/marker.txt 2>&1; echo; ls ${dir}/small 2>/dev/null | wc -l; stat -c%s ${dir}/seq.bin 2>/dev/null || echo 0`;
const t0 = () => performance.now();
for (const wait of [0, 3000, 15000]) {
  const volume = await compute.volume.create({ name: `vol-probe-${Date.now().toString(36)}` });
  try {
    const a: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: dir }] });
    const w = await a.runCommand(`mkdir -p ${dir}/small && echo -n m1 > ${dir}/marker.txt && dd if=/dev/urandom of=${dir}/seq.bin bs=1M count=64 status=none && for i in $(seq 1 100); do echo $i > ${dir}/small/f$i; done && echo wrote`, { timeout: 120_000 });
    console.log(`wait=${wait} A=${a.sandboxId} write: ${w.stdout.trim()} ${w.stderr.trim()}`);
    let s = t0();
    await a.destroy();
    console.log(`  destroy took ${(t0() - s).toFixed(0)} ms`);
    await new Promise((r) => setTimeout(r, wait));
    s = t0();
    const b: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: dir }] });
    const r = await b.runCommand(check);
    console.log(`  B=${b.sandboxId} after ${(t0() - s).toFixed(0)} ms: ${JSON.stringify(r.stdout)}`);
    await new Promise((res) => setTimeout(res, 10000));
    const r2 = await b.runCommand(check);
    console.log(`  B again 10 s later: ${JSON.stringify(r2.stdout)}`);
    await b.destroy();
    const c: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: dir }] });
    const r3 = await c.runCommand(check);
    console.log(`  C (fresh, after B ended): ${JSON.stringify(r3.stdout)}`);
    await c.destroy();
  } catch (e) {
    console.log('failed', e);
  } finally {
    await compute.volume.delete(volume.id ?? volume.name).catch((e: any) => console.log('volume delete failed', e));
  }
}
