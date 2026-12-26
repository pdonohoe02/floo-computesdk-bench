# Runs inside an 8 vCPU sandbox (dax-probe.mts): where the DAX build's time goes, then the type check again under
# one guest setting at a time. Lines: FACT, DELTA (what /proc counted over a step), RUN, PERF.
T=/sys/kernel/mm/transparent_hugepage
snap() { { awk '/^cpu /{print "user",$2+$3;print "sys",$4;print "idle",$5;print "iowait",$6;print "irq",$7+$8;print "steal",$9} /^ctxt/{print "ctxt",$2} /^processes/{print "forks",$2}' /proc/stat
  grep -E '^(pgfault|pgmajfault|thp_fault_alloc|thp_fault_fallback|thp_collapse_alloc|pgpgin|pgpgout|nr_tlb_remote_flush|nr_tlb_local_flush_all|compact_stall|pgscan_direct) ' /proc/vmstat
  awk '/^(TLB|RES|CAL|LOC):/{s=0;for(i=2;i<=NF&&$i~/^[0-9]+$/;i++)s+=$i;sub(":","",$1);print "int_" $1,s}' /proc/interrupts
  awk '$1=="some"{split($5,a,"=");print "psi_cpu_us",a[2]}' /proc/pressure/cpu 2>/dev/null; awk '$1=="some"{split($5,a,"=");print "psi_io_us",a[2]}' /proc/pressure/io 2>/dev/null
  } > /tmp/snap.$1; }
delta() { echo "DELTA $3 $(awk 'NR==FNR{a[$1]=$2;next}{d=$2-a[$1]; if(d)printf "%s=%d ",$1,d}' /tmp/snap.$1 /tmp/snap.$2) mem_avail_mib=$(awk '/MemAvail/{print int($2/1024)}' /proc/meminfo)"; }
speed() { echo "SPEED $(date -u +%T) host=$(curl -s -m 5 https://checkip.amazonaws.com | sha256sum | cut -c1-2) $(for n in 1 1 $(nproc); do printf 'sha%s=%s ' $n $(openssl speed -multi $n -seconds 1 -bytes 65536 -evp sha256 2>/dev/null | tail -1 | awk '{print int($NF/1000)}'); done) $(python3 -c '
import hashlib, time
b = bytes(1 << 20); at = []
for _ in range(150):
    t = time.perf_counter()
    for _ in range(20): hashlib.sha256(b).digest()
    at.append(20 * 1.048576 / (time.perf_counter() - t))
print("slices", *[int(sorted(at)[int(q * 149)]) for q in (0, .1, .25, .5, .75, .9, 1)])')"; }
speed
case "${PLAN:-main}" in cpu0|xl*)
  echo "SIZE $(nproc) CPUs, $(awk '/^MemTotal/{print int($2/1024)}' /proc/meminfo) MiB; $(uname -v); huge pages $(cat /sys/kernel/mm/transparent_hugepage/enabled); $(grep ' /tmp ' /proc/mounts); swap $(tail -n +2 /proc/swaps | tr -s ' \t' ' '); $(grep '^oom_kill ' /proc/vmstat)"
  # the clock one CPU runs at, and how much of a core it gets each cycle
  cat > /tmp/core.c <<'C'
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <time.h>
static double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec+t.tv_nsec*1e-9;}
static int cmp(const void*a,const void*b){double x=*(double*)a,y=*(double*)b;return x<y?-1:x>y;}
#define T10(x) x x x x x x x x x x
int main(void){enum{N=300};static double g[N],w[N];
 for(int i=0;i<N;i++){double t=now();uint64_t x=3;long n=20000;
  __asm__ volatile("1:\n" T10(T10("imul %0,%0\n")) "dec %1\njnz 1b":"+r"(x),"+r"(n)::"cc");
  g[i]=20000*100*3.0/(now()-t)/1e9;
  t=now();n=100000;
  __asm__ volatile("1:\n" T10("add $1,%%r8\nadd $1,%%r9\nadd $1,%%r10\nadd $1,%%r11\nlea 1(%%rsi),%%rsi\nadd $1,%%rdi\n") "dec %0\njnz 1b":"+r"(n)::"cc","r8","r9","r10","r11","rsi","rdi");
  w[i]=100000*62.0/(now()-t)/1e9;}
 qsort(g,N,8,cmp);qsort(w,N,8,cmp);
 printf("clock GHz p10 %.2f p50 %.2f p90 %.2f max %.2f; adds a cycle p10 %.2f p50 %.2f p90 %.2f\n",g[N/10],g[N/2],g[N*9/10],g[N-1],w[N/10]/g[N/2],w[N/2]/g[N/2],w[N*9/10]/g[N/2]);}
