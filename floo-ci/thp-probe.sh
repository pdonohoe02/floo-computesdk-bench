# Runs inside a floo sandbox (thp-probe.mts). Usage: bash thp-probe.sh <never|always|madvise> <small|dax>
# Sets the guest's transparent huge pages, then times what the compute and filesystem benches run.
THP=$1 KIND=$2
st() { awk '/^cpu /{print $2+$3, $4, $5, $6, $9}' /proc/stat; }
vm() { awk '/^(pgfault|pgmajfault|thp_fault_alloc|thp_collapse_alloc|pgmigrate_success|compact_migrate_scanned|compact_stall|compact_daemon_wake|pswpout|pgsteal_kswapd|pgsteal_direct|kswapd_low_wmark_hit_quickly|workingset_refault_anon) /{printf "%s=%s ", $1, $2}' /proc/vmstat; }
mi() { awk '/^(MemTotal|MemFree|AnonPages|AnonHugePages|Shmem):/{printf "%s=%dM ", $1, $2/1024}' /proc/meminfo; }
case $THP in
  poll=*) echo "${THP#poll=}" > /sys/module/haltpoll/parameters/guest_halt_poll_ns || echo "FACT poll write refused"; echo "FACT halt_poll: $(for f in /sys/module/haltpoll/parameters/*; do printf '%s=%s ' $(basename $f) $(cat $f); done)" ;;
  nocompact) echo never > /sys/kernel/mm/transparent_hugepage/enabled; echo 0 > /proc/sys/vm/compaction_proactiveness; echo 0 > /proc/sys/vm/watermark_boost_factor ;;
  *) echo "$THP" > /sys/kernel/mm/transparent_hugepage/enabled || echo "FACT thp write refused" ;;
