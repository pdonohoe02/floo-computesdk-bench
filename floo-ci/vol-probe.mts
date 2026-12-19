// Volumes: does a terminated sandbox's write reach the next sandbox on the volume, by size,
// and does a commit forced by a file call before the end carry it all?
import { floo } from '../benchmarks/src/floo.ts';

const compute: any = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const dir = '/mnt/bench-volume';
const check = `cat ${dir}/marker.txt 2>&1; echo; ls ${dir}/small 2>/dev/null | wc -l; stat -c%s ${dir}/seq.bin 2>/dev/null || echo 0`;
const now = () => performance.now();
const cases = [
  { name: 'full-forced', files: 100, mb: 64, forced: true },

];
for (const c of cases) {
  const volume = await compute.volume.create({ name: `vol-probe-${Date.now().toString(36)}` });
  try {
    const a: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: dir }] });
    const seq = c.mb ? `dd if=/dev/urandom of=${dir}/seq.bin bs=1M count=${c.mb} status=none &&` : '';
    await a.runCommand(`mkdir -p ${dir}/small && echo -n m1 > ${dir}/marker.txt && ${seq} for i in $(seq 1 ${c.files}); do echo $i > ${dir}/small/f$i; done; echo wrote`, { timeout: 120_000 });
    if (c.forced) {
      const s = now();
      try {
        const text = await a.getInstance().sandbox.filesystem.readText(`${dir}/marker.txt`);
        console.log(`${c.name}: forced commit via a file read took ${(now() - s).toFixed(0)} ms, read ${JSON.stringify(text)}`);
        for (const at of [`${dir}/seq.bin`, `${dir}/small/f${c.files}`, `${dir}/small/f1`]) {
          const t = now();
          try { await a.getInstance().sandbox.filesystem.readBytes(at); console.log(`  read ${at}: ok in ${(now() - t).toFixed(0)} ms`); }
          catch (e: any) { console.log(`  read ${at}: ${e?.name} ${e?.code ?? ''} ${e?.message ?? e} in ${(now() - t).toFixed(0)} ms`); }
        }
        const df = await a.runCommand(`free -m; nproc; (dmesg 2>&1 | grep -i -E 'oom|killed|gcsfuse|fuse' | tail -8); ps -eo pid,rss,etimes,args 2>/dev/null | grep -i [g]csfuse | cut -c1-200; gcsfuse --version 2>&1 | head -1; ls -la /proc/*/exe 2>/dev/null | grep -c gcsfuse`);
        console.log(df.stdout);
      } catch (e: any) { console.log(`${c.name}: forced read failed after ${(now() - s).toFixed(0)} ms: ${e?.message ?? e}`); }
    }
    if (c.forced) {
      const peer: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: dir }] });
      const p = await peer.runCommand(check);
      console.log(`${c.name}: a live peer after the forced commit sees ${JSON.stringify(p.stdout)}`);
      await peer.destroy();
    }
    let s = now();
    await a.destroy();
    const destroyMs = now() - s;
    const b: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: dir }] });
    const r = await b.runCommand(check);
    console.log(`${c.name}: wanted files=${c.files} seq=${c.mb * 1048576}; destroy ${destroyMs.toFixed(0)} ms; next sandbox sees ${JSON.stringify(r.stdout)}`);
    await b.destroy();
  } catch (e) {
    console.log(c.name, 'failed', e);
  } finally {
    await compute.volume.delete(volume.id ?? volume.name).catch((e: any) => console.log('volume delete failed', e));
  }
}
