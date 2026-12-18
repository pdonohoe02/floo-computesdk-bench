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
# write-local-then-commit: overlay with the volume below and the machine's disk on top
mkdir -p /root/.vol/up /root/.vol/work /mnt/ovl
if mount -t overlay overlay -o lowerdir=/mnt/bench-volume,upperdir=/root/.vol/up,workdir=/root/.vol/work /mnt/ovl 2>/tmp/ovl.err; then
  bench overlay /mnt/ovl/probe; ls /root/.vol/up
else echo "T overlay failed: $(cat /tmp/ovl.err)"; fi
# local block device: an ext4 file on the machine's disk, loop mounted (same disk path as a drive)
dd if=/dev/zero of=/root/.blk.img bs=1M count=0 seek=2048 2>/dev/null
if mkfs.ext4 -q -F /root/.blk.img 2>/tmp/mk.err && mkdir -p /mnt/blk && mount -o loop /root/.blk.img /mnt/blk 2>>/tmp/mk.err; then
  bench loopext4 /mnt/blk/probe
else echo "T loop failed: $(cat /tmp/mk.err)"; fi
bench tmp /tmp/probe
