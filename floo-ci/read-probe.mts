// Read probe: is a sandbox's large-file read limited by its host serving one call at a time
// (per-sandbox), or by the host/network as a whole? 128 MiB file made in the guest, then read:
// A alone, B two at once in one sandbox, C one each in two sandboxes at once.
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const MIB = Number(process.env.MIB ?? 128);
const path = '/root/big.txt';
const make = async () => {
  const sb: any = await floo(opts).sandbox.create({ timeout: 900_000 });
  await sb.runCommand(`head -c ${MIB * 3 / 4}M /dev/urandom | base64 -w 76 | head -c ${MIB}M > ${path}; ls -l ${path}`);
  return sb;
};
const read = async (sb: any) => { const t = Date.now(); const s = await sb.filesystem.readFile(path); return { ms: Date.now() - t, len: s.length }; };
const [a, b] = await Promise.all([make(), make()]);
try {
  const g = await a.runCommand(`s=$(date +%s%N); cat ${path} >/dev/null; e=$(date +%s%N); echo guest_cat_ms=$(( (e-s)/1000000 ))`);
  console.log(g.stdout.trim());
  for (let round = 1; round <= 3; round++) {
    const A = await read(a);
    const B = await Promise.all([read(a), read(a)]);
    const C = await Promise.all([read(a), read(b)]);
    const W = Date.now(); await a.filesystem.writeFile('/root/w.txt', 'x'.repeat(MIB * 1024 * 1024)); const Wms = Date.now() - W;
    const W2 = Date.now(); await Promise.all([a.filesystem.writeFile('/root/w1.txt', 'y'.repeat(MIB * 1048576)), b.filesystem.writeFile('/root/w2.txt', 'z'.repeat(MIB * 1048576))]); const W2ms = Date.now() - W2;
    console.log(`round ${round}: A alone ${A.ms} ms | B same sandbox x2 ${B.map((x) => x.ms).join('/')} ms | C two sandboxes ${C.map((x) => x.ms).join('/')} ms | write alone ${Wms} ms | write two sandboxes ${W2ms} ms (len ${A.len})`);
  }
} finally {
  await Promise.all([a.destroy(), b.destroy()].map((p) => p.catch((e: any) => console.log('destroy failed', e))));
}
