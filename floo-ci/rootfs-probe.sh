# Runs inside a floo sandbox: where a fresh guest's first writes spend their time (rootfs-probe.mts).
now() { date +%s%N; }
vs() { awk '/^(pgscan_kswapd|pgscan_direct|pgsteal_kswapd|pgsteal_direct|allocstall_normal|allocstall_movable|pgfault|pgmajfault|workingset_refault_file|compact_stall|thp_fault_alloc|pgalloc_normal|pgalloc_movable) /{printf "%s=%s ", $1, $2}' /proc/vmstat; }
mi() { awk '/^(MemTotal|MemFree|MemAvailable|Cached|Dirty|Writeback|AnonPages|Shmem):/{printf "%s=%dM ", $1, $2/1024}' /proc/meminfo; }
t() { local a="$(vs)" s=$(now); eval "$2" >/dev/null 2>&1; local e=$(now); echo "T $1 $(( (e-s)/1000000 )) ms"; echo "   before: $a"; echo "   after:  $(vs)"; echo "   mem: $(mi)"; }
echo "CMDLINE $(cat /proc/cmdline)"
echo "KERNEL $(uname -r) nproc=$(nproc)"
for f in /sys/devices/system/cpu/vulnerabilities/*; do echo "VULN $(basename $f): $(cat $f)"; done
echo "MEM $(mi)"; echo "ZONES $(awk '/^Node/{z=$4} /managed/{printf "%s:%dM ", z, $2*4/1024}' /proc/zoneinfo)"
echo "MOUNTS $(awk '$2=="/" || $2=="/tmp" || $2=="/root" {print $1,$2,$3,$4}' /proc/mounts | tr '\n' ';')"
echo "SYSCTL $(sysctl -n vm.min_free_kbytes vm.watermark_scale_factor vm.swappiness vm.dirty_ratio vm.dirty_background_ratio 2>/dev/null | tr '\n' ' ')"
cd "$HOME"; mkdir -p probe && cd probe
t "spawn-true-x200" "for i in \$(seq 200); do /bin/true; done"
t "syscalls-1M-read1" "dd if=/dev/zero of=/dev/null bs=1 count=1000000"
t "w64M-new" "head -c 67108864 /dev/zero > a.bin && sync"
t "w64M-new-2" "head -c 67108864 /dev/zero > b.bin && sync"
t "w128M-new" "head -c 134217728 /dev/zero > c.bin && sync"
rm -f a.bin b.bin c.bin; sync
t "w256M-new" "head -c 268435456 /dev/zero > seq.bin && sync"
t "w256M-again-newfile" "rm seq.bin && head -c 268435456 /dev/zero > seq.bin && sync"
t "small-100" "mkdir -p sm && cd sm && for i in \$(seq 100); do head -c 65536 /dev/zero > f\$i && sync || exit 1; done"
t "small-100-nosync" "mkdir -p sn && cd sn && for i in \$(seq 100); do head -c 65536 /dev/zero > f\$i || exit 1; done"
t "sync-x100-clean" "for i in \$(seq 100); do sync; done"
t "head-x100-devnull" "for i in \$(seq 100); do head -c 65536 /dev/zero > /dev/null; done"
