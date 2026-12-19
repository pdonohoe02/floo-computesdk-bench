// Volumes: does everything a terminated sandbox wrote reach the next sandbox on the volume?
import { floo } from '../benchmarks/src/floo.ts';

const compute: any = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const dir = '/mnt/bench-volume';
const check = `cat ${dir}/marker.txt 2>&1; echo; ls ${dir}/small 2>/dev/null | wc -l; ls ${dir}/mid 2>/dev/null | wc -l; stat -c%s ${dir}/seq.bin 2>/dev/null || echo 0; cat ${dir}/seq.bin ${dir}/small/* ${dir}/mid/* 2>/dev/null | sha256sum | cut -c1-16`;
const cases = [
  { name: 'bench-shape', files: 100, mb: 64, mids: 0 },
  { name: 'small-300', files: 300, mb: 0, mids: 0 },
  { name: 'mid-16x16mb', files: 0, mb: 0, mids: 16 },
  { name: 'big-256mb+100', files: 100, mb: 256, mids: 0 },
];
for (const c of cases) {
  const volume = await compute.volume.create({ name: `vol-probe-${Date.now().toString(36)}` });
  try {
    const a: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: dir }] });
    const seq = c.mb ? `dd if=/dev/urandom of=${dir}/seq.bin bs=1M count=${c.mb} status=none;` : '';
    const w = await a.runCommand(`mkdir -p ${dir}/small ${dir}/mid && echo -n m1 > ${dir}/marker.txt; ${seq} for i in $(seq 1 ${c.files}); do echo $i > ${dir}/small/f$i; done; for i in $(seq 1 ${c.mids}); do dd if=/dev/urandom of=${dir}/mid/m$i bs=1M count=16 status=none; done; ${check}`, { timeout: 300_000 });
    const t = performance.now();
    await a.destroy();
    const d = performance.now() - t;
    const b: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: dir }] });
    const r = await b.runCommand(check, { timeout: 300_000 });
    const same = r.stdout.trim() === w.stdout.trim();
    console.log(`${c.name}: ${same ? 'INTACT' : 'LOST'}; destroy ${d.toFixed(0)} ms; wrote ${JSON.stringify(w.stdout.trim())} next sees ${JSON.stringify(r.stdout.trim())}`);
    await b.destroy();
  } catch (e) {
    console.log(c.name, 'failed', e);
  } finally {
    await compute.volume.delete(volume.id ?? volume.name).catch((e: any) => console.log('volume delete failed', e));
  }
}