C
  gcc -O2 -o /tmp/core /tmp/core.c && for n in 1 2 3; do echo "CORE $(date -u +%T.%N | cut -c1-12) $(/tmp/core)"; sleep 0.3; done; grep -m1 "model name" /proc/cpuinfo
  exit 0;; prep*)
  # What the first step waits for: apt's package lists fetched, read and used, with none kept, and again with them kept.
  export DEBIAN_FRONTEND=noninteractive TIMEFORMAT='%R s, user %U, sys %S'
  P="bash build-essential ca-certificates curl git python3 python3-setuptools unzip"
  cat /etc/os-release | head -1; ls /var/lib/apt/lists | wc -l; cat /etc/apt/apt.conf.d/* | grep -v '^#' | grep . | sed 's/^/CONF /'; dpkg -l python3-setuptools unzip 2>&1 | tail -2 | sed 's/^/HAS /'
  seen() { python3 -c '
import os, sys, time, collections
n = collections.Counter(); first = {}; last = {}; t0 = time.time(); me = os.getpid()
while not os.path.exists("/tmp/seen.stop"):
    t = time.time() - t0
    for p in filter(str.isdigit, os.listdir("/proc")):
        if int(p) < 300 and int(p) != 1 or int(p) == me: continue
        try: f = open("/proc/%s/stat" % p).read()
        except OSError: continue
        if f[f.rindex(")") + 2] in "RD": k = open("/proc/%s/cmdline" % p).read().replace("\0", " ")[:60]; n[k] += 1; first.setdefault(k, t); last[k] = t
    time.sleep(0.01)
for k, c in n.most_common(14): print("BUSY %4d looks, %.2f to %.2f s: %s" % (c, first[k], last[k], k))'; }
  step() { rm -f /tmp/seen.stop; [ "$1" = look ] && { seen & sleep 0.2; }; w=$1; shift; echo "PREP $w: $* : $( { time "$@" > /tmp/out.txt 2>&1; } 2>&1 )"; touch /tmp/seen.stop; wait; }
  for i in 1 2 3; do for u in http://deb.debian.org/debian/dists/bookworm/InRelease http://deb.debian.org/debian/dists/bookworm/main/binary-amd64/Packages.xz; do curl -s -o /tmp/f -w "NET %{http_code} %{size_download} bytes connect %{time_connect} first %{time_starttransfer} total %{time_total}\n" $u; done; done
  echo "XZ $( { time xz -dc /tmp/f > /tmp/g; } 2>&1 ) $(stat -c %s /tmp/g) bytes"; echo "SHA $( { time sha256sum /tmp/g; } 2>&1 | tail -1 )"
  if [ "$PLAN" = prep1 ]; then step look apt-get update -qq; step look apt-get install -y -qq $P; else step plain apt-get update -qq; step plain apt-get install -y -qq $P; fi
  tail -5 /tmp/out.txt | sed 's/^/OUT /'; du -sm /var/lib/apt/lists /var/cache/apt | sed 's/^/SIZE /'
  step plain apt-get update -qq; step plain apt-get install -y -qq $P; step plain apt-get update -qq; step plain apt-get install -y -qq $P
  dpkg -r --force-depends python3-setuptools > /dev/null 2>&1; step plain apt-get install -y -qq $P; exit 0;; live*)
  # What a customer's new sandbox of this size has by itself, and one whole build in it with nothing set by hand.
  echo "LIVE $(uname -v) | $(cat $T/enabled) | $(grep ' /tmp ' /proc/mounts) | $(grep -oE 'selinux=[0-9]|nopvspin' /proc/cmdline | tr '\n' ' ') | $(tail -n +2 /proc/swaps | tr -s ' \t' ' ')"
  v() { awk '/^(thp_fault_alloc|thp_fault_fallback|oom_kill|zswpout|zswpin) /{printf "%s=%s ",$1,$2}' /proc/vmstat; }
  N=${PLAN#live}; N=${N%%-*}; [ "$N" != old ] || { N=511; echo madvise > $T/enabled; mount -o remount,huge=never /tmp; echo "LIVE as before the release: $(cat $T/enabled)"; }; [ "$N" != fix ] || { N=511; echo madvise > $T/enabled; echo "LIVE programs in 4 KiB pages, /tmp as released: $(cat $T/enabled)"; }; [ "$N" != mid ] || { N=511; echo madvise > $T/enabled; echo always > $T/hugepages-64kB/enabled; echo "LIVE 64 KiB pages for programs, /tmp as released: $(cat $T/enabled $T/hugepages-64kB/enabled | tr '\n' ' ')"; }; [ "$N" != sw ] || { N=511; sysctl -w vm.swappiness=150; }; [ "$N" != shr ] || { N=511; sysctl -w vm.swappiness=150; echo Y > /sys/module/zswap/parameters/shrinker_enabled; echo "LIVE zswap moves cold pages on to the disk: $(cat /sys/module/zswap/parameters/shrinker_enabled)"; }; [ "$N" = 511 ] || echo $N > $T/khugepaged/max_ptes_none; echo "LIVE max_ptes_none=$(cat $T/khugepaged/max_ptes_none) underused=$(cat $T/split_underused_thp $T/shrink_underused 2>/dev/null | tr '\n' ' ') scan=$(cat $T/khugepaged/pages_to_scan)/$(cat $T/khugepaged/scan_sleep_millisecs)"
  (while sleep 0.5; do echo "$(date +%s.%N | cut -c7-12) $(awk '/^(MemTotal|MemFree|MemAvailable|Shmem|AnonPages|AnonHugePages|Zswapped|Zswap):/{printf "%d ",$2/1024} /^SwapTotal/{t=$2} /^SwapFree/{f=$2} END{print int((t-f)/1024)}' /proc/meminfo) $(pgrep -c tsgo) $(grep -ac BENCH_PHASE /tmp/w.log 2>/dev/null)"; done) > /tmp/each & K=$!
  s=$(date +%s%N); BENCH_PROVIDER=floo bash /tmp/dax-benchmark.sh > /tmp/w.log 2>&1; rc=$?
  kill $K; echo "LIVE peak $(awk '{for(i=2;i<=NF;i++){if(NR==1||$i>M[i])M[i]=$i; if(NR==1||$i<m[i])m[i]=$i}} END{print "total",M[2],"min_total",m[2],"min_free",m[3],"min_avail",m[4],"at most: anon",M[5]"/"M[6]"/"M[7]"/"M[8]"/"M[9]"/"M[10]"/"M[11]}' /tmp/each)"; awk 'NR%6==0{printf "%s:%s/%s/%s/%s/%s ", $1,$3,$5,$6,$9+0,$11}' /tmp/each | sed 's/^/EACH3S /'; echo; head -1 /tmp/each | sed 's/^/COLS total free avail zswap zswapped anon shmem anonhuge?: /'; grep -E '^(thp_split_page|thp_underused_split_page|thp_collapse_alloc|thp_deferred_split_page|pgsteal_direct|allocstall_normal|allocstall_movable|workingset_refault_anon|swap_ra) ' /proc/vmstat | tr '\n' ' ' | sed 's/^/VMST /'; echo
  grep -a BENCH_PHASE /tmp/w.log | cut -f2 > /tmp/names; awk 'NR==FNR{name[NR-1]=$1;next} {p=$12+0; if($7>a[p])a[p]=$7; if($8>f[p])f[p]=$8; if($5>z[p])z[p]=$5; if($10>s[p])s[p]=$10; if(!(p in m)||$4<m[p])m[p]=$4} END{for(p=0;p<20;p++)if(p in m)printf "PHASE %s MiB: programs %d, /tmp %d, compressed %d, swapped %d, available at least %d\n",name[p]?name[p]:"after",a[p],f[p],z[p],s[p],m[p]}' /tmp/names /tmp/each
  echo "LIVE rc=$rc whole=$(( ($(date +%s%N)-s)/1000000 )) $(grep -a BENCH_PHASE /tmp/w.log | cut -f2,3 | tr '\t\n' '= ') $(v)"; exit $rc;; musl*)
  # musl's own lock (its malloc takes it), by N threads of short work: as it is, and with the wait looked at again
  # just before it queues, as a kernel that reads the futex before it takes its bucket's lock would.
  cat > /tmp/ml.c <<'C'
#define _GNU_SOURCE
#include <limits.h>
#include <linux/futex.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
static _Atomic int L __attribute__((aligned(64))), Q __attribute__((aligned(64))); static int mode, in, out; static long each; static _Atomic long waits, slept, wakes, woke, early;
static int cas(int e, int v) { atomic_compare_exchange_strong(&L, &e, v); return e; }
static void lock(void) {
  int c = cas(0, INT_MIN + 1); if (!c) return;
  for (int i = 0; i < 10; i++) { if (c < 0) c -= INT_MIN + 1; int v = cas(c, INT_MIN + (c + 1)); if (v == c) return; c = v; }
  c = atomic_fetch_add(&L, 1) + 1;
  for (;;) {
    if (c < 0) {
      waits++;
      if (mode == 2) { Q++; if (syscall(SYS_getppid), atomic_load(&L) != c) early++; else if (!syscall(SYS_futex, &L, FUTEX_WAIT_PRIVATE, c, 0)) slept++; Q--; }
      else if (mode == 1 && (syscall(SYS_getppid), atomic_load(&L) != c)) early++;
      else if (!syscall(SYS_futex, &L, FUTEX_WAIT_PRIVATE, c, 0)) slept++;
      c -= INT_MIN + 1; }
    int v = cas(c, INT_MIN + c); if (v == c) return; c = v; } }
static void unlock(void) { if (atomic_fetch_add(&L, -(INT_MIN + 1)) != INT_MIN + 1) { if (mode == 2 && !atomic_load(&Q)) { syscall(SYS_getppid); return; } wakes++; if (syscall(SYS_futex, &L, FUTEX_WAKE_PRIVATE, 1) > 0) woke++; } }
static volatile char shared[4096];
static void *work(void *a) { unsigned x = (long)a + 1; for (long i = 0; i < each; i++) { lock(); for (int k = 0; k < in; k++) shared[(k * 64) & 4095]++; unlock(); for (int k = 0; k < out; k++) x = x * 1103515245 + 12345; } return (void *)(long)x; }
int main(int c, char **v) { mode = atoi(v[1]); int n = atoi(v[2]); in = atoi(v[3]); out = atoi(v[4]); each = 1600000 / n; pthread_t t[64]; struct timespec a, b; clock_gettime(CLOCK_MONOTONIC, &a);
  for (long i = 0; i < n; i++) pthread_create(t + i, 0, work, (void *)i); for (int i = 0; i < n; i++) pthread_join(t[i], 0);
  clock_gettime(CLOCK_MONOTONIC, &b); struct rusage r; getrusage(RUSAGE_SELF, &r);
  printf("MUSL mode=%d threads=%d in=%d out=%d wall=%.2f user=%.2f sys=%.2f waits=%ld slept=%ld early=%ld wakes=%ld woke=%ld\n", mode, n, in, out, b.tv_sec - a.tv_sec + (b.tv_nsec - a.tv_nsec) / 1e9, r.ru_utime.tv_sec + r.ru_utime.tv_usec / 1e6, r.ru_stime.tv_sec + r.ru_stime.tv_usec / 1e6, waits, slept, early, wakes, woke); return 0; }
C
  gcc -O2 -pthread -o /usr/lib/ml /tmp/ml.c || exit 1
  zcat /proc/config.gz | grep -E 'KPROBE|KEXEC|LIVEPATCH|BPF_SYSCALL|MODULES=|PREEMPT|HZ='; cat /proc/cmdline; grep -c . /proc/interrupts
  for w in "10 100" "20 400" "40 100"; do for r in 1 2; do for m in 0 1 2; do /usr/lib/ml $m 8 $w; done; done; /usr/lib/ml 0 1 $w; /usr/lib/ml 0 2 $w; done; exit 0;; dry*)
  # The build tool's first seconds alone (it lists its tasks and hashes their files, and runs none), again and again,
  # with its process's futex hash as the kernel makes it, larger, or the machine's one.
  sed '/^if ! phase typecheck/,$d' /tmp/dax-benchmark.sh > /tmp/early.sh; BENCH_KEEP_ROOT=true BENCH_PROVIDER=floo bash /tmp/early.sh 2>/dev/null | grep -a BENCH_PHASE
  cat > /tmp/slots.c <<'C'
#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/ptrace.h>
#include <sys/user.h>
#include <sys/wait.h>
#include <unistd.h>
/* slots N program...: run it with prctl(PR_FUTEX_HASH, PR_FUTEX_HASH_SET_SLOTS, N) made by itself as it starts. */
int main(int c, char **v) {
  int st; pid_t p = fork(); if (!p) { ptrace(PTRACE_TRACEME, 0, 0, 0); execv(v[2], v + 2); _exit(127); }
  waitpid(p, &st, 0); struct user_regs_struct o, r; ptrace(PTRACE_GETREGS, p, 0, &o); r = o;
  long w = ptrace(PTRACE_PEEKTEXT, p, o.rip, 0); ptrace(PTRACE_POKETEXT, p, o.rip, (w & ~0xffffL) | 0x050f);
  r.rax = 157; r.rdi = 78; r.rsi = 1; r.rdx = atol(v[1]); r.r10 = 0; r.r8 = 0; ptrace(PTRACE_SETREGS, p, 0, &r);
  ptrace(PTRACE_SINGLESTEP, p, 0, 0); waitpid(p, &st, 0); ptrace(PTRACE_GETREGS, p, 0, &r);
  if ((long)r.rax) fprintf(stderr, "SLOTS refused %ld\n", (long)r.rax);
  ptrace(PTRACE_POKETEXT, p, o.rip, w); ptrace(PTRACE_SETREGS, p, 0, &o); ptrace(PTRACE_DETACH, p, 0, 0);
  waitpid(p, &st, 0); return WEXITSTATUS(st); }
