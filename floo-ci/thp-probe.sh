# Runs inside a floo sandbox (thp-probe.mts). Usage: bash thp-probe.sh <never|always|madvise> <small|dax>
# Sets the guest's transparent huge pages, then times what the compute and filesystem benches run.
THP=$1 KIND=$2
st() { awk '/^cpu /{print $2+$3, $4, $5, $6, $9}' /proc/stat; }
vm() { awk '/^(pgfault|pgmajfault|thp_fault_alloc|thp_collapse_alloc|pgmigrate_success|compact_migrate_scanned|compact_stall|compact_daemon_wake|pswpout|pgsteal_kswapd|pgsteal_direct|kswapd_low_wmark_hit_quickly|workingset_refault_anon) /{printf "%s=%s ", $1, $2}' /proc/vmstat; }
mi() { awk '/^(MemTotal|MemFree|AnonPages|AnonHugePages|Shmem):/{printf "%s=%dM ", $1, $2/1024}' /proc/meminfo; }
case $THP in
  nocompact) echo never > /sys/kernel/mm/transparent_hugepage/enabled; echo 0 > /proc/sys/vm/compaction_proactiveness; echo 0 > /proc/sys/vm/watermark_boost_factor ;;
  *) echo "$THP" > /sys/kernel/mm/transparent_hugepage/enabled || echo "FACT thp write refused" ;;
esac
echo "FACT compaction_proactiveness=$(cat /proc/sys/vm/compaction_proactiveness) watermark_boost_factor=$(cat /proc/sys/vm/watermark_boost_factor) watermark_scale_factor=$(cat /proc/sys/vm/watermark_scale_factor) extfrag=$(cat /proc/sys/vm/extfrag_threshold) min_free_kb=$(cat /proc/sys/vm/min_free_kbytes)"
echo "FACT thp=$(cat /sys/kernel/mm/transparent_hugepage/enabled) defrag=$(cat /sys/kernel/mm/transparent_hugepage/defrag) nproc=$(nproc) $(mi)"
echo "FACT egress=$(curl -s -m 5 https://checkip.amazonaws.com)"
ms() { local s=$(date +%s%N); "$@" >/dev/null 2>&1; echo $(( ($(date +%s%N) - s) / 1000000 )); }
# Per-core speed now, so rounds on a busier host can be told apart.
echo "CAL sha_1g_ms=$(ms sh -c 'head -c 1073741824 /dev/zero | openssl dgst -sha256')"
if [ "$KIND" = perfsmall ]; then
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
