// Node probe: is a fresh sandbox's first `node -v` slow from a cold page cache, or from a burst's
// CPU contention? Times two `node -v` in the guest within its first command, alone and with N at once.
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const ra = process.env.READAHEAD_KB ?? '';
const script = [
  'dev=$(awk \'$2=="/"{print $1}\' /proc/mounts | head -1); blk=$(basename $(readlink -f $dev 2>/dev/null || echo $dev)); ra0=$(cat /sys/block/$blk/queue/read_ahead_kb 2>/dev/null || echo na)',
  ...(ra ? [`for q in /sys/block/*/queue/read_ahead_kb; do echo ${ra} > $q 2>/dev/null; done`] : []),
  'c0=$(awk \'/^Cached:/{print $2}\' /proc/meminfo)',
  's=$(date +%s%N); node -v >/dev/null; e=$(date +%s%N); t1=$(( (e-s)/1000 ))',
  'c1=$(awk \'/^Cached:/{print $2}\' /proc/meminfo)',
  's=$(date +%s%N); node -v >/dev/null; e=$(date +%s%N); t2=$(( (e-s)/1000 ))',
  's=$(date +%s%N); true; e=$(date +%s%N); t0=$(( (e-s)/1000 ))',
  'echo "first_us=$t1 second_us=$t2 true_us=$t0 cached_kb_before=$c0 cached_grew_kb=$((c1-c0)) cpus=$(nproc) root=$dev blk=$blk ra_kb_before=$ra0 ra_kb_now=$(cat /sys/block/$blk/queue/read_ahead_kb 2>/dev/null) mounts=$(awk \'$2=="/"{print $3}\' /proc/mounts | head -1) blocks=$(ls /sys/block | tr "\\n" ,)"',
].join('; ');

async function one(i: number) {
  const t0 = Date.now();
  const sb: any = await floo(opts).sandbox.create({ timeout: 300_000 });
  const t1 = Date.now();
  try {
    const r = await sb.runCommand(`sh -c '${script.replace(/'/g, `'\\''`)}'`);
    const t2 = Date.now();
    return `#${i} create_ms=${t1 - t0} first_cmd_ms=${t2 - t1} ${r.stdout.trim()} ${r.stderr.trim()}`;
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}

for (const n of (process.env.BURSTS ?? '1,1,20,1').split(',').map(Number)) {
  const lines = await Promise.all(Array.from({ length: n }, (_, i) => one(i).catch((e) => `#${i} failed ${e}`)));
  const pick = (k: string) => lines.map((l) => Number(l.match(new RegExp(`${k}=(\\d+)`))?.[1])).filter((x) => !isNaN(x)).sort((a, b) => a - b);
  const p50 = (xs: number[]) => xs[Math.floor(xs.length / 2)];
  console.log(`==== burst of ${n}: first node -v p50 ${p50(pick('first_us')) / 1000} ms, second p50 ${p50(pick('second_us')) / 1000} ms, cached grew p50 ${p50(pick('cached_grew_kb'))} KiB`);
  for (const l of lines) console.log(l);
  await new Promise((r) => setTimeout(r, 15_000));
}