C
  gcc -O2 -o /usr/lib/slots /tmp/slots.c || exit 1
  cd /tmp/opencode-provider-benchmark/repo || exit 1; B=$(ls -d $PWD/node_modules/.bun/@turbo+linux-64@*/node_modules/@turbo/linux-64/bin/turbo | head -1); file $B 2>/dev/null; export TURBO_TELEMETRY_DISABLED=1 PATH=$(dirname $(find /tmp/opencode-provider-benchmark -name bun -type f -perm -u+x | head -1)):$PATH
  one() { l=$1; shift; TIMEFORMAT='%R wall, %U user, %S sys'; t=$( { time "$@" typecheck --dry=json > /tmp/dry.out 2>/tmp/dry.err; } 2>&1 ); echo "DRY $l $t $(grep -m1 SLOTS /tmp/dry.err) $(wc -c < /tmp/dry.out)"; }
  one first $B; tail -3 /tmp/dry.err
  for i in 1 2 3 4 5; do one plain $B; one slots0 /usr/lib/slots 0 $B; one slots1024 /usr/lib/slots 1024 $B; one slots16 /usr/lib/slots 16 $B; RAYON_NUM_THREADS=4 one rayon4 $B; RAYON_NUM_THREADS=2 one rayon2 $B; one cpu4 taskset -c 0-3 $B; one cpu1 taskset -c 0 $B; done
  (apt-get update -qq; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq strace linux-perf) >/dev/null 2>&1; PERF=$(ls /usr/bin/perf* | head -1); echo 0 > /proc/sys/kernel/kptr_restrict; echo -1 > /proc/sys/kernel/perf_event_paranoid
  strace -f -q -o /root/st $B typecheck --dry=json > /dev/null 2>&1
  python3 - <<'PY'
import collections, re
c = collections.Counter(); a = collections.Counter(); r = collections.Counter(); ops = collections.Counter()
for l in open("/root/st", errors="replace"):
    m = re.search(r"^\d+ +(\w+)\(", l)
    if m: c[m.group(1)] += 1
    m = re.search(r"futex\((0x\w+), (\w+)", l)
    if m: a[m.groups()] += 1; ops[m.group(2)] += 1
    m = re.search(r"FUTEX_WAKE_PRIVATE, \d+\) += (\d+)", l)
    if m: r["woke " + m.group(1)] += 1
