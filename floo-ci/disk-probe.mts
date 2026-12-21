// Where rootfs's sequential write and small-file time goes in a floo sandbox: page cache vs the
// drive, and the per-file cost of head + fsync, against the runner this runs on.
import { execSync } from 'node:child_process';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const script = `
now() { date +%s%N; }
ms() { echo $(( ($(now) - $1) / 1000000 )); }
cd ~ 2>/dev/null || cd /tmp
echo "FACT cwd=$(pwd) fs=$(df -T . | tail -1 | awk '{print $2, $3, $4}') mem=$(free -m | awk '/Mem/{print $2}') fsync=$(command -v fsync || echo none) dirty_ratio=$(cat /proc/sys/vm/dirty_ratio) dirty_bg=$(cat /proc/sys/vm/dirty_background_ratio) sched=$(cat /sys/block/vd*/queue/scheduler 2>/dev/null | head -1) mount=$(grep " $(df --output=target . | tail -1) " /proc/mounts | head -1)"
for r in 1 2; do
  rm -f seq.bin; sync
  s=$(now); head -c 268435456 /dev/zero > seq.bin; w=$(ms $s)
  s=$(now); (command -v fsync >/dev/null 2>&1 && fsync seq.bin) || sync; f=$(ms $s)
  s=$(now); cat seq.bin > /dev/null; c=$(ms $s)
  s=$(now); head -c 268435456 /dev/zero > /dev/null; z=$(ms $s)
  s=$(now); head -c 268435456 /dev/zero > /tmp/seq.bin; t=$(ms $s); rm -f /tmp/seq.bin
  mkdir -p small; cd small
  s=$(now); for i in $(seq 1 100); do head -c 65536 /dev/zero > f$i; done; h=$(ms $s)
  s=$(now); for i in $(seq 1 100); do f=f$i; ((command -v fsync >/dev/null 2>&1 && fsync "$f") || sync); done; y=$(ms $s)
  s=$(now); for i in $(seq 1 100); do f=g$i && head -c 65536 /dev/zero > "$f" && ((command -v fsync >/dev/null 2>&1 && fsync "$f") || sync) || exit 1; done; b=$(ms $s)
  cd ..; rm -rf small
  echo "DISK r=$r write_ms=$w fsync_ms=$f read_ms=$c zero_to_null_ms=$z write_tmpfs_ms=$t small_head100_ms=$h small_fsync100_ms=$y small_bench100_ms=$b"
done
grep -E "^(Dirty|Writeback):" /proc/meminfo | tr '\\n' ' '; echo
`;
console.log('==== runner\n' + execSync(script, { shell: '/bin/bash' }).toString());
for (const n of [1, 2]) {
  const sb: any = await floo(opts).sandbox.create({ timeout: 300_000 });
  try {
    const r = await sb.runCommand(script, { timeout: 240_000 });
    console.log(`==== floo default ${n} ${sb.sandboxId}\n${r.stdout}${r.stderr}`);
  } finally { await sb.destroy().catch(() => {}); }
}
