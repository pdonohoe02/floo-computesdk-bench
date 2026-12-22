# Runs inside a floo sandbox (scan-probe.mts): what an fs-io LIKE scan's time is made of.
cd /root
echo "FACT $(uname -r) nproc=$(nproc) mem=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)M thp=$(cat /sys/kernel/mm/transparent_hugepage/enabled)"
echo "FACT $(grep -m1 'model name' /proc/cpuinfo) model=$(awk '/^model\t/{print $3;exit}' /proc/cpuinfo) $(grep -m1 MHz /proc/cpuinfo) flags: $(grep -m1 ^flags /proc/cpuinfo | grep -oE '\b(fsrm|erms|fsrs|fzrm|invpcid|pcid|pdpe1gb|ibrs_enhanced|avx512f|smap)\b' | paste -sd' ')"
echo "FACT tmp: $(df -T /tmp | tail -1) $(grep ' / ' /proc/mounts)"
grep . /sys/devices/system/cpu/vulnerabilities/* | cut -d/ -f7- | grep -v 'Not affected' | sed 's/^/VULN /'
zcat /proc/config.gz 2>/dev/null | grep -E '^CONFIG_(AUDITSYSCALL|HARDENED_USERCOPY|INIT_ON|TRANSPARENT|PREEMPT|FORTIFY|DEBUG_|KASAN|LOCKDEP|HZ|SLUB_DEBUG|MITIGATION)' | paste -sd' ' | sed 's/^/CONFIG /'
gcc -O2 -w -o micro scan-micro.c && for i in 1 2; do echo "MICRO $(./micro | paste -sd' ')"; done
s() { awk '/^cpu /{print "steal_ticks="$9}' /proc/stat; }
r() { node scan-like.js 2>/dev/null | tail -2; }
echo "STEAL before $(s)"
L=warm r; L=base r; L=mmap MMAP=1 r; L=bigcache CACHE=64000 r; DB=/dev/shm/l.db L=shm r
T=/sys/kernel/mm/transparent_hugepage/enabled; was=$(sed 's/.*\[\(.*\)\].*/\1/' $T)
if echo always > $T; then L=thp r; L=thp-mmap MMAP=1 r; echo "$was" > $T; fi
L=malloc-huge GLIBC_TUNABLES=glibc.malloc.hugetlb=1 r
L=base-again r
echo "STEAL after $(s)"
(apt-get update -qq && apt-get install -y -qq linux-perf) >/dev/null 2>&1
if command -v perf >/dev/null; then
  perf record -e cpu-clock -F 2000 -o p.data node scan-like.js >/dev/null 2>&1
  perf report -i p.data --sort dso,symbol 2>/dev/null | grep -v '^#' | grep . | head -40 | sed 's/  *$//; s/^/PERF /'
fi
for m in default fsync large large; do BENCH_SUITE=fs-io BENCH_MODE=$m node fs-io-workload.js 2>/dev/null | tail -1 | sed "s/^/FSIO $m /"; done