print("CALLS", c.most_common(16)); print("FUTEX", ops, r.most_common(4), len(a), "addresses", a.most_common(12))
PY
  $PERF record -q -e cpu-clock -g -F 499 -a -o /root/p.data $B typecheck --dry=json > /dev/null 2>&1
  $PERF report -i /root/p.data --no-children --comm turbo --sort sym -g none 2>/dev/null | grep -v '^#' | grep . | head -40 | sed 's/^/TOP /'
  $PERF report -i /root/p.data --children --comm turbo --sort sym -g none 2>/dev/null | grep -v '^#' | grep '\[k\]' | head -50 | sed 's/^/INCL /'; exit 0;; turbo*)
  # What the build tool does while the type check runs: its CPU time by the second, its threads, and which locks it waits for.
  apt-get update -qq; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq strace >/dev/null 2>&1; rm -rf /var/lib/apt/lists/*; grep -E 'PRETTY' /etc/os-release; uname -r; zcat /proc/config.gz 2>/dev/null | grep -E 'FUTEX|PARAVIRT_SPIN|FTRACE_SYSC|NR_CPUS='
  echo always > $T/enabled; mount -o remount,huge=within_size /tmp
  cat > /root/look.py <<'PY'
import collections, os, re, subprocess, time
def pids():
    for p in filter(str.isdigit, os.listdir("/proc")):
        try:
            if open("/proc/%s/comm" % p).read().strip() == "turbo" and len(os.listdir("/proc/%s/task" % p)) > 2: yield p
        except OSError: pass
while not (ps := list(pids())): time.sleep(0.02)
p = max(ps, key=int); t0 = time.time(); last = None
print("TURBO", p, open("/proc/%s/cmdline" % p).read().replace("\0", " ")[:200], flush=True)
def cpu():
    f = open("/proc/%s/stat" % p).read(); f = f[f.rindex(")") + 2:].split(); return int(f[11]), int(f[12])
def threads():
    n = collections.Counter()
    for t in os.listdir("/proc/%s/task" % p):
        try:
            f = open("/proc/%s/task/%s/stat" % (p, t)).read(); g = f[f.rindex(")") + 2:].split(); n[f[f.index("(") + 1:f.rindex(")")]] += int(g[11]) + int(g[12])
        except OSError: pass
    return dict(n.most_common(6))
i = 0
try:
    while True:
        now = cpu(); al = [int(x) for x in open("/proc/stat").readline().split()[1:5]]
        if last: print("TURBO +%2d s user %3d sys %3d ticks, idle %d, threads %s" % (time.time() - t0, now[0] - last[0][0], now[1] - last[0][1], al[3] - last[1][3], threads() if i % 4 == 0 else ""), flush=True)
        last = now, al; i += 1
        if i in (4, 14):
            subprocess.run(["timeout", "-s", "INT", "0.6", "strace", "-f", "-q", "-o", "/root/st%d" % i, "-p", p], stderr=subprocess.DEVNULL)
            c = collections.Counter(); a = collections.Counter(); r = collections.Counter()
            for l in open("/root/st%d" % i):
                m = re.search(r"\d+ +(?:<\.\.\. )?(\w+)", l); c[m.group(1) if m else "?"] += 1
                m = re.search(r"futex\((0x\w+), (\w+), (\d+)", l)
                if m: a[m.groups()] += 1
                if (m := re.search(r"FUTEX_WAKE_PRIVATE, \d+\) += (\d+)", l)): r["woke " + m.group(1)] += 1
            print("STRACE", c.most_common(8), a.most_common(12), r.most_common(4), flush=True)
        time.sleep(1)
except OSError: print("TURBO ended", threads if False else "")
PY
  python3 /root/look.py > /root/look.txt 2>&1 & BENCH_PROVIDER=floo bash /tmp/dax-benchmark.sh 2>/dev/null | grep -a BENCH_PHASE; sleep 1.5; cat /root/look.txt; exit 0;; where*|stacks*)
  # A whole build with 2 MiB pages while perf looks at every CPU 249 times a second: what the kernel does in each step.
  gcc -v >/dev/null 2>&1; cat > /tmp/keep.c <<'C'
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdarg.h>
#include <sys/prctl.h>
int prctl(int o, ...) { va_list v; va_start(v, o); unsigned long a = va_arg(v, unsigned long), b = va_arg(v, unsigned long), c = va_arg(v, unsigned long), d = va_arg(v, unsigned long); va_end(v);
  if (o == PR_SET_THP_DISABLE) return 0;
  return ((int (*)(int, ...))dlsym(RTLD_NEXT, "prctl"))(o, a, b, c, d); }
C
  gcc -O2 -shared -fPIC -o /usr/lib/keep.so /tmp/keep.c -ldl || exit 1
  apt-get update -qq; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq linux-perf >/dev/null 2>&1; rm -rf /var/lib/apt/lists/*; PERF=$(ls /usr/bin/perf* | head -1); $PERF --version
  mount -o remount,huge=within_size /tmp; echo always > $T/enabled; echo 0 > /proc/sys/kernel/kptr_restrict; echo -1 > /proc/sys/kernel/perf_event_paranoid
  mono() { python3 -c 'import time; print("%.3f" % time.clock_gettime(time.CLOCK_MONOTONIC))'; }
  case $PLAN in stacks*) EV='-e cpu-clock:k -g';; *) EV='-e cpu-clock';; esac
  $PERF record -q -k CLOCK_MONOTONIC $EV -F 249 -a -o /root/perf.data sleep 600 > /dev/null 2>&1 & sleep 1.5
  b=$(mono); echo "$b begin" > /root/marks
  LD_PRELOAD=/usr/lib/keep.so BENCH_PROVIDER=floo stdbuf -oL bash /tmp/dax-benchmark.sh 2>/tmp/err.log | while IFS= read -r l; do case "$l" in BENCH_PHASE*|BENCH_DISK*) echo "$(mono) $(echo "$l" | tr '\t' ' ')" >> /root/marks; echo "VM $(echo "$l" | cut -f2) $(awk '/^(thp_fault_alloc|thp_fault_fallback|thp_split_page|thp_swpout|thp_collapse_alloc|compact_stall|zswpout|zswpin|pgfault|pgsteal_direct|pgsteal_kswapd) /{printf "%s=%s ",$1,$2}' /proc/vmstat) $(awk '/^(AnonPages|MemFree|Shmem|AnonHugePages):/{printf "%s=%d ",$1,$2/1024}' /proc/meminfo)" >> /root/vm;; esac; done
  echo "$(mono) BENCH_PHASE cleanup 0" >> /root/marks; pkill -INT perf; sleep 3; sed 's/^/MARK /' /root/marks; cat /root/vm
  awk 'NR>1{print p, $1, $2"_"$3} {p=$1}' /root/marks | while read -r from to name; do echo "STEP $name $(awk -v a=$from -v b=$to 'BEGIN{printf "%.2f", b-a}') s"
    awk -v a=$from -v b=$to 'BEGIN{exit !(b-a>0.25)}' || continue
    case $PLAN in stacks*) # who called into a wait for a lock, a cleared page or a message to other CPUs
      $PERF script -i /root/perf.data --time $from,$to -F comm,ip,sym 2>/dev/null | python3 -c '
import collections, sys
skip = ("asm_", "sysvec", "entry_SYSCALL", "do_syscall", "x64_sys_call", "__hrtimer", "hrtimer", "perf_", "irq_", "__sysvec", "ret_from")
K = {"lock": ("spin_lock_slow", "kvm_wait", "rwsem_spin", "osq_lock"), "clear": ("clear_page", "copy_page", "copy_mc", "clear_huge"), "ipi": ("smp_call_function",)}
n = {k: collections.Counter() for k in K}; w = {k: collections.Counter() for k in K}; total = 0; leaf = collections.Counter()
def one(comm, st):
    global total
    st = [x for x in st if not x.startswith(skip)]
    if not st or "default_idle" in " ".join(st) or "haltpoll" in " ".join(st) : return
    total += 1; leaf[st[0]] += 1
    for k, pats in K.items():
        if any(p in x for x in st[:4] for p in pats): n[k][" < ".join(st[:9])] += 1; w[k][comm] += 1
comm, st = "", []
for l in sys.stdin:
    l = l.rstrip()
    if not l: one(comm, st); st = []
    elif l[0] not in " \t" : comm = l.strip()
    elif len(l.split()) > 1: st.append(l.split()[1].split("+")[0])
    else: comm = l.strip()
one(comm, st)
s = lambda x: "%.2f" % (x / 249)
print("  KERNEL", s(total), "CPU s; leaves", ", ".join("%s %s" % (k, s(v)) for k, v in leaf.most_common(16)))
for k in K:
    print("  %s %s by %s" % (k, s(sum(n[k].values())), ", ".join("%s %s" % (a, s(v)) for a, v in w[k].most_common(5))))
    for t, v in n[k].most_common(10): print("    %s %s" % (s(v), t))'; continue;; esac
    $PERF script -i /root/perf.data --time $from,$to -F comm,ip,sym 2>/dev/null | python3 -c '
import collections, re, sys
G = [("selinux", "selinux|^avc_|^security_"), ("spinlock wait", "pv_queued_spin_lock_slow|pv_wait|kvm_wait"), ("spinlock", "spin_|queued_spin"), ("memcg", "memcg|mem_cgroup|charge|obj_cgroup"),
  ("swap", "lzo|zswap|^zs_|swap|zspage"), ("clear or copy page", "clear_page|copy_page|copy_mc|copy_folio|_copy_to|_copy_from|memset|memcpy"), ("list check", "_valid_or_report"), ("fsnotify, audit", "fsnotify|audit"),
  ("ipi, tlb", "smp_call|flush_|ipi|tlb"), ("slab", "slab|kmem_cache|kfree|kmalloc"), ("rcu", "rcu"), ("syscall entry", "do_syscall|entry_|exit_to_user"), ("path lookup", "d_lookup|path|dentry|dput|lockref|filldir|readdir"), ("fault, map", "fault|zap_|vma|mas_|filemap_map|next_upto|pte")]
c = collections.Counter(); idle = user = 0; other = collections.Counter(); byc = collections.Counter()
for l in sys.stdin:
    f = l.split()
    if len(f) < 3: continue
    m = re.search(r"\s([0-9a-f]{8,16}) (.*)$", l)
    if not m: continue
    comm, ip, sym = l[:m.start()].strip(), m.group(1), m.group(2).strip()
    if comm == "swapper" and re.search("idle|halt", sym): idle += 1; continue
    if not ip.startswith("ffff"): user += 1; continue
    for name, pat in G:
        if re.search(pat, sym):
            c[name] += 1
            if name[:5] == "clear": other["=" + sym] += 1
            break
    else: c["other"] += 1; other[sym] += 1
    byc[comm] += 1
s = lambda n: "%.2f" % (n / 249)
print("  CPUSEC idle", s(idle), "programs", s(user), "kernel", s(sum(c.values())), "|", ", ".join("%s %s" % (k, s(n)) for k, n in c.most_common()))
print("  OTHER", ", ".join("%s %s" % (k, s(n)) for k, n in other.most_common(12))); print("  WHO", ", ".join("%s %s" % (k, s(n)) for k, n in byc.most_common(8)))'; done
  exit 0;; smt*)
  # Do this sandbox's own vCPUs get a physical core each? One sha256 pinned to each of n vCPUs, 4 s at a time.
  for round in 1 2 3; do for n in 1 8 4 8; do for k in 1 2; do
    b=$(awk '/^cpu /{print $9}' /proc/stat); rm -f /tmp/v.*
    for i in $(seq 0 $((n-1))); do taskset -c $i openssl speed -seconds 4 -bytes 65536 -evp sha256 -mr 2>/dev/null | awk -F: '/^\+F/{printf "%d", $NF/1e6}' > /tmp/v.$i & done; wait
    echo "VCPU $(date -u +%T) busy=$n each=$(for i in $(seq 0 $((n-1))); do printf "%s " "$(cat /tmp/v.$i)"; done)MB/s steal=$(( $(awk '/^cpu /{print $9}' /proc/stat)-b ))"
  done; done; done; exit 0;; cpu[1-9])
  stl() { awk '/^cpu /{print $9}' /proc/stat; }
  for r in 1; do for n in 1 8; do a=$(stl); o=$(openssl speed -multi $n -seconds 2 -bytes 1048576 -evp sha256 2>/dev/null | tail -1 | awk '{print $NF}'); echo "CPU r$r n=$n MBps_each=$(echo "$o" | tr -d k | awk -v n=$n '{printf "%d",$1/1000/n}') steal_ticks=$(( $(stl)-a ))"; done; done
  python3 - <<'PY'
import mmap, os, time
def touch(gib, procs):
    s = time.perf_counter(); kids = []
    for _ in range(procs):
        pid = os.fork()
        if not pid:
            for g in range(gib):
                m = mmap.mmap(-1, 1 << 30, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS); mv = memoryview(m); mv[::4096] = b"\1" * (1 << 18); globals().setdefault("keep", []).append((m, mv))
            os._exit(0)
        kids.append(pid)
    for k in kids: os.waitpid(k, 0)
    return (time.perf_counter() - s) * 1000
for label in ("first", "again", "again"):
    print("TOUCH %s 8 procs x 1 GiB ms=%.0f" % (label, touch(1, 8)), flush=True)
for w in range(3, 14, 3): print("TOUCH 8 procs, %d GiB in all ms=%.0f" % (w, touch(1, w) if w < 9 else touch(1, w)), flush=True)
print("TOUCH first-ish 1 proc x 4 GiB ms=%.0f" % touch(4, 1)); print("TOUCH again 1 proc x 4 GiB ms=%.0f" % touch(4, 1))
PY
  exit 0;; esac
case "${PLAN:-main}" in stall*)
  # Which connections the install waits on while no CPU is busy, and how long apt takes with its lists there.
  apt-get install -y -qq iproute2 >/dev/null 2>&1 || { apt-get update -qq && apt-get install -y -qq iproute2 >/dev/null 2>&1; }
  ms() { local s=$(date +%s%N); "$@" >/dev/null 2>&1; echo "APT $(( ($(date +%s%N)-s)/1000000 )) ms: $*"; }
  export DEBIAN_FRONTEND=noninteractive
  ls /var/lib/apt/lists | wc -l; du -sm /var/lib/apt/lists /var/cache/apt; rm -rf /var/lib/apt/lists/* /var/cache/apt/*.bin
  P="bash build-essential ca-certificates curl git python3 python3-setuptools unzip"
  ms apt-get update -qq; ms apt-get install -y -qq $P; ms apt-get update -qq; ms apt-get install -y -qq $P
  sysctl net.ipv4.tcp_rmem net.core.rmem_max net.ipv4.tcp_congestion_control net.ipv4.tcp_moderate_rcvbuf net.ipv4.tcp_window_scaling | sed 's/^/FACT /'
  sed '/^if ! phase typecheck/,$d' /tmp/dax-benchmark.sh > /tmp/early.sh
  (while [ ! -e /tmp/early.done ]; do sleep 0.2; if pgrep -x bun >/dev/null; then echo "SS $(date +%s.%2N)"; ss -tnHi state established | paste - - | awk '{r=$2; p=$4; b="";rt="";sp=""; for(i=1;i<=NF;i++){if($i~/^bytes_received:/)b=substr($i,16);if($i~/^rtt:/)rt=$i;if($i~/^rcv_space:/)sp=$i;if($i~/^rcv_rtt:/)sp=sp" "$i;if($i~/^lastrcv:/)sp=sp" "$i} if(b>20000)print "  "p,b,rt,sp}' | sort -k2 -rn | head -14; fi; done) > /tmp/ss.log &
  BENCH_PROVIDER=floo BENCH_KEEP_ROOT=true bash /tmp/early.sh 2>/tmp/err.log | grep -E BENCH_PHASE | while IFS= read -r l; do echo "$(date +%s.%2N) $l"; done; touch /tmp/early.done; wait
  # Bytes each connection got since the look before, while it ran.
  awk '/^SS/{t=$2;next}{k=$1;d=$2-last[k];last[k]=$2;if(d>30000)print "CONN",t,k,"kb="int(d/1000),$3,$4,$5,$6}' /tmp/ss.log | head -400
  for h in $(awk '/^  /{split($1,a,":");print a[1]}' /tmp/ss.log | sort | uniq -c | sort -rn | head -12 | awk '{print $2}'); do echo "HOST $h $(timeout 3 openssl s_client -connect $h:443 </dev/null 2>/dev/null | openssl x509 -noout -subject 2>/dev/null)"; done
  grep -oE '"(https?|git\+ssh|git\+https)://[^/"]+' $(find /tmp/opencode-provider-benchmark/repo -maxdepth 1 -name bun.lock) | sort | uniq -c | sort -rn | head | sed 's/^/LOCK /'
  exit 0;; install*)
  # What each step before the type check waits for: every 200 ms the network's bytes, busy CPUs and what runs.
  sed '/^if ! phase typecheck/,$d' /tmp/dax-benchmark.sh > /tmp/early.sh
  python3 - <<'PY' &
import os, time
T0 = time.time()
def net():
    return sum(int(l.split(":")[1].split()[0]) for l in open("/proc/net/dev").readlines()[2:] if not l.strip().startswith("lo"))
def disk():
    return sum(int(l.split()[5]) for l in open("/proc/diskstats") if l.split()[2].startswith("vd")) * 512
def cpu():
    v = [int(x) for x in open("/proc/stat").readline().split()[1:9]]; return sum(v) - v[3] - v[4]
def procs():
    out = {}
    for p in filter(str.isdigit, os.listdir("/proc")):
        try:
            f = open(f"/proc/{p}/stat").read(); name = f[f.index("(") + 1:f.rindex(")")]; r = f[f.rindex(")") + 2:].split()
            if int(r[1]) != 2 and int(p) != os.getpid(): out[int(p)] = (name, int(r[11]) + int(r[12]))
        except OSError: pass
    return out
n, d, c, p = net(), disk(), cpu(), procs()
while not os.path.exists("/tmp/early.done"):
    time.sleep(0.2); n2, d2, c2, p2 = net(), disk(), cpu(), procs()
    use = {}
    for pid, (name, t) in p2.items():
        use[name] = use.get(name, 0) + t - p.get(pid, (0, 0))[1]
    top = " ".join(f"{k}:{v}" for k, v in sorted(use.items(), key=lambda x: -x[1])[:5] if v)
    print(f"LINE {time.time():.2f} net_mb={(n2-n)/1e6:.1f} disk_mb={(d2-d)/1e6:.1f} ticks={c2-c} {top} live={','.join(sorted({v[0] for k, v in p2.items() if k not in p}))[:80]}", flush=True)
    n, d, c, p = n2, d2, c2, p2
PY
  BENCH_PROVIDER=floo BENCH_KEEP_ROOT=true PS4='+T ${EPOCHREALTIME} ' bash -x /tmp/early.sh 2>/tmp/x.log | while IFS= read -r l; do echo "$(date +%s.%2N) $l"; done
  touch /tmp/early.done; wait
  grep -E '^\+*T [0-9.]+ (run_priv|apt-get|env|sudo|curl|tar|unzip|git|bun|du|rm|sync|sh|node)' /tmp/x.log | cut -c1-170 | sed 's/^/STEP /'
  grep -vE '^\+*T ' /tmp/x.log | tail -20 | sed 's/^/ERR /'
  exit 0;; edges*)
  # The whole script as it is, each command of its own that took 40 ms or more: what no phase counts too.
  { head -1 /tmp/dax-benchmark.sh; echo "PS4='+T \${EPOCHREALTIME} '; set -x"; tail -n +2 /tmp/dax-benchmark.sh; } > /tmp/edges.sh
  s=$(date +%s%N); BENCH_PROVIDER=floo bash /tmp/edges.sh 2>/tmp/x.log | grep -E 'BENCH_PHASE'; echo "RUN bench_ms=$(( ($(date +%s%N)-s)/1000000 ))"
  awk '/^\+*T [0-9.]+ /{t=$2; if(c!=""&&t-p>=0.04)printf "EDGE %6.0f ms %s\n",(t-p)*1000,c; p=t; $1="";$2=""; c=substr($0,1,150)} END{print "EDGE last",c}' /tmp/x.log
  exit 0;; tmpfs:*)
  # The whole build with /tmp's files in huge pages where they are large enough, or not (its default).
  mount -o remount,huge=${PLAN#tmpfs:} /tmp; grep ' /tmp ' /proc/mounts; m() { awk '/^(MemAvailable|Shmem|ShmemHugePages):/{printf "%s%d ",$1,$2/1024}' /proc/meminfo; }
  BENCH_KEEP_ROOT=true BENCH_PROVIDER=floo stdbuf -oL bash /tmp/dax-benchmark.sh 2>/dev/null | while IFS= read -r l; do case "$l" in BENCH_PHASE*) echo "HUGE ${PLAN#tmpfs:} $l $(m)";; esac; done
  s=$(date +%s%N); du -skx /tmp/opencode-provider-benchmark; echo "HUGE ${PLAN#tmpfs:} du $(( ($(date +%s%N)-s)/1000000 ))"; s=$(date +%s%N); rm -rf /tmp/opencode-provider-benchmark; echo "HUGE ${PLAN#tmpfs:} rm $(( ($(date +%s%N)-s)/1000000 ))"
  exit 0;; fresh:*)
  # One whole build in a new sandbox with 2 MiB pages, as a rated one has: how much of its CPU time others took.
  cat > /tmp/keep.c <<'C'
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdarg.h>
#include <sys/prctl.h>
int prctl(int o, ...) { va_list v; va_start(v, o); unsigned long a = va_arg(v, unsigned long), b = va_arg(v, unsigned long), c = va_arg(v, unsigned long), d = va_arg(v, unsigned long); va_end(v);
  if (o == PR_SET_THP_DISABLE) return 0;
  return ((int (*)(int, ...))dlsym(RTLD_NEXT, "prctl"))(o, a, b, c, d); }
C
  gcc -O2 -shared -fPIC -o /usr/lib/keep.so /tmp/keep.c -ldl || exit 1
  mount -o remount,huge=within_size /tmp; echo always > $T/enabled
  sysctl -qw vm.page-cluster=${PLAN#fresh:}  # pages read back from swap at a time, as a power of two
  (while sleep 1; do echo "$(date +%s) $(awk '/^cpu /{print $2+$3,$4,$5,$9}' /proc/stat) $(awk '/^AnonPages/{a=$2} /^MemAvail/{m=$2} /^SwapTotal/{t=$2} /^SwapFree/{f=$2} END{print int(a/1024), int(m/1024), int((t-f)/1024)}' /proc/meminfo)"; done) > /tmp/each & K=$!
  LD_PRELOAD=/usr/lib/keep.so BENCH_PROVIDER=floo bash /tmp/dax-benchmark.sh > /tmp/w.log 2>&1; rc=$?; kill $K
  echo "FRESH cluster=${PLAN#fresh:} rc=$rc $(date -u +%T) $(awk 'NR==1{u=$2;y=$3;i=$4;s=$5} {if($6>A)A=$6; if(NR==1||$7<M)M=$7; if($8>S)S=$8} END{t=$2-u+$3-y+$4-i+$5-s; printf "user=%.1f sys=%.1f idle=%.1f steal=%.1f %% anon=%d avail=%d swap=%d", 100*($2-u)/t, 100*($3-y)/t, 100*($4-i)/t, 100*($5-s)/t, A, M, S}' /tmp/each) oom=$(awk '/^oom_kill /{print $2}' /proc/vmstat) zswpin=$(awk '/^zswpin /{print $2}' /proc/vmstat) zswpout=$(awk '/^zswpout /{print $2}' /proc/vmstat) disk=$(awk '/^pswpin /{print $2}' /proc/vmstat) total_mib=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo) $(grep -a BENCH_PHASE /tmp/w.log | cut -f2,3 | tr '\t\n' '= ')"
  awk 'NR>1&&NR%4==1{t=$2-u+$3-y+$4-i+$5-s; printf "%d/%d/%d/%d ", 100*($2-u)/t, 100*($3-y)/t, 100*($4-i)/t, 100*($5-s)/t} NR%4==1{u=$2;y=$3;i=$4;s=$5} END{print ""}' /tmp/each | sed 's/^/EACH4S user\/sys\/idle\/steal /'
  [ $rc = 0 ] || tail -25 /tmp/w.log
  exit 0;; swap)
  # Programs whose memory, read again and again as a garbage collector does, fills what the build's own files in
  # /tmp leave, and a little more: which way of swapping those files out costs them least?
  cat > /tmp/heap.c <<'C'
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
typedef unsigned long u;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
int main(int c, char **v) {
  u procs = atoi(v[1]), n = atol(v[2]) << 17, step = 8 << 20; double b = now();
  for (u k = 0; k < procs; k++) if (!fork()) {
    u *p = mmap(0, n * 8, 3, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0), x = k + 1, sum = 0, marked = step;
    for (u at = 0; at < n; at += step) {
      for (u i = at; i < at + step && i < n; i += 8) for (int j = 0; j < 4; j++) { x ^= x << 13; x ^= x >> 7; x ^= x << 17; p[i + j] = x; }
      if (at > marked * 3 / 2) { for (u i = 0; i < at; i += 8) sum += p[i]; marked = at; } }
    for (int r = 0; r < 4; r++) for (u i = 0; i < n; i += 8) sum += p[i];
    _exit(sum == 42); }
  int st, bad = 0; while (wait(&st) > 0) bad += st != 0;
  struct rusage r; getrusage(RUSAGE_CHILDREN, &r);
  printf("bad=%d wall=%.1f user=%.1f sys=%.1f major=%ld", bad, now() - b, r.ru_utime.tv_sec + r.ru_utime.tv_usec / 1e6, r.ru_stime.tv_sec + r.ru_stime.tv_usec / 1e6, r.ru_majflt); return 0; }
C
  gcc -O2 -o /usr/lib/heap /tmp/heap.c || exit 1
  mount -o remount,huge=within_size /tmp; echo always > $T/enabled
  sed '/^if ! phase typecheck/,$d' /tmp/dax-benchmark.sh > /tmp/early.sh; BENCH_KEEP_ROOT=true BENCH_PROVIDER=floo bash /tmp/early.sh > /dev/null 2>&1
  echo "SWAP files $(du -sm /tmp | cut -f1) MiB; $(sysctl vm.page-cluster vm.watermark_boost_factor vm.swappiness vm.compaction_proactiveness | tr '\n' ' ') ttl $(cat /sys/kernel/mm/lru_gen/min_ttl_ms)"
  v() { awk -v k=$1 '$1==k{print $2}' /proc/vmstat; }
  w() { # label page-cluster boost swappiness each
    find /tmp -type f -exec cat {} + > /dev/null; sysctl -qw vm.page-cluster=$2 vm.watermark_boost_factor=$3 vm.swappiness=$4
    zo=$(v zswpout); zi=$(v zswpin); sp=$(v thp_split_page); cs=$(v compact_stall); r=$(timeout 20 /usr/lib/heap 8 $5 || { pkill -x heap; sleep 1; echo "wall=20.0+ stopped"; })
    echo "SWAP $1 each=$5 $r zswpout=$(( $(v zswpout)-zo )) zswpin=$(( $(v zswpin)-zi )) split=$(( $(v thp_split_page)-sp )) compact=$(( $(v compact_stall)-cs )) oom=$(v oom_kill)"; }
  L=/sys/kernel/mm/lru_gen/enabled; cat $L
  w fits 3 15000 60 1300
  for n in 1 2 3 4 5 6 7 8 9 10; do for o in $( [ $((n%2)) = 1 ] && echo gen3 gen0 || echo gen0 gen3 ); do w $o ${o#gen} 15000 60 1850; done; done
  echo y > $L
  exit 0;; ahead)
  # The whole build with 2 MiB pages, whose memory fills in its type check: as it is, with the kernel making
  # room earlier, with it taking unused files in /tmp before programs' own, with both, and with the build on the disk.
  cat > /tmp/keep.c <<'C'
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdarg.h>
#include <sys/prctl.h>
int prctl(int o, ...) { va_list v; va_start(v, o); unsigned long a = va_arg(v, unsigned long), b = va_arg(v, unsigned long), c = va_arg(v, unsigned long), d = va_arg(v, unsigned long); va_end(v);
  if (o == PR_SET_THP_DISABLE) return 0;
  return ((int (*)(int, ...))dlsym(RTLD_NEXT, "prctl"))(o, a, b, c, d); }
C
  gcc -O2 -shared -fPIC -o /usr/lib/keep.so /tmp/keep.c -ldl || exit 1
  mount -o remount,huge=within_size /tmp; echo always > $T/enabled; P=/usr/lib/keep.so; v() { awk -v k=$1 '$1==k{print $2}' /proc/vmstat; }
  w() { # label watermark swappiness root
    sysctl -qw vm.watermark_scale_factor=$2 vm.swappiness=$3; mkdir -p $4; sync; echo 3 > /proc/sys/vm/drop_caches
    si=$(v pswpin); so=$(v pswpout); st=$(awk '/^allocstall/{n+=$2} END{print n}' /proc/vmstat); mf=$(v pgmajfault)
    rm -f /tmp/most; (A=0; M=99999999; S=0; while sleep 0.3; do read a m w < <(awk '/^AnonPages/{a=$2} /^MemAvail/{m=$2} /^SwapTotal/{t=$2} /^SwapFree/{f=$2} END{print int(a/1024), int(m/1024), int((t-f)/1024)}' /proc/meminfo); [ $a -gt $A ] && A=$a; [ $m -lt $M ] && M=$m; [ $w -gt $S ] && S=$w; echo "anon=$A avail=$M swap=$S" > /tmp/most; done) & K=$!
    f=$(awk '/^thp_fault_alloc/{print $2}' /proc/vmstat); o=$(awk '/^oom_kill /{print $2}' /proc/vmstat); s=$(date +%s%N)
    LD_PRELOAD=$P BENCH_ROOT=$4/opencode-provider-benchmark BENCH_PROVIDER=floo bash /tmp/dax-benchmark.sh > /tmp/w.log 2>&1; rc=$?; ms=$(( ($(date +%s%N)-s)/1000000 )); kill $K
    echo "AHEAD $1 rc=$rc swapin=$(( $(v pswpin)-si )) swapout=$(( $(v pswpout)-so )) stalls=$(( $(awk '/^allocstall/{n+=$2} END{print n}' /proc/vmstat)-st )) major=$(( $(v pgmajfault)-mf )) ms=$ms $(cat /tmp/most) huge=$(( $(awk '/^thp_fault_alloc/{print $2}' /proc/vmstat)-f )) oom=$(( $(awk '/^oom_kill /{print $2}' /proc/vmstat)-o )) $(grep -a BENCH_PHASE /tmp/w.log | cut -f2,3 | tr '\t\n' '= ')"; [ $rc = 0 ] || tail -25 /tmp/w.log; }
  sysctl vm.watermark_scale_factor vm.swappiness vm.min_free_kbytes vm.page-cluster; grep . /sys/module/zswap/parameters/*; w base1 10 60 /tmp; w early1 300 60 /tmp; w files1 10 150 /tmp; w both1 300 150 /tmp; w disk 10 60 /root/b; w both2 300 150 /tmp; w files2 10 150 /tmp; w early2 300 60 /tmp; w base2 10 60 /tmp;   exit 0;; whole)
  # The whole build as it is, and with 2 MiB pages for all of its memory and files: Bun's opt-out for
  # what it starts is made to do nothing. Does each end well, and how near full does memory get?
  cat > /tmp/keep.c <<'C'
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdarg.h>
#include <sys/prctl.h>
int prctl(int o, ...) { va_list v; va_start(v, o); unsigned long a = va_arg(v, unsigned long), b = va_arg(v, unsigned long), c = va_arg(v, unsigned long), d = va_arg(v, unsigned long); va_end(v);
  if (o == PR_SET_THP_DISABLE) return 0;
  return ((int (*)(int, ...))dlsym(RTLD_NEXT, "prctl"))(o, a, b, c, d); }
C
  gcc -O2 -shared -fPIC -o /usr/lib/keep.so /tmp/keep.c -ldl || exit 1
  w() { # label huge
    if [ $2 = 1 ]; then mount -o remount,huge=within_size /tmp; echo always > $T/enabled; P=/usr/lib/keep.so; else mount -o remount,huge=never /tmp; echo madvise > $T/enabled; P=; fi
    rm -f /tmp/most; (A=0; M=99999999; S=0; while sleep 0.3; do read a m w < <(awk '/^AnonPages/{a=$2} /^MemAvail/{m=$2} /^SwapTotal/{t=$2} /^SwapFree/{f=$2} END{print int(a/1024), int(m/1024), int((t-f)/1024)}' /proc/meminfo); [ $a -gt $A ] && A=$a; [ $m -lt $M ] && M=$m; [ $w -gt $S ] && S=$w; echo "anon=$A avail=$M swap=$S" > /tmp/most; done) & K=$!
    f=$(awk '/^thp_fault_alloc/{print $2}' /proc/vmstat); o=$(awk '/^oom_kill /{print $2}' /proc/vmstat); s=$(date +%s%N)
    LD_PRELOAD=$P BENCH_PROVIDER=floo bash /tmp/dax-benchmark.sh > /tmp/w.log 2>&1; rc=$?; ms=$(( ($(date +%s%N)-s)/1000000 )); kill $K
    echo "WHOLE $1 rc=$rc ms=$ms $(cat /tmp/most) huge=$(( $(awk '/^thp_fault_alloc/{print $2}' /proc/vmstat)-f )) oom=$(( $(awk '/^oom_kill /{print $2}' /proc/vmstat)-o )) $(grep -a BENCH_PHASE /tmp/w.log | cut -f2,3 | tr '\t\n' '= ')"; [ $rc = 0 ] || tail -25 /tmp/w.log; }
  for i in 1 2; do w now$i 0; w huge$i 1; w huge${i}b 1; w now${i}b 0; done; exit 0;; early:*)
  ra=${PLAN#early:}
  for b in vda vdb vdc; do echo $ra > /sys/block/$b/queue/read_ahead_kb; done
  sed '/^if ! phase typecheck/,$d' /tmp/dax-benchmark.sh > /tmp/early.sh
  snap a; last=a; n=0
  BENCH_PROVIDER=floo bash /tmp/early.sh 2>/tmp/err.log | while IFS= read -r line; do
    case "$line" in BENCH_PHASE*|BENCH_DISK*) n=$((n+1)); snap b$n; k=$(echo "$line" | cut -f2,3 | tr '\t' ' ')
      echo "EARLY ra=$ra $k $(delta $last b$n x | grep -oE '(iowait|pgpgin|pgmajfault|idle|user|sys)=[0-9]+' | tr '\n' ' ')"; last=b$n;; esac
  done
  snap z; echo "EARLY ra=$ra rm_root $(delta $last z x | grep -oE '(sys|idle|user)=[0-9]+' | tr '\n' ' ')"
  exit 0;; esac
echo "FACT id=$(id -u) kernel=$(uname -r) clocksource=$(cat /sys/devices/system/clocksource/clocksource0/current_clocksource) idle=$(cat /sys/devices/system/cpu/cpuidle/current_driver)"
echo "FACT thp=$(cat $T/enabled) defrag=$(cat $T/defrag) khugepaged_scan_ms=$(cat $T/khugepaged/scan_sleep_millisecs)"
for d in $T/hugepages-*; do echo "FACT mthp $(basename $d) $(cat $d/enabled)"; done
echo "FACT $(lscpu | grep -E 'Thread|Core|Socket|L1d|L2|L3|Model name' | tr -s ' ' | tr '\n' ';')"
grep . /sys/devices/system/cpu/vulnerabilities/* | sed 's#.*/#FACT vuln #' | grep -v 'Not affected'
grep -E ' (/|/tmp) ' /proc/mounts | sed 's/^/FACT mount /'
for b in /sys/block/vd*; do echo "FACT $(basename $b) sched=$(cat $b/queue/scheduler) ra=$(cat $b/queue/read_ahead_kb) nr=$(cat $b/queue/nr_requests) mq=$(ls $b/mq | wc -l) wc=$(cat $b/queue/write_cache)"; done
sysctl vm.dirty_ratio vm.dirty_background_ratio vm.vfs_cache_pressure kernel.sched_autogroup_enabled net.ipv4.tcp_congestion_control net.ipv4.tcp_rmem 2>/dev/null | sed 's/^/FACT /'
zcat /proc/config.gz 2>/dev/null | grep -E '^CONFIG_(HZ|PREEMPT[A-Z_]*|TRANSPARENT[A-Z_]*|READ_ONLY_THP.*|SCHED_[A-Z_]*|INIT_ON.*|SLUB[A-Z_]*|DEBUG_[A-Z_]*|KVM_GUEST|PARAVIRT.*|PERF_EVENTS|LRU_GEN.*|PER_VMA_LOCK)=' | tr '\n' ' ' | sed 's/^/FACT config /'; echo
ps -eo pid,comm,rss,time --sort=-time 2>/dev/null | head -8 | sed 's/^/FACT ps /'

