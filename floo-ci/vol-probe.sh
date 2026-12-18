# Runs inside a floo sandbox with a volume at /mnt/bench-volume: the volumes bench's write steps
# on each place a volume could live, to see what a local-disk volume would score.
now() { date +%s%N; }
step() { local s=$(now); eval "$2" >/dev/null 2>&1; local rc=$?; local e=$(now); echo "T $1 rc=$rc $(( (e-s)/1000000 )) ms"; }
bench() { # $1 label, $2 dir
  mkdir -p "$2" || { echo "T $1 nodir"; return; }
  step "$1 seq256" "head -c 268435456 /dev/zero > $2/seq.bin && sync"
  step "$1 read256" "cat $2/seq.bin"
  step "$1 small100" "mkdir -p $2/small && cd $2/small && for i in \$(seq 1 100); do head -c 65536 /dev/zero > f\$i && (command -v fsync >/dev/null 2>&1 && fsync f\$i || sync) || exit 1; done"
  rm -rf "$2/seq.bin" "$2/small"; sync
}
echo "== mounts"; grep -E ' / | /mnt| /root' /proc/mounts; df -h / /root /mnt/bench-volume 2>&1 | tail -4
command -v mkfs.ext4 fsync losetup 2>&1
bench gcsfuse /mnt/bench-volume/probe
bench rootdisk /root/probe-disk
# local block device: an ext4 file on the machine's disk, loop mounted
dd if=/dev/zero of=/root/.blk.img bs=1M count=0 seek=2048 2>/dev/null
mkfs.ext4 -q -F /root/.blk.img && mkdir -p /mnt/blk && mount -o loop /root/.blk.img /mnt/blk || echo "T loop failed"
# write-local-then-commit: overlay with the gcsfuse volume below and a real ext4 on top
mkdir -p /mnt/blk/up /mnt/blk/work /mnt/ovl
if mount -t overlay overlay -o lowerdir=/mnt/bench-volume,upperdir=/mnt/blk/up,workdir=/mnt/blk/work /mnt/ovl 2>/tmp/ovl.err; then
  mkdir -p /mnt/ovl/keep/small
  step "overlay seq256" "head -c 268435456 /dev/zero > /mnt/ovl/keep/seq.bin && sync"
  step "overlay small100" "cd /mnt/ovl/keep/small && for i in \$(seq 1 100); do head -c 65536 /dev/zero > f\$i && sync || exit 1; done"
  echo x > /mnt/bench-volume/lowerfile; sync
  step "overlay append-lower" "echo y >> /mnt/ovl/lowerfile && grep -q y /mnt/ovl/lowerfile"
  step "overlay rename" "mv /mnt/ovl/lowerfile /mnt/ovl/lowerfile2"
  step "overlay flock" "flock -n /mnt/ovl/lowerfile2 -c true"
  ls -la /mnt/blk/up
  # commit: small files 16 at once, the big one on its own, into the bucket mount
  step "commit small16" "cd /mnt/blk/up && find keep/small -type f | xargs -P16 -I{} sh -c 'mkdir -p /mnt/bench-volume/\$(dirname {}) && cp {} /mnt/bench-volume/{}'"
  step "commit seq" "cp /mnt/blk/up/keep/seq.bin /mnt/bench-volume/keep/seq.bin"
  step "commit sync" "sync"
  ls /mnt/bench-volume/keep/small | wc -l
  rm -rf /mnt/bench-volume/keep /mnt/bench-volume/lowerfile*
else echo "T overlay failed: $(cat /tmp/ovl.err)"; dmesg | tail -5; fi
bench tmp /tmp/probe
