# Runs inside a floo sandbox: where a default sandbox's filesystem time goes.
now() { date +%s%N; }
t() { local s=$(now); eval "$2" >/dev/null 2>&1; local e=$(now); echo "T $1 $(( (e-s)/1000000 )) ms"; }
steal() { awk '/^cpu /{print "STAT user="$2" sys="$4" idle="$5" iowait="$6" steal="$9}' /proc/stat; }
echo "== env"; nproc; free -m | head -2; uname -r; cat /proc/cmdline; echo
df -h "$HOME" /tmp | cat; mount | grep -E " / | /tmp |$HOME" | cat
for d in /sys/block/vd*; do echo "$d rot=$(cat $d/queue/rotational) maxkb=$(cat $d/queue/max_sectors_kb) nr=$(cat $d/queue/nr_requests) sched=$(cat $d/queue/scheduler) wc=$(cat $d/queue/write_cache 2>/dev/null)"; done
sysctl vm.dirty_ratio vm.dirty_background_ratio vm.dirty_expire_centisecs vm.dirty_writeback_centisecs 2>/dev/null
echo "thp=$(cat /sys/kernel/mm/transparent_hugepage/enabled) clock=$(cat /sys/devices/system/clocksource/clocksource0/current_clocksource)"
grep -E "MHz|model name" /proc/cpuinfo | head -2; cat /sys/devices/system/cpu/vulnerabilities/* 2>/dev/null | sort | uniq -c | head
command -v fsync || echo "no fsync binary"
cd "$HOME"; mkdir -p probe && cd probe
for round in 1 2; do
  echo "== round $round"; steal
  t mem256-first "node -e 'const b=Buffer.alloc(256<<20,1);const t=process.hrtime.bigint();b.fill(2);console.log(Number(process.hrtime.bigint()-t)/1e6)'"
  node -e 'const t0=process.hrtime.bigint();const b=Buffer.allocUnsafeSlow(256<<20);b.fill(1);const t1=process.hrtime.bigint();b.fill(2);const t2=process.hrtime.bigint();console.log("MEM first-touch 256MiB",Number(t1-t0)/1e6,"ms, refill",Number(t2-t1)/1e6,"ms")'
  t cpu-loop "node -e 'let x=0;for(let i=0;i<3e8;i++)x+=i;'"
  steal
  t seq-write-nosync "head -c 268435456 /dev/zero > seq.bin"
  t seq-fsync "fsync seq.bin || sync"
  t seq-read "cat seq.bin"
  rm -f seq.bin; sync
  t seq-write+fsync "head -c 268435456 /dev/zero > seq.bin && (fsync seq.bin || sync)"
  rm -f seq.bin; sync
  steal
  t exec-200-true "for i in \$(seq 200); do /bin/true; done"
  t exec-200-head "for i in \$(seq 200); do head -c 65536 /dev/zero > s\$i; done"
  t small-100-fsync "for i in \$(seq 100); do head -c 65536 /dev/zero > f\$i && (fsync f\$i || sync); done"
  rm -f f* s*
  t fsync-100-only "head -c 65536 /dev/zero > one; for i in \$(seq 100); do fsync one; done"
  t sync-100 "for i in \$(seq 100); do sync; done"
  steal
done
echo "== vmstat"; grep -E "pgfault|pgmajfault|nr_dirty|nr_writeback|thp_fault" /proc/vmstat