snap a; last=a; n=0; t0=$(date +%s%N)
BENCH_KEEP_ROOT=true BENCH_PROVIDER=floo stdbuf -oL bash /tmp/dax-benchmark.sh 2>/tmp/err.log | tee /tmp/out.log | while IFS= read -r line; do
  case "$line" in BENCH_PHASE*|BENCH_DISK*|BENCH_DONE*) n=$((n+1)); snap b$n; echo "$line"; delta $last b$n "$(echo "$line" | cut -f2)"; last=b$n;; *Time:*|*Tasks:*) echo "OUT $line";; esac
done
echo "RUN bench_ms=$(( ($(date +%s%N)-t0)/1000000 ))"
[ -d /tmp/opencode-provider-benchmark/repo ] || { tail -30 /tmp/out.log /tmp/err.log; exit 1; }
R=/tmp/opencode-provider-benchmark
export HOME=$R/home BUN_INSTALL=$R/bun BUN_INSTALL_CACHE_DIR=$R/bun-cache PATH=$R/bun/bin:$PATH CI=true TURBO_TELEMETRY_DISABLED=1
cd $R/repo; git status --short | head -3
tc() { # label
  sync; snap x; s=$(date +%s%N); bun typecheck --force > /tmp/tc.log 2>&1; rc=$?; ms=$(( ($(date +%s%N)-s)/1000000 )); snap y
  echo "RUN typecheck $1 ms=$ms rc=$rc"; delta x y "$1"; [ $rc = 0 ] || tail -15 /tmp/tc.log; }
