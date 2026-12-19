// Volumes: gcsfuse's peak memory and speed as a commit's files are copied in at once, by its flags.
// Each case runs a second gcsfuse beside the agent's, with the agent's own words and token, plus its flags.
import { floo } from '../benchmarks/src/floo.ts';

const compute: any = floo({ apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const dir = '/mnt/bench-volume';
const shapes = [
  { name: 'big1+small100', big: 1, small: 100 },
  { name: 'big4', big: 4, small: 0 },
];
const configs = [
  { name: 'as-now', env: '', flags: '', at: 16 },
  { name: 'no-streaming', env: '', flags: '--enable-streaming-writes=false', at: 16 },
  { name: 'no-streaming+memlimit', env: 'GOMEMLIMIT=128MiB', flags: '--enable-streaming-writes=false', at: 16 },
  { name: 'no-streaming-at8', env: '', flags: '--enable-streaming-writes=false', at: 8 },
  { name: 'no-streaming+memlimit-at8', env: 'GOMEMLIMIT=128MiB', flags: '--enable-streaming-writes=false', at: 8 },
];
const script = (s: any, c: any, n: number) => `
set -u
G=$(pgrep -x gcsfuse | head -1); [ -n "$G" ] || { echo "no gcsfuse"; exit 0; }
BIN=/proc/$G/root/usr/bin/gcsfuse; [ -x $BIN ] || BIN=$(readlink -f /proc/$G/exe)
ARGS=$(tr '\\0' ' ' < /proc/$G/cmdline | sed 's/^[^ ]* //; s/ [^ ]* [^ ]* $//; s/--foreground //')
BUCKET=$(tr '\\0' '\\n' < /proc/$G/cmdline | tail -2 | head -1)
S=/var/tmp/src; M=/var/tmp/m${n}; mkdir -p $S $M /var/tmp/gt
if [ ! -f $S/done ]; then
  for i in $(seq 1 ${s.big}); do dd if=/dev/urandom of=$S/big$i bs=1M count=64 status=none; done
  for i in $(seq 1 ${s.small}); do echo $i > $S/s$i; done; touch $S/done
fi
env ${c.env} $BIN --foreground $ARGS --temp-dir /var/tmp/gt ${c.flags} $BUCKET $M > /var/tmp/g${n}.log 2>&1 &
P=$!
for i in $(seq 1 100); do mountpoint -q $M && break; sleep 0.1; done
mountpoint -q $M || { echo "did not mount: $(tail -3 /var/tmp/g${n}.log)"; kill $P; exit 0; }
T=$M/run${n}; mkdir -p $T
start=$(date +%s%N)
ls $S | grep -v done | xargs -P ${c.at} -I{} sh -c 'cp $0/{} $1/{} && sync $1/{} || echo "failed"' $S $T 2>&1 | sort | uniq -c | head -3
end=$(date +%s%N)
echo "${c.name}: $(( (end-start)/1000000 )) ms, $(ls $T 2>/dev/null | wc -l) files, peak $(grep VmHWM /proc/$P/status 2>/dev/null | tr -s ' \\t' ' ' || echo 'gcsfuse gone')"
dmesg 2>/dev/null | grep -i -E 'killed process' | tail -1
fusermount -u $M 2>/dev/null || umount $M; kill $P 2>/dev/null; wait $P 2>/dev/null; true
`;
for (const s of shapes) {
  const volume = await compute.volume.create({ name: `vol-probe-${Date.now().toString(36)}` });
  try {
    const a: any = await compute.sandbox.create({ volumes: [{ volume, mountPath: dir }] });
    console.log(`== ${s.name}`);
    let n = 0;
    for (const c of configs) {
      const r = await a.runCommand(script(s, c, n++), { timeout: 300_000 });
      console.log(`${r.stdout.trim()} ${r.stderr.trim()}`);
    }
    await a.destroy();
  } catch (e) {
    console.log(s.name, 'failed', e);
  } finally {
    await compute.volume.delete(volume.id ?? volume.name).catch((e: any) => console.log('volume delete failed', e));
  }
}
