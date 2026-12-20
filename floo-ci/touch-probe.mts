// Where rootfs's small-files step (100 x `head -c 64K > f && fsync f`) spends its time in a fresh floo
// sandbox: the bench's loop as is, without the flush, a flush alone, and where /root lives.
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const script = `
now() { date +%s%N; }
ms() { echo $(( ($(now) - $1) / 1000000 )); }
echo "FACT fsync_bin=$(command -v fsync || echo none) root=$(findmnt -no SOURCE,FSTYPE,OPTIONS -T /root | head -1) upper=$(findmnt -no SOURCE,FSTYPE,OPTIONS -T /run/disk/upper | head -1)"
echo "FACT disks: $(for d in /sys/block/vd*; do printf '%s cache=%s rot=%s nr_req=%s wbt=%s; ' $(basename $d) "$(cat $d/queue/write_cache 2>/dev/null)" "$(cat $d/queue/rotational)" "$(cat $d/queue/nr_requests)" "$(cat $d/queue/wbt_lat_usec 2>/dev/null)"; done)"
echo "FACT dirty_now=$(sysctl -n vm.dirty_ratio vm.dirty_background_ratio vm.dirty_bytes | tr '\\n' ' ') disk_mount=$(findmnt -no SOURCE,FSTYPE,OPTIONS /run/disk 2>&1 | head -1) image=$(findmnt -no SOURCE,FSTYPE,OPTIONS /run/image 2>&1 | head -1)"
FSYNC='((command -v fsync >/dev/null 2>&1 && fsync "$f") || sync)'
for r in 1 2 3 4; do
  if [ $r -ge 3 ]; then sysctl -qw vm.dirty_ratio=60 vm.dirty_background_ratio=30 vm.dirty_expire_centisecs=3000; fi
  d=/root/b$r; mkdir -p $d/small; cd $d/small
  s=$(now); for i in $(seq 1 100); do f=f$i && head -c 65536 /dev/zero > "$f" && eval "$FSYNC" || exit 1; done; bench=$(ms $s)
  s=$(now); for i in $(seq 1 100); do head -c 65536 /dev/zero > g$i; done; noflush=$(ms $s)
  s=$(now); for i in $(seq 1 100); do sync; done; sync100=$(ms $s)
  s=$(now); python3 -c 'import os,time
fd=os.open("h",os.O_WRONLY|os.O_CREAT); n=200
for i in range(n): os.pwrite(fd,b"x"*4096,0); os.fsync(fd)
' ; fsync200=$(ms $s)
  s=$(now); head -c 268435456 /dev/zero > big && eval 'f=big; '"$FSYNC"; write=$(ms $s)
  echo "SMALL r=$r sched=$(cat /sys/block/vdb/queue/scheduler | tr -d ' ') bench100_ms=$bench noflush100_ms=$noflush sync100_ms=$sync100 pwrite_fsync200_ms=$fsync200 write256_fsync_ms=$write"
  cd /; rm -rf $d
done
`;
for (const [name, size] of [['default', {}], ['default', {}]] as [string, any][]) {
  const sb: any = await floo(opts).sandbox.create({ ...size, timeout: 300_000 });
  try {
    const r = await sb.runCommand(script, { timeout: 240_000 });
    console.log(`==== ${name} ${sb.sandboxId}\n${r.stdout}${r.stderr}`);
  } finally { await sb.destroy().catch(() => {}); }
}
