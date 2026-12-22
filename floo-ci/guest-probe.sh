# Runs inside a floo sandbox (guest-probe.mts): where the CPU bench's dd|openssl pipeline loses
# throughput against raw openssl, cross-vCPU wakeup cost, idle driver, steal; then fs-io on /tmp vs /dev/shm.
# What one `node -v` costs: wall, user and system time of the first in this guest, then the mean of 20.
if [ -n "$NODE_ONLY" ]; then
  TIMEFORMAT='wall_s=%R user_s=%U sys_s=%S'
  ticks() { awk '/^cpu /{print "user="$2" sys="$4" idle="$5" iowait="$6" steal="$9}' /proc/stat; }
  echo "NODE before $(ticks) version=$(readlink -f "$(command -v node)")"
  echo "NODE first $( { time node -v > /dev/null; } 2>&1 )"
  echo "NODE second $( { time node -v > /dev/null; } 2>&1 )"
  echo "NODE after2 $(ticks)"
  echo "NODE x20 $( { time for i in $(seq 20); do node -v > /dev/null; done; } 2>&1 )"
  echo "NODE after22 $(ticks)"
  echo "NODE faults $(node -e 'const r=process.resourceUsage();console.log(JSON.stringify({minor:r.minorPageFault,major:r.majorPageFault,user_us:r.userCPUTime,sys_us:r.systemCPUTime}))')"
  sync; echo 3 > /proc/sys/vm/drop_caches 2>/dev/null
  echo "NODE after_drop_caches $( { time node -v > /dev/null; } 2>&1 )"
  exit 0
fi
t() { local s=$(date +%s%N); "$@" >/dev/null 2>&1; echo $(( ($(date +%s%N) - s) / 1000000 )); }
N=$(nproc)
st() { awk '/^cpu /{print $2+$3, $4, $5, $9}' /proc/stat; }
echo "FACT nproc=$N mem=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)M idle_driver=$(cat /sys/devices/system/cpu/cpuidle/current_driver 2>&1) governor=$(cat /sys/devices/system/cpu/cpuidle/current_governor_ro 2>&1)"
echo "FACT haltpoll: $(for f in /sys/module/haltpoll/parameters/* /sys/module/cpuidle_haltpoll/parameters/*; do [ -r $f ] && printf '%s=%s ' $(basename $f) $(cat $f); done)"
echo "FACT threads_per_core=$(lscpu 2>/dev/null | awk -F: '/Thread\(s\) per core/{print $2}' | xargs) siblings=$(cat /sys/devices/system/cpu/cpu0/topology/thread_siblings_list 2>&1)"
echo "SPEED single=$(openssl speed -seconds 2 -bytes 1048576 -evp sha256 2>/dev/null | tail -1 | awk '{print $NF}')"
a=($(st)); m=$(openssl speed -multi $N -seconds 3 -bytes 1048576 -evp sha256 2>/dev/null | tail -1 | awk '{print $NF}'); b=($(st))
echo "SPEED multi$N=$m steal_ticks=$((b[3]-a[3])) idle_ticks=$((b[2]-a[2]))"
for r in 1 2; do
  echo "PIPE r$r bench_single_4G_ms=$(t sh -c 'dd if=/dev/zero bs=1M count=4096 | openssl dgst -sha256')"
  echo "PIPE r$r same_cpu_4G_ms=$(t taskset -c 0 sh -c 'dd if=/dev/zero bs=1M count=4096 | openssl dgst -sha256')"
  if [ $N -gt 1 ]; then
    echo "PIPE r$r split_cpu_4G_ms=$(t sh -c 'taskset -c 0 dd if=/dev/zero bs=1M count=4096 | taskset -c 1 openssl dgst -sha256')"
  fi
  head -c 1073741824 /dev/zero > /dev/shm/z1g
  echo "PIPE r$r file_1G_x4_ms=$(t sh -c 'for i in 1 2 3 4; do openssl dgst -sha256 /dev/shm/z1g; done')"
  rm -f /dev/shm/z1g
  a=($(st))
  ms=$(t sh -c 'for i in $(seq 1 '$N'); do (dd if=/dev/zero bs=1M count=2048 | openssl dgst -sha256) & done; wait')
  b=($(st))
  echo "PIPE r$r bench_multi_${N}x2G_ms=$ms steal_ticks=$((b[3]-a[3])) idle_ticks=$((b[2]-a[2])) user_ticks=$((b[0]-a[0])) sys_ticks=$((b[1]-a[1]))"
done
python3 - <<'PY' 2>&1
import os, time
def pingpong(c1, c2, n=20000):
    r1, w1 = os.pipe(); r2, w2 = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.sched_setaffinity(0, {c2})
        for _ in range(n):
            os.read(r1, 1); os.write(w2, b"x")
        os._exit(0)
    os.sched_setaffinity(0, {c1})
    s = time.perf_counter()
    for _ in range(n):
        os.write(w1, b"x"); os.read(r2, 1)
    us = (time.perf_counter() - s) / n * 1e6
    os.waitpid(pid, 0)
    return us
n = os.cpu_count()
print("WAKE same_cpu_roundtrip_us=%.1f" % pingpong(0, 0))
if n > 1:
    print("WAKE cross_cpu_roundtrip_us=%.1f" % pingpong(0, 1))
    # with a sleeper gap: the other vCPU goes idle between messages
    r1, w1 = os.pipe(); r2, w2 = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.sched_setaffinity(0, {1})
        for _ in range(2000):
            os.read(r1, 1); os.write(w2, b"x")
        os._exit(0)
    os.sched_setaffinity(0, {0})
    tot = 0.0
    for _ in range(2000):
        time.sleep(0.001)
        s = time.perf_counter(); os.write(w1, b"x"); os.read(r2, 1); tot += time.perf_counter() - s
    os.waitpid(pid, 0)
    print("WAKE cross_cpu_after_1ms_idle_roundtrip_us=%.1f" % (tot / 2000 * 1e6))
PY
if [ "${FSIO:-1}" = 1 ]; then
  sed 's#/tmp/bench.db#/dev/shm/bench.db#' /root/fs-io-workload.js > /root/fs-io-shm.js
  for mode in default large; do
    for where in tmp shm; do
      s=/root/fs-io-workload.js; [ $where = shm ] && s=/root/fs-io-shm.js
      out=$(cd /root && BENCH_SUITE=fs-io BENCH_MODE=$mode node $s 2>&1 | tail -1)
      echo "FSIO mode=$mode where=$where $(echo "$out" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);const m=j.meta||{};const k=["sequentialInsertsMs","batchInsertsMs","rangeQueriesMs","likeQueriesMs","updatesMs","transactionInsertsMs","concurrentReadsMs"];console.log("total="+Math.round(j.metric.value)+" "+k.map(x=>x.replace("Ms","")+"="+Math.round(m[x]??j[x]??-1)).join(" "))}catch(e){console.log("unparsed "+d.slice(0,300))}})')"
    done
  done
fi
