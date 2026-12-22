# Runs inside an 8 vCPU sandbox (dax-probe.mts): where the DAX build's time goes, then the type check again under
# one guest setting at a time. Lines: FACT, DELTA (what /proc counted over a step), RUN, PERF.
T=/sys/kernel/mm/transparent_hugepage
snap() { { awk '/^cpu /{print "user",$2+$3;print "sys",$4;print "idle",$5;print "iowait",$6;print "irq",$7+$8;print "steal",$9} /^ctxt/{print "ctxt",$2} /^processes/{print "forks",$2}' /proc/stat
  grep -E '^(pgfault|pgmajfault|thp_fault_alloc|thp_fault_fallback|thp_collapse_alloc|pgpgin|pgpgout|nr_tlb_remote_flush|nr_tlb_local_flush_all|compact_stall|pgscan_direct) ' /proc/vmstat
  awk '/^(TLB|RES|CAL|LOC):/{s=0;for(i=2;i<=NF&&$i~/^[0-9]+$/;i++)s+=$i;sub(":","",$1);print "int_" $1,s}' /proc/interrupts
  awk '$1=="some"{split($5,a,"=");print "psi_cpu_us",a[2]}' /proc/pressure/cpu 2>/dev/null; awk '$1=="some"{split($5,a,"=");print "psi_io_us",a[2]}' /proc/pressure/io 2>/dev/null
  } > /tmp/snap.$1; }
delta() { echo "DELTA $3 $(awk 'NR==FNR{a[$1]=$2;next}{d=$2-a[$1]; if(d)printf "%s=%d ",$1,d}' /tmp/snap.$1 /tmp/snap.$2) mem_avail_mib=$(awk '/MemAvail/{print int($2/1024)}' /proc/meminfo)"; }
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
main)
  tc warm1; small always; tc mthp64_1; small never; tc warm2; small always; tc mthp64_2; small never
  echo 3 > /proc/sys/vm/drop_caches; tc dropped_cache
  (apt-get install -y -qq linux-perf >/dev/null 2>&1); P=$(ls /usr/bin/perf* | head -1)
  $P record -a -e cpu-clock -F 199 -g -o /tmp/perf.data -- bun typecheck --force > /tmp/perf.log 2>&1; tail -2 /tmp/perf.log
  $P report -i /tmp/perf.data --no-children -g none --sort comm 2>/dev/null | grep -v '^#' | grep . | head -14 | sed 's/^/PERF comm /'
  $P report -i /tmp/perf.data --no-children -g none --sort dso 2>/dev/null | grep -v '^#' | grep . | head -12 | sed 's/^/PERF dso /'
  $P report -i /tmp/perf.data --no-children -g none --sort sym 2>/dev/null | grep -v '^#' | grep . | head -45 | sed 's/^/PERF sym /' ;;
esac