small() { [ -d $T/hugepages-64kB ] && echo $1 > $T/hugepages-64kB/enabled; }
case "${PLAN:-main}" in
text*)
  # The type checker's own code in huge pages (from a tmpfs), and longer turns on a CPU, each against a control
  # run the same way: a wrapper in place of the binary, which bun has barred from huge pages for all it starts.
  X=$(find $R/repo/node_modules/.bun -path '*native-preview-linux-x64/lib/tsgo' -type f | head -1); L=$(dirname $X)
  for m in never always; do mkdir -p /h$m; mount -t tmpfs -o huge=$m,size=1g t /h$m; cp -r $L/. /h$m/; done
  ls -la $X; grep -E 'ShmemHuge|FileHuge' /proc/meminfo | tr '\n' ' '; readelf -lW $X | grep LOAD
  cat > /tmp/w.c <<'C'
#include <sys/prctl.h>
#include <unistd.h>
#include <stdio.h>
int main(int c, char **v) { int h = access("/tmp/text-on", F_OK) == 0;
  if (h) prctl(PR_SET_THP_DISABLE, 0, 0, 0, 0);
  execv(h ? "/halways/tsgo" : "/hnever/tsgo", v); perror("exec"); return 127; }
C
  gcc -O2 -static -o /tmp/w /tmp/w.c && mv $X /tmp/tsgo.real && cp /tmp/w $X && chmod +x $X
  mount -t debugfs d /sys/kernel/debug 2>/dev/null; D=/sys/kernel/debug/sched; b=$(cat $D/base_slice_ns); echo "FACT slice=$b features=$(cat $D/features)"
  v() { # label text slice
    rm -f /tmp/text-on; [ $2 = 1 ] && touch /tmp/text-on; echo $3 > $D/base_slice_ns
    (sleep 12; for p in $(pgrep -x tsgo | head -2); do echo "MAPS $1 $(awk '/FilePmdMapped|ShmemPmdMapped|^Rss/{a[$1]+=$2} END{for(k in a)printf "%s%d ",k,a[k]}' /proc/$p/smaps)"; done) & tc $1; }
  for i in 1 2; do v ctl$i 0 $b; v text$i 1 $b; v slice$i 0 24000000; v both$i 1 24000000; done; v ctl3 0 $b ;;