esac
echo "FACT compaction_proactiveness=$(cat /proc/sys/vm/compaction_proactiveness) watermark_boost_factor=$(cat /proc/sys/vm/watermark_boost_factor) watermark_scale_factor=$(cat /proc/sys/vm/watermark_scale_factor) extfrag=$(cat /proc/sys/vm/extfrag_threshold) min_free_kb=$(cat /proc/sys/vm/min_free_kbytes)"
echo "FACT thp=$(cat /sys/kernel/mm/transparent_hugepage/enabled) defrag=$(cat /sys/kernel/mm/transparent_hugepage/defrag) nproc=$(nproc) $(mi)"
echo "FACT egress=$(curl -s -m 5 https://checkip.amazonaws.com)"
ms() { local s=$(date +%s%N); "$@" >/dev/null 2>&1; echo $(( ($(date +%s%N) - s) / 1000000 )); }
# Per-core speed now, so rounds on a busier host can be told apart.
echo "CAL sha_1g_ms=$(ms sh -c 'head -c 1073741824 /dev/zero | openssl dgst -sha256')"
if [ "${KIND%[0-9]}" = ext4 ]; then
  echo "E4 machine mounts: $(grep -E 'vd|/run/disk' /proc/1/mounts | tr '\n' ';')"
  command -v dumpe2fs >/dev/null && echo "E4 disk features: $(dumpe2fs -h /dev/vdc 2>/dev/null | grep -E 'features|Journal features|Journal checksum' | tr -s ' ' | tr '\n' ';')"
  op() {  # dir: rootfs's small-file op x200, then 128 MiB seq write + sync
    local d=$1 t
    mkdir -p $d/small
    t=$(ms sh -c "cd $d/small && for i in \$(seq 200); do head -c 65536 /dev/zero > f\$i && sync; done")
    local w=$(ms sh -c "head -c 134217728 /dev/zero > $d/seq.bin && sync")
    local py=$(python3 - $d <<'PY'
import os, sys, time
d = sys.argv[1]; buf = b"\0" * 65536; t = []
for i in range(200):
    s = time.perf_counter(); fd = os.open(f"{d}/p{i}", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644); os.write(fd, buf); os.fsync(fd); os.close(fd); t.append((time.perf_counter() - s) * 1e6)
t.sort(); print("fsync_p50=%.0fus" % t[100])
PY
)
    echo "small_x200_ms=$t seq128_ms=$w $py"
    rm -rf $d/small $d/seq.bin $d/p*; sync
  done=1; }
  echo "E4 real-disk $(op /root/e4real)"
  i=0
  for v in "def|" "nocsum|^metadata_csum" ; do
    name=${v%%|*} feat=${v#*|}
    img=/root/$name.img; truncate -s 1G $img
    mkfs.ext4 -q -F -m 0 ${feat:+-O $feat} -E lazy_itable_init=1,lazy_journal_init=1 $img
    dev=$(losetup --direct-io=on -f --show $img 2>/dev/null) || { echo "E4 losetup failed"; break; }
    for mo in "defaults" "journal_async_commit" "data=writeback" "data=writeback,journal_async_commit" "nobarrier"; do
      [ "$name" = nocsum ] && [ "$mo" != defaults ] && [ "$mo" != data=writeback ] && continue
      mkdir -p /mnt/e4; mount -o "$mo" $dev /mnt/e4 2>/root/mnt.err || { echo "E4 $name $mo mount failed: $(cat /root/mnt.err)"; continue; }
      for r in 1 2; do echo "E4 $name $mo r$r $(op /mnt/e4)"; done
      umount /mnt/e4
    done
    losetup -d $dev; rm -f $img
  done
elif [ "${KIND%[0-9]}" = perfwrite ]; then
  apt-get install -y -q linux-perf >/root/apt.log 2>&1 || { apt-get update -q >/dev/null 2>&1; apt-get install -y -q linux-perf >>/root/apt.log 2>&1; }
  echo -1 > /proc/sys/kernel/perf_event_paranoid; echo 0 > /proc/sys/kernel/kptr_restrict
  for r in 1 2 3; do
    s0=$(date +%s%N); perf record -e cpu-clock -F 9999 -a -g -o /root/w$r.data -- sh -c "head -c 268435456 /dev/zero > /root/seq.bin && sync" >/dev/null 2>&1
    echo "PW r$r ms=$(( ($(date +%s%N) - s0) / 1000000 )) (under perf)"
    rm -f /root/seq.bin; sync
  done
  perf report -i /root/w1.data --no-children --sort comm --stdio -g none 2>/dev/null | grep -E '^ +[0-9]' | head -8 | sed 's/^/PWCOMM /'
  perf report -i /root/w1.data --no-children --sort sym --stdio -g none 2>/dev/null | grep -E '^ +[0-9]' | head -35 | sed 's/^/PWSYM /'
  perf report -i /root/w1.data --children --sort sym --stdio -g none 2>/dev/null | grep -E '^ +[0-9]' | head -50 | sed 's/^/PWCHILD /'
  perf report -i /root/w2.data --no-children --sort sym --stdio -g none 2>/dev/null | grep -E '^ +[0-9]' | head -20 | sed 's/^/PW2SYM /'
elif [ "${KIND%[0-9]}" = blk ]; then
  for q in /sys/block/vd*/queue; do d=$(basename $(dirname $q)); echo "BLK $d $(cat /sys/block/$d/size)s segs=$(cat $q/max_segments) segsize=$(cat $q/max_segment_size) max_kb=$(cat $q/max_sectors_kb) hw_kb=$(cat $q/max_hw_sectors_kb) sched=$(cat $q/scheduler) nr=$(cat $q/nr_requests) rot=$(cat $q/rotational) wc=$(cat $q/write_cache 2>/dev/null)"; done
  echo "BLK mounts: $(grep -E ' / |/run/disk|/tmp ' /proc/mounts | tr '\n' ';')"
  echo "BLK dirty: ratio=$(cat /proc/sys/vm/dirty_ratio) bg=$(cat /proc/sys/vm/dirty_background_ratio) $(mi)"
  ds() { awk '$3 ~ /^vd/ && $8 > 0 {printf "%s w=%s wmerged=%s wsect=%s wms=%s r=%s rsect=%s ", $3, $8, $9, $10, $11, $4, $6}' /proc/diskstats; }
  for r in 1 2 3; do
    a=$(ds); t=$(ms sh -c "head -c 268435456 /dev/zero > /root/seq$r.bin && sync"); b=$(ds)
    echo "BLK r$r seq_write_256m_ms=$t"; echo "BLK   before: $a"; echo "BLK   after:  $b"
    rm -f /root/seq$r.bin; sync
  done
  python3 - <<'PY'
import os, mmap, time
# O_DIRECT writes from one buffer, 1 MiB per write: the device path with large requests where the buffer is contiguous.
for mode in ("4k", "1m"):
    bs = 4096 if mode == "4k" else 1 << 20
    buf = mmap.mmap(-1, 2 << 20); buf.write(b"\1" * (2 << 20))
    fd = os.open("/root/direct.bin", os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_DIRECT, 0o644)
    total = 64 << 20; n = total // bs
    s = time.perf_counter()
    for i in range(n): os.pwritev(fd, [memoryview(buf)[:bs]], i * bs)
    os.fsync(fd); e = time.perf_counter() - s; os.close(fd)
    print("BLK odirect_%s_64m: %.0f MB/s (%.1f us per write)" % (mode, total / e / 1e6, e / n * 1e6))
os.unlink("/root/direct.bin")
PY
elif [ "${KIND%[0-9]}" = poll ]; then
  spawn() { python3 - "$@" <<'PY'
import os, sys, time
argv = sys.argv[1:]; n = 400; t = []
for _ in range(n):
    s = time.perf_counter(); pid = os.posix_spawn(argv[0], argv, os.environ); os.waitpid(pid, 0); t.append((time.perf_counter() - s) * 1e6)
t.sort(); print("p50=%.0f p10=%.0f p90=%.0f" % (t[n//2], t[n//10], t[n*9//10]))
PY
  }
  for r in 1 2; do
    echo "POLL r$r spawn_true $(spawn /bin/true)"
    echo "POLL r$r sh_x300_true_ms=$(ms sh -c 'for i in $(seq 300); do /bin/true; done')"
    echo "POLL r$r cpu_single_4g_ms=$(ms sh -c 'dd if=/dev/zero bs=1M count=4096 2>/dev/null | openssl dgst -sha256')"
    N=$(nproc); echo "POLL r$r cpu_multi_${N}x2g_ms=$(ms sh -c 'for i in $(seq 1 '$N'); do (dd if=/dev/zero bs=1M count=2048 2>/dev/null | openssl dgst -sha256) & done; wait')"
    python3 - <<'PY'
import os, time
def run(gap):
    r1, w1 = os.pipe(); r2, w2 = os.pipe(); n = 2000
    pid = os.fork()
    if pid == 0:
        os.sched_setaffinity(0, {1})
        for _ in range(n): os.read(r1, 1); os.write(w2, b"x")
        os._exit(0)
    os.sched_setaffinity(0, {0}); tot = 0.0
    for _ in range(n):
        if gap: time.sleep(gap)
        s = time.perf_counter(); os.write(w1, b"x"); os.read(r2, 1); tot += time.perf_counter() - s
    os.waitpid(pid, 0); return tot / n * 1e6
print("POLL wake_rt_us busy=%.1f after_0.3ms=%.1f after_1ms=%.1f" % (run(0), run(0.0003), run(0.001)))
PY
  done
  st0=($(st)); sleep 20; st1=($(st)); echo "POLL idle_20s busy_ticks=$(( st1[0]+st1[1]-st0[0]-st0[1] )) idle_ticks=$(( st1[2]-st0[2] ))"
elif [ "${KIND%8}" = cpuid ]; then
  command -v gdb >/dev/null || apt-get install -y -q gdb >/dev/null 2>&1 || { apt-get update -q >/dev/null 2>&1; apt-get install -y -q gdb >/dev/null 2>&1; }
  LD=$(readlink -f /lib64/ld-linux-x86-64.so.2)
  echo "CPUID ld=$LD glibc=$(ldd --version | head -1)"
  for a in 0x14f38 0x150af 0x14f02 0x153e0 0x156bd; do objdump -d "$LD" --start-address=$((a-6)) --stop-address=$((a+2)) 2>/dev/null | grep -E '^ +[0-9a-f]+:' | tr -s ' \t' ' ' | tr '\n' '|' | sed "s/^/CPUID at $a: /"; echo; done
  cd /root && cat > c.c <<'C'
#include <stdio.h>
#include <stdint.h>
#include <time.h>
static inline void cpuid(unsigned l, unsigned s, unsigned r[4]) { __asm__ volatile("cpuid" : "=a"(r[0]), "=b"(r[1]), "=c"(r[2]), "=d"(r[3]) : "a"(l), "c"(s)); }
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e6 + t.tv_nsec / 1e3; }
int main(void) {
  unsigned r[4]; int n = 20000;
  double t0 = now(); for (int i = 0; i < n; i++) cpuid(0, 0, r); double t1 = now();
  for (int i = 0; i < n; i++) cpuid(4, 1, r); double t2 = now();
  unsigned lo, hi; for (int i = 0; i < n; i++) __asm__ volatile("rdtsc" : "=a"(lo), "=d"(hi)); double t3 = now();
  for (int i = 0; i < n; i++) __asm__ volatile("xgetbv" : "=a"(lo), "=d"(hi) : "c"(0)); double t4 = now();
  printf("CPUID us_per: cpuid0=%.2f cpuid4=%.2f rdtsc=%.3f xgetbv=%.3f\n", (t1-t0)/n, (t2-t1)/n, (t3-t2)/n, (t4-t3)/n);
  return 0;
}
C
  printf 'void _start(void){__asm__ volatile("mov $60,%%eax; xor %%edi,%%edi; syscall":::"memory");}\n' > bare.c
  printf 'int main(void){return 0;}\n' > m.c
  gcc -O2 -o cpuidt c.c && ./cpuidt
  gcc -O2 -static -nostdlib -o bare bare.c && gcc -O2 -static -o mstatic m.c && gcc -O2 -o mdyn m.c
  ex() { python3 - "$@" <<'PY'
import os, sys, time
argv = sys.argv[1:]; n = 300; t = []
for _ in range(n):
    s = time.perf_counter(); pid = os.posix_spawn(argv[0], argv, os.environ); os.waitpid(pid, 0); t.append((time.perf_counter() - s) * 1e6)
t.sort(); print("p50=%.0f p10=%.0f" % (t[n//2], t[n//10]))
PY
  }
  echo "SPAWN bare_nostdlib $(ex /root/bare)"
  echo "SPAWN static_glibc $(ex /root/mstatic)"
  echo "SPAWN dynamic_glibc $(ex /root/mdyn)"
  echo "SPAWN /bin/true $(ex /bin/true)"
  echo "SPAWN head $(ex /usr/bin/head -c 1 /dev/zero)"
  echo "SPAWN sync $(ex /bin/sync)"
  # How many CPUIDs one start runs: single-step it under gdb if there is one, else count with perf's sample spread.
  if command -v gdb >/dev/null; then
    gdb -q -batch -ex 'set pagination off' -ex 'starti' -ex 'python
import gdb
n=0; c=0
while True:
    try:
        insn = gdb.selected_frame().architecture().disassemble(gdb.selected_frame().pc())[0]["asm"]
    except Exception: break
    if insn.startswith("cpuid"): c += 1
    n += 1
    try: gdb.execute("stepi", to_string=True)
    except Exception: break
    if n > 3000000: break
print("CPUID count_in_one_start=%d insns=%d" % (c, n))
end' /root/mdyn 2>&1 | grep -E '^CPUID' || echo "CPUID gdb count failed"
  else echo "CPUID no gdb"; fi
elif [ "$KIND" = perfsmall ]; then
  apt-get install -y -q linux-perf >/root/apt.log 2>&1 || { apt-get update -q >/dev/null 2>&1; apt-get install -y -q linux-perf >>/root/apt.log 2>&1; }
  echo -1 > /proc/sys/kernel/perf_event_paranoid; echo 0 > /proc/sys/kernel/kptr_restrict
  d=/root/rootfs/small; mkdir -p $d; cd $d
  cp /proc/interrupts /root/irq.before
  s0=$(date +%s%N)
  perf record -e cpu-clock -F 4999 -a -g -o /root/small.data -- sh -c 'for i in $(seq 300); do head -c 65536 /dev/zero > f$i && sync; done' > /dev/null 2>&1
  echo "SMALL x300_ms=$(( ($(date +%s%N) - s0) / 1000000 )) (under perf)"
  awk 'NR==FNR{if(FNR>1){s=0; for(i=2;i<=NF&&$i~/^[0-9]+$/;i++) s+=$i; b[$1]=s}; next} FNR>1{s=0; for(i=2;i<=NF&&$i~/^[0-9]+$/;i++) s+=$i; d=s-b[$1]; if(d>100) printf "SMALLIRQ %s %d\n", $1, d}' /root/irq.before /proc/interrupts
  perf report -i /root/small.data --no-children --sort comm,dso --stdio -g none 2>/dev/null | grep -E '^ +[0-9]' | head -12 | sed 's/^/SCOMM /'
  perf report -i /root/small.data --no-children --sort sym --stdio -g none 2>/dev/null | grep -E '^ +[0-9]' | head -40 | sed 's/^/SSYM /'
  perf report -i /root/small.data --children --sort sym --stdio -g none 2>/dev/null | grep -E '^ +[0-9].*\[k\]' | head -60 | sed 's/^/SCHILD /'
  cd /root && rm -rf /root/rootfs
  cp /root/fs-io-workload.js /tmp/ 2>/dev/null
  perf record -e cpu-clock -F 999 -g -o /root/fsio.data -- env BENCH_SUITE=fs-io BENCH_MODE=large node /root/fs-io-workload.js > /root/fsio.out 2>&1
  tail -c 400 /root/fsio.out | tr '\n' ' ' | sed 's/^/FSIOOUT /'; echo
  perf report -i /root/fsio.data --no-children --sort dso --stdio -g none 2>/dev/null | grep -E '^ +[0-9]' | head -8 | sed 's/^/FDSO /'
  perf report -i /root/fsio.data --no-children --sort sym --stdio -g none 2>/dev/null | grep -E '^ +[0-9]' | head -30 | sed 's/^/FSYM /'
elif [ "$KIND" = small ]; then
  a=$(vm)
  echo "EXEC true_x500_ms=$(ms sh -c 'for i in $(seq 500); do /bin/true; done')"
  echo "EXEC node_x10_ms=$(ms sh -c 'for i in $(seq 10); do node -e 0; done')"
  d=/root/rootfs; mkdir -p $d
  echo "ROOTFS seq_write_256m_ms=$(ms sh -c "head -c 268435456 /dev/zero > $d/seq.bin && sync")"
  echo "ROOTFS seq_read_256m_ms=$(ms sh -c "cat $d/seq.bin > /dev/null")"
  mkdir -p $d/small
  echo "ROOTFS small_x100_ms=$(ms sh -c "cd $d/small && for i in \$(seq 100); do head -c 65536 /dev/zero > f\$i && sync; done")"
  python3 - <<'PY'
import os, time
d = "/root/rootfs/py"; os.makedirs(d, exist_ok=True)
buf = b"\0" * 65536
for how in ("fsync", "sync"):
    t = []
    for i in range(100):
        s = time.perf_counter()
        fd = os.open(f"{d}/{how}{i}", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
        os.write(fd, buf)
        os.fsync(fd) if how == "fsync" else os.sync()
        os.close(fd)
        t.append((time.perf_counter() - s) * 1e6)
    t.sort()
    print(f"ROOTFS py_write64k_{how}_us p50={t[50]:.0f} p90={t[90]:.0f}")
PY
  rm -rf $d
  echo "EXECVM $(vm)"
  for mode in default large; do
    out=$(cd /root && BENCH_SUITE=fs-io BENCH_MODE=$mode node /root/fs-io-workload.js 2>&1 | tail -1)
    echo "FSIO mode=$mode $(echo "$out" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);const m=j.meta||{};const k=["sequentialInsertsMs","batchInsertsMs","rangeQueriesMs","likeQueriesMs","updatesMs","transactionInsertsMs","concurrentReadsMs"];console.log("total="+Math.round(j.metric.value)+" "+k.map(x=>x.replace("Ms","")+"="+Math.round(m[x]??j[x]??-1)).join(" "))}catch(e){console.log("unparsed "+d.slice(0,300))}})')"
    rm -f /tmp/bench.db*
  done
  echo "MEM after: $(mi) $(vm)"
else
  ( p=($(st)); while sleep 2; do c=($(st)); t=$(( c[0]+c[1]+c[2]+c[3]+c[4] - p[0]-p[1]-p[2]-p[3]-p[4] )); [ $t -gt 0 ] || t=1
    echo "S usr=$(( (c[0]-p[0])*100/t )) sys=$(( (c[1]-p[1])*100/t )) idle=$(( (c[2]-p[2])*100/t )) steal=$(( (c[4]-p[4])*100/t )) $(vm)$(mi)"; p=("${c[@]}"); done ) > /root/samples.log &
  sampler=$!
  if [ -n "$PERF" ]; then
    t=$(date +%s); (apt-get install -y -q linux-perf >/root/apt.log 2>&1 || { apt-get update -q >/dev/null 2>&1 && apt-get install -y -q linux-perf >>/root/apt.log 2>&1; }); echo "PERF install_s=$(( $(date +%s) - t )) perf=$(ls /usr/bin/perf* 2>/dev/null | tr '\n' ' ') paranoid=$(cat /proc/sys/kernel/perf_event_paranoid) kptr=$(cat /proc/sys/kernel/kptr_restrict)"
    echo 0 > /proc/sys/kernel/kptr_restrict 2>/dev/null; echo -1 > /proc/sys/kernel/perf_event_paranoid 2>/dev/null
    PERFBIN=$(ls /usr/bin/perf_* /usr/bin/perf 2>/dev/null | head -1)
  fi
  cp /proc/interrupts /root/irq.before
  a=($(st)); va=$(vm)
  # During typecheck: how tsgo's memory is mapped (huge pages taken or not, and why).
  ( while sleep 1; do pid=$(pgrep -n tsgo) && break; done; sleep 15
    echo "SMAPS pid=$pid status: $(grep -E 'THP_enabled|VmRSS|Threads' /proc/$pid/status | tr -s ' \t' ' ' | tr '\n' ' ')"
    python3 - $pid <<'PY'
import sys, re
vmas=[]; cur=None
for line in open(f"/proc/{sys.argv[1]}/smaps"):
    m = re.match(r"^([0-9a-f]+)-([0-9a-f]+) ", line)
    if m:
        cur = {"r": line.strip()[:60], "sz": int(m[2],16)-int(m[1],16), "anon":0, "ah":0, "el":None, "fl":""}; vmas.append(cur); continue
    k, _, v = line.partition(":")
    if k == "Anonymous": cur["anon"] = int(v.split()[0])
    elif k == "AnonHugePages": cur["ah"] = int(v.split()[0])
    elif k == "THPeligible": cur["el"] = v.strip()
    elif k == "VmFlags": cur["fl"] = v.strip()
big=[x for x in vmas if x["sz"]>=2<<20]
print("SMAPS vmas=%d ge2m=%d eligible=%d nh=%d hg=%d anon=%dM anon_huge=%dM" % (len(vmas), len(big), sum(x["el"]=="1" for x in vmas), sum(" nh" in " "+x["fl"] for x in vmas), sum(" hg" in " "+x["fl"] for x in vmas), sum(x["anon"] for x in vmas)>>10, sum(x["ah"] for x in vmas)>>10))
for x in sorted(vmas, key=lambda x: -x["anon"])[:6]:
    print("SMAPS big", x["r"], "size=%dM anon=%dM huge=%dM eligible=%s flags=%s" % (x["sz"]>>20, x["anon"]>>10, x["ah"]>>10, x["el"], x["fl"]))
PY
  ) > /root/smaps.log 2>&1 &
  [ -z "$PERFBIN" ] || { $PERFBIN record -e cpu-clock -F 499 -a -g -o /root/perf.data >/root/perf.log 2>&1 & perfpid=$!; }
  BENCH_ROOT=/tmp/opencode-provider-benchmark BENCH_PROVIDER=floo BENCH_REGION=unknown bash /root/dax-benchmark.sh > /root/build.log 2>&1
  b=($(st))
  [ -z "$perfpid" ] || { kill -INT $perfpid; wait $perfpid; tail -3 /root/perf.log; }
  kill $sampler
  awk 'NR==FNR{if(FNR>1){k=$1; s=0; for(i=2;i<=NF&&$i~/^[0-9]+$/;i++) s+=$i; b[k]=s}; next} FNR>1{k=$1; s=0; for(i=2;i<=NF&&$i~/^[0-9]+$/;i++) s+=$i; d=s-b[k]; if(d>1000) printf "IRQ %s %d\n", k, d}' /root/irq.before /proc/interrupts
  if [ -f /root/perf.data ]; then
    $PERFBIN report -i /root/perf.data --no-children --sort dso --stdio -g none 2>/dev/null | grep -E '^ +[0-9]' | head -8 | sed 's/^/PDSO /'
    $PERFBIN report -i /root/perf.data --no-children --sort sym --stdio -g none 2>/dev/null | grep -E '^ +[0-9].*\[k\]' | head -25 | sed 's/^/PSYM /'
    for f in smp_call_function_many_cond __pv_queued_spin_lock_slowpath clear_page_erms do_user_addr_fault lzo1x_1_do_compress_safe; do
      $PERFBIN report -i /root/perf.data --no-children --symbols=$f --stdio -G -g caller,0.5,callee,function,percent --percent-limit 0.2 2>/dev/null | grep -v '^#' | grep -v '^$' | head -45 | sed "s/^/PCALL $f /"
    done
  fi
  [ ! -f /root/smaps.log ] || cat /root/smaps.log
  grep -E '^BENCH_(PHASE|FAIL|ERROR)' /root/build.log | tr '\t' ' ' | tr '\n' ' '; echo
  grep -q '^BENCH_FAIL' /root/build.log && grep -v '^BENCH_' /root/build.log | tail -20
  echo "DAXCPU usr_ticks=$((b[0]-a[0])) sys_ticks=$((b[1]-a[1])) idle_ticks=$((b[2]-a[2])) steal_ticks=$((b[4]-a[4]))"
  echo "DAXVM before: $va"
  echo "DAXVM after:  $(vm)"
  echo "DAXMEM peak_anonhuge=$(grep -o 'AnonHugePages:=[0-9]*' /root/samples.log | cut -d= -f2 | sort -n | tail -1)M peak_anon=$(grep -o 'AnonPages:=[0-9]*' /root/samples.log | cut -d= -f2 | sort -n | tail -1)M"
fi
