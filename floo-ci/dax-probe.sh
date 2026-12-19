# Runs inside a floo xlarge sandbox (dax-probe.mts): where DAX's time goes.
# Usage: bash dax-probe.sh <touch_gib> <build root>   (0 = no first-touch test before the build)
TOUCH_GIB=${1:-0}
ROOT_DIR=${2:-/tmp/opencode-provider-benchmark}
st() { awk '/^cpu /{print $2+$3, $4, $5, $6, $9}' /proc/stat; }  # user sys idle iowait steal (ticks)
vm() { awk '/^(pswpout|pswpin|pgfault|pgmajfault|allocstall_movable|allocstall_normal|pgscan_direct|pgsteal_kswapd|pgsteal_direct) /{printf "%s=%s ", $1, $2}' /proc/vmstat; }
mi() { awk '/^(MemFree|Cached|AnonPages|AnonHugePages|Shmem|Dirty):/{printf "%s=%dM ", $1, $2/1024}' /proc/meminfo; }
echo "FACT egress=$(curl -s -m 5 https://checkip.amazonaws.com)"
echo "FACT nproc=$(nproc) kernel=$(uname -r) mhz=$(awk -F: '/cpu MHz/{print $2; exit}' /proc/cpuinfo)"
echo "FACT thp_enabled=$(cat /sys/kernel/mm/transparent_hugepage/enabled 2>&1) thp_defrag=$(cat /sys/kernel/mm/transparent_hugepage/defrag 2>&1)"
echo "FACT cmdline=$(cat /proc/cmdline)"
echo "FACT mem: $(mi)"
echo "FACT zones $(awk '/^Node/{z=$4} /managed/{printf "%s:%dM ", z, $2*4/1024}' /proc/zoneinfo)"
echo "FACT steal_flag=$(grep -o -m1 'steal_time\|kvm-clock' /proc/cpuinfo /sys/devices/system/clocksource/clocksource0/current_clocksource 2>/dev/null | tr '\n' ' ')"
# 8 single-threaded CPU loops at once and one alone, against the same work: what a vCPU gets.
cpuwork() { python3 -c 'import time,hashlib;s=time.time();h=b"x"*64
for _ in range(1500000): h=hashlib.sha256(h).digest()
print(round((time.time()-s)*1000))'; }
a=($(st)); one=$(cpuwork); b=($(st))
echo "CPU one=${one}ms steal_ticks=$((b[4]-a[4]))"
a=($(st)); eight=$(for i in 1 2 3 4 5 6 7 8; do cpuwork & done; wait | tr '\n' ' '); b=($(st))
echo "CPU eight=[$(echo $eight)]ms steal_ticks=$((b[4]-a[4])) idle_ticks=$((b[2]-a[2]))"
if [ "$TOUCH_GIB" -gt 0 ]; then
  # First touch of fresh guest memory, 1 GiB at a time, then the same again (pages the host has backed).
  python3 - "$TOUCH_GIB" <<'PY'
import mmap, sys, time
n = int(sys.argv[1])
for rnd in ("first", "again"):
    maps, times = [], []
    for g in range(n):
        m = mmap.mmap(-1, 1 << 30, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)
        s = time.perf_counter()
        mv = memoryview(m)
        mv[::4096] = b"\1" * (1 << 18)
        times.append(round((time.perf_counter() - s) * 1000))
        maps.append((m, mv))
    print(f"TOUCH {rnd} ms_per_gib={times} total_ms={sum(times)}", flush=True)
    for m, mv in maps:
        mv.release(); m.close()
PY
  echo "TOUCHVM $(vm) $(mi)"
fi
# A sample every 2 s while the build runs.
( p=($(st)); while sleep 2; do c=($(st)); t=$(( c[0]+c[1]+c[2]+c[3]+c[4] - p[0]-p[1]-p[2]-p[3]-p[4] )); [ $t -gt 0 ] || t=1
  echo "S $(date +%s) usr=$(( (c[0]-p[0])*100/t )) sys=$(( (c[1]-p[1])*100/t )) idle=$(( (c[2]-p[2])*100/t )) io=$(( (c[3]-p[3])*100/t )) steal=$(( (c[4]-p[4])*100/t )) $(vm)$(mi)"; p=("${c[@]}"); done ) &
sampler=$!
[ "$TMP_ON_DISK" != 1 ] || umount -l /tmp
[ -z "$MGLRU" ] || echo "$MGLRU" > /sys/kernel/mm/lru_gen/enabled
echo "FACT lru_gen=$(cat /sys/kernel/mm/lru_gen/enabled 2>&1)"
echo "BUILD_START $(date +%s) swappiness=$(cat /proc/sys/vm/swappiness) root=$ROOT_DIR swaps=$(tail -n +2 /proc/swaps | tr -s ' ' | tr '\n' ';') zswap=$(cat /sys/module/zswap/parameters/enabled 2>/dev/null) tmp=$(df -m /tmp | tail -1 | tr -s ' ')"
BENCH_ROOT=$ROOT_DIR BENCH_PROVIDER=floo BENCH_REGION=unknown bash /root/dax-benchmark.sh > /root/build.log 2>&1
grep -E '^BENCH_(PHASE|FAIL|ERROR)' /root/build.log
grep -q '^BENCH_FAIL' /root/build.log && { echo FAILTAIL; grep -v '^BENCH_' /root/build.log | tail -40; df -m / /tmp /run/disk 2>&1; dmesg 2>/dev/null | tail -20; }
echo "BUILD_END $(date +%s) $(vm) swaps=$(tail -n +2 /proc/swaps | tr -s ' ' | tr '\n' ';')"
kill $sampler
