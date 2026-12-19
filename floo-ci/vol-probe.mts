// Volumes: how much memory gcsfuse takes as files are copied into the bucket at once, by shape.
import { floo } from '../benchmarks/src/floo.ts';

const compute: any = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const dir = '/mnt/bench-volume';
const cases = [
  { name: 'small100-at16', big: 0, small: 100, at: 16 },
  { name: 'big1+small100-at16', big: 1, small: 100, at: 16 },
  { name: 'big1+small100-at4', big: 1, small: 100, at: 4 },
  { name: 'big4-at4', big: 4, small: 0, at: 4 },
  { name: 'big4-at2', big: 4, small: 0, at: 2 },
];
const script = (c: any) => `
set -u
G=$(pgrep -x gcsfuse | head -1); [ -n "$G" ] || { echo "no gcsfuse"; exit 0; }
B=$(awk '$5 ~ /volume-writes\\/.*\\/bucket$/ {print $5; exit}' /proc/$G/mountinfo)
T=/proc/$G/root$B/probe; mkdir -p $T || { echo "no lower at $T"; exit 0; }
S=/run/probe-src; mkdir -p $S
for i in $(seq 1 ${c.big}); do dd if=/dev/urandom of=$S/big$i bs=1M count=64 status=none; done
for i in $(seq 1 ${c.small}); do echo $i > $S/s$i; done
echo "before: $(grep -E 'VmRSS|VmHWM' /proc/$G/status | tr -s ' ' | tr '\\n' ' ') free=$(free -m | awk '/Mem/{print $7}')MB"
start=$(date +%s%N)
ls $S | xargs -P ${c.at} -I{} sh -c 'cp $0/{} $1/{} && sync $1/{} || echo "copy {} failed"' $S $T 2>&1 | sort | uniq -c | head -5
end=$(date +%s%N)
G2=$(pgrep -x gcsfuse | head -1)
echo "after $(( (end-start)/1000000 )) ms: gcsfuse pid $G -> $G2; $(grep -E 'VmRSS|VmHWM' /proc/$G2/status | tr -s ' ' | tr '\\n' ' ')"
dmesg 2>/dev/null | grep -i -E 'out of memory|killed process' | tail -2
ls $T | wc -l
`;
for (const c of cases) {
  const volume = await compute.volume.create({ name: `vol-probe-${Date.now().toString(36)}` });
  try {
    const a: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: dir }] });
    const r = await a.runCommand(script(c), { timeout: 300_000 });
    console.log(`== ${c.name}\n${r.stdout}${r.stderr}`);
    await a.destroy();
  } catch (e) {
    console.log(c.name, 'failed', e);
  } finally {
    await compute.volume.delete(volume.id ?? volume.name).catch((e: any) => console.log('volume delete failed', e));
  }
}