heap*)
  # With the type checker's code in huge pages: its heap in 64 KiB or 2 MiB pages too, and its collector run half as often.
  X=$(find $R/repo/node_modules/.bun -path '*native-preview-linux-x64/lib/tsgo' -type f | head -1); L=$(dirname $X)
  for m in never always; do mkdir -p /h$m; mount -t tmpfs -o huge=$m,size=1g t /h$m; cp -r $L/. /h$m/; done
  cat > /tmp/w.c <<'C'
#include <sys/prctl.h>
#include <stdlib.h>
#include <unistd.h>
#include <stdio.h>
int main(int c, char **v) { int h = access("/tmp/text-on", F_OK) == 0;
  if (h) prctl(PR_SET_THP_DISABLE, 0, 0, 0, 0);
  if (access("/tmp/gogc-on", F_OK) == 0) setenv("GOGC", "200", 1);
  execv(h ? "/halways/tsgo" : "/hnever/tsgo", v); perror("exec"); return 127; }
C
  gcc -O2 -static -o /tmp/w /tmp/w.c && mv $X /tmp/tsgo.real && cp /tmp/w $X && chmod +x $X
  v() { # label text 64k 2m gogc
    rm -f /tmp/text-on /tmp/gogc-on; [ $2 = 1 ] && touch /tmp/text-on; [ $5 = 1 ] && touch /tmp/gogc-on
    echo $3 > $T/hugepages-64kB/enabled; echo $4 > $T/hugepages-2048kB/enabled
    (m=99999999; while sleep 0.3; do a=$(awk '/MemAvail/{print $2}' /proc/meminfo); [ $a -lt $m ] && m=$a && echo $((m/1024)) > /tmp/peak; done) & K=$!; tc $1; kill $K; echo "VAR $1 low_avail_mib=$(cat /tmp/peak)"; }
  for i in 1 2; do v ctl$i 0 never never 0; v text$i 1 never never 0; v h64$i 1 always never 0; v h2m$i 1 never always 0; v gogc$i 1 never never 1; done; v ctl3 0 never never 0 ;;
again)
  # The gains of `heap` again, in an order that a host growing slower does not favour: neither, the
  # code alone, the heap alone (2 MiB pages), and both. With the most each held, in MiB.
  X=$(find $R/repo/node_modules/.bun -path '*native-preview-linux-x64/lib/tsgo' -type f | head -1); L=$(dirname $X)
  mkdir -p /halways; mount -t tmpfs -o huge=always,size=1g t /halways; cp -r $L/. /halways/
  cat > /tmp/w.c <<'C'
#include <sys/prctl.h>
#include <unistd.h>
#include <stdio.h>
int main(int c, char **v) { int code = access("/tmp/code-on", F_OK) == 0;
  if (code || access("/tmp/heap-on", F_OK) == 0) prctl(PR_SET_THP_DISABLE, 0, 0, 0, 0);
  execv(code ? "/halways/tsgo" : REAL, v); perror("exec"); return 127; }
C
  mv $X $L/tsgo.real; gcc -O2 -static -DREAL="\"$L/tsgo.real\"" -o $X /tmp/w.c && chmod +x $X
  most() { awk '/^AnonPages/{a=$2} /^MemAvail/{m=$2} /^SwapTotal/{t=$2} /^SwapFree/{f=$2} END{print int(a/1024), int(m/1024), int((t-f)/1024)}' /proc/meminfo; }
  v() { # label code heap
    rm -f /tmp/code-on /tmp/heap-on; [ $2 = 1 ] && touch /tmp/code-on; [ $3 = 1 ] && touch /tmp/heap-on
    echo never > $T/hugepages-64kB/enabled; [ $3 = 1 ] && echo always > $T/hugepages-2048kB/enabled || echo never > $T/hugepages-2048kB/enabled
    (A=0; M=99999999; S=0; while sleep 0.3; do read a m w < <(most); [ $a -gt $A ] && A=$a; [ $m -lt $M ] && M=$m; [ $w -gt $S ] && S=$w; echo "anon=$A avail=$M swap=$S" > /tmp/peak; done) & K=$!; tc $1; kill $K; echo "VAR $1 $(cat /tmp/peak)"; }
  for i in 1 2; do v ctl$i 0 0; v code$i 1 0; v heap$i 0 1; v both$i 1 1; v both${i}b 1 1; v heap${i}b 0 1; v code${i}b 1 0; v ctl${i}b 0 0; done ;;
share)
  # Two groups on these vCPUs, as a host has a sandbox beside its own CI: the type check at weight 200, and
  # busy programs that give way to it, by weight 1 or by cpu.idle.
  C=/sys/fs/cgroup; echo +cpu > $C/cgroup.subtree_control  # the root may hold processes beside its groups
  echo "FACT controllers=$(cat $C/cgroup.controllers) on=$(cat $C/cgroup.subtree_control)"
  mkdir -p $C/box $C/ci; echo 200 > $C/box/cpu.weight; echo $$ > $C/box/cgroup.procs || exit 1
  [ -w $C/ci/cpu.idle ] || { echo "no cpu controller"; exit 1; }
  used() { awk '/^usage_usec/{print int($2/10000)}' $C/$1/cpu.stat; }
  hogs() { for i in 1 2 3 4 5 6; do (echo $BASHPID > $C/ci/cgroup.procs; exec openssl speed -seconds 600 -bytes 1048576 -evp sha256) >/dev/null 2>&1 & done
    for i in 1 2 3 4; do (echo $BASHPID > $C/ci/cgroup.procs; while :; do head -c 30000000 /dev/zero | sha256sum; sleep 0.02; done) >/dev/null 2>&1 & done; }
  v() { # label
    case $1 in alone) ;; w1) echo 0 > $C/ci/cpu.idle; echo 1 > $C/ci/cpu.weight; hogs;; idle) echo 1 > $C/ci/cpu.idle; hogs;; esac
    sleep 1; a=$(used ci); pw=$(sed -n "s/^some.*total=//p" $C/box/cpu.pressure); tc $1; echo "SHARE $1 idle=$(cat $C/ci/cpu.idle) weight=$(cat $C/ci/cpu.weight) ci_ticks=$(( $(used ci)-a )) box_waited_ms=$(( ($(sed -n "s/^some.*total=//p" $C/box/cpu.pressure)-pw)/1000 ))"
    [ $1 = alone ] || { echo 1 > $C/ci/cgroup.kill; sleep 1; wait 2>/dev/null; }; }
  v alone; v w1; v idle; v w1; v idle; v alone ;;
wrap)
  X=$(find $R/repo/node_modules/.bun -path '*native-preview-linux-x64/lib/tsgo' -type f | head -1)
  cat > /tmp/w.c <<'C'
#include <sys/prctl.h>
#include <unistd.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
int main(int c, char **v) { char p[4096]; ssize_t n = readlink("/proc/self/exe", p, sizeof p - 6); p[n] = 0; strcat(p, ".real");
  if (access("/tmp/thp-on", F_OK) == 0) prctl(PR_SET_THP_DISABLE, 0, 0, 0, 0);
  execv(p, v); perror(p); return 127; }
C
  gcc -O2 -static -o /tmp/w /tmp/w.c && mv $X $X.real && cp /tmp/w $X && chmod +x $X
  st() { for z in 64 2048; do printf "$z:"; for k in anon_fault_alloc anon_fault_fallback; do printf "%s," $(cat $T/hugepages-${z}kB/stats/$k); done; done; }
  peak() { (m=99999999; while sleep 0.3; do a=$(awk '/MemAvail/{print $2}' /proc/meminfo); [ $a -lt $m ] && m=$a && echo $((m/1024)) > /tmp/peak; done) & PK=$!; }
  v() { # label thp-on 64k 2m
    rm -f /tmp/thp-on; [ $2 = 1 ] && touch /tmp/thp-on; echo $3 > $T/hugepages-64kB/enabled; echo $4 > $T/hugepages-2048kB/enabled
    b=$(st); peak; tc "$1"; kill $PK; echo "VAR $1 low_avail_mib=$(cat /tmp/peak) stats $b -> $(st)"; }
  v control 0 never never; v m64 1 always never; v thp2m 1 never always; v both 1 always always
  v control 0 never never; v m64 1 always never; v thp2m 1 never always ;;
why)
  zcat /proc/config.gz | grep -E 'INIT_ON|SCHED_STACK|DEBUG_LIST|PAGE_POISON|HARDENED|MITIGATION|PAGE_TABLE_CHECK|SLAB_FREELIST|RANDOM_KMALLOC|SHUFFLE|ZERO_CALL|FTRACE=|MEMCG=|DEBUG_VM|LIST_HARD|RESET_ON|EXT4|TMPFS|NUMA=' | tr '\n' ' ' | sed 's/^/FACT config2 /'; echo
  find $R | wc -l | sed 's/^/FACT files /'
  st() { for z in 16 64 2048; do printf "$z:"; for k in anon_fault_alloc anon_fault_fallback; do printf "%s," $(cat $T/hugepages-${z}kB/stats/$k); done; done; }
  for v in always; do echo $v > $T/hugepages-64kB/enabled; echo "FACT set64=$(cat $T/hugepages-64kB/enabled)"; echo "MTHP before $(st)"; tc on64; echo "MTHP after $(st)"; echo never > $T/hugepages-64kB/enabled; done
  echo "THPSTATUS shell $(grep THP /proc/self/status)"; bun -e 'console.log("THPSTATUS bun",require("fs").readFileSync("/proc/self/status","utf8").match(/THP.*/)[0],require("child_process").execSync("grep THP /proc/self/status").toString())'
  (sleep 9; for p in $(pgrep -x 'tsgo|turbo|bun|node' | head -8); do echo "THPSTATUS running $(cat /proc/$p/comm) $(grep THP /proc/$p/status) $(grep -c ' nh ' /proc/$p/smaps) nh-vmas of $(grep -c VmFlags /proc/$p/smaps)"; done) & tc status; wait
  T0=$(find node_modules -name tsgo -type f | head -3); echo "FACT tsgo $(echo $T0 | tr '\n' ' ') $(strings -n 6 $(echo $T0 | cut -d' ' -f1) 2>/dev/null | grep -m1 -E '^go1\.')"
  (apt-get install -y -qq linux-perf strace >/dev/null 2>&1); P=$(ls /usr/bin/perf* | head -1)
  F=$(find $R/repo/node_modules -path '*native-preview-linux-x64/lib/tsgo' -type f | head -1); echo "FACT bin $F"
  cd $R/repo/packages/opencode; grep '"typecheck"' package.json; strace -f -c -o /tmp/st.txt $F --noEmit > /dev/null 2>&1; head -14 /tmp/st.txt | sed 's/^/STRACE /'
  strace -f -e trace=madvise,prctl,mprotect,munmap -o /tmp/st2.txt $F --noEmit >/dev/null 2>&1; awk '{print $2,$3,$4}' /tmp/st2.txt | sed -E 's/0x[0-9a-f]+/X/g; s/[0-9]{4,}/N/g' | sort | uniq -c | sort -rn | head -12 | sed 's/^/STRACE2 /'
  grep -o 'madvise(.*' /tmp/st2.txt | grep -o 'MADV_[A-Z]*' | sort | uniq -c | sed 's/^/MADV /'
  cd $R/repo
  $P record -a -e cpu-clock -F 499 -g -o /tmp/perf.data -- bun typecheck --force > /tmp/perf.log 2>&1; tail -2 /tmp/perf.log
  $P report -i /tmp/perf.data --no-children -g none --sort comm,dso 2>/dev/null | grep -v '^#' | grep . | head -10 | sed 's/^/PERF /'
  $P script -i /tmp/perf.data -F comm,ip,sym 2>/dev/null | awk 'function out(){ if(c!=""&&k){ t=c; m=0; for(i=n;i>=1&&m<9;i--){ if(s[i] ~ /entry_SYSCALL|do_syscall|asm_|exc_|ret_from|x64_sys_call/) continue; t=t ";" s[i]; m++ } cnt[t]++ } }
    /^[^ \t]/{ out(); c=$1; n=0; k=0; next } NF>=2{ if(n==0 && $1 ~ /^ffffffff/) k=1; if($1 ~ /^ffffffff/) s[++n]=$2 } END{ out(); for(t in cnt) print cnt[t], t }' | sort -rn | grep -v idle | head -45 | sed 's/^/STACK /'
  $P report -i /tmp/perf.data --children -g none --sort sym 2>/dev/null | grep '\[k\]' | head -60 | sed 's/^/CHILD /' ;;
main)
  tc warm1; small always; tc mthp64_1; small never; tc warm2; small always; tc mthp64_2; small never
  echo 3 > /proc/sys/vm/drop_caches; tc dropped_cache
  (apt-get install -y -qq linux-perf >/dev/null 2>&1); P=$(ls /usr/bin/perf* | head -1)
  $P record -a -e cpu-clock -F 199 -g -o /tmp/perf.data -- bun typecheck --force > /tmp/perf.log 2>&1; tail -2 /tmp/perf.log
  $P report -i /tmp/perf.data --no-children -g none --sort comm 2>/dev/null | grep -v '^#' | grep . | head -14 | sed 's/^/PERF comm /'
  $P report -i /tmp/perf.data --no-children -g none --sort dso 2>/dev/null | grep -v '^#' | grep . | head -12 | sed 's/^/PERF dso /'
  $P report -i /tmp/perf.data --no-children -g none --sort sym 2>/dev/null | grep -v '^#' | grep . | head -45 | sed 's/^/PERF sym /' ;;
esac
