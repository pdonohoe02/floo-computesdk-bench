# Runs inside a floo sandbox (guest-probe.mts): where the CPU bench's dd|openssl pipeline loses
# throughput against raw openssl, cross-vCPU wakeup cost, idle driver, steal; then fs-io on /tmp vs /dev/shm.
t() { local s=$(date +%s%N); "$@" >/dev/null 2>&1; echo $(( ($(date +%s%N) - s) / 1000000 )); }
N=$(nproc)
st() { awk '/^cpu /{print $2+$3, $4, $5, $9}' /proc/stat; }
echo "FACT nproc=$N mem=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)M idle_driver=$(cat /sys/devices/system/cpu/cpuidle/current_driver 2>&1) governor=$(cat /sys/devices/system/cpu/cpuidle/current_governor_ro 2>&1)"
echo "FACT haltpoll: $(for f in /sys/module/haltpoll/parameters/* /sys/module/cpuidle_haltpoll/parameters/*; do [ -r $f ] && printf '%s=%s ' $(basename $f) $(cat $f); done)"
echo "FACT threads_per_core=$(lscpu 2>/dev/null | awk -F: '/Thread\(s\) per core/{print $2}' | xargs) siblings=$(cat /sys/devices/system/cpu/cpu0/topology/thread_siblings_list 2>&1)"
echo "FACT cmdline=$(cat /proc/cmdline | tr ' ' '\n' | grep -v -E '^(ip|hybrid)=' | tr '\n' ' ')"
echo "FACT kernel=$(uname -r) vuln: $(cd /sys/devices/system/cpu/vulnerabilities 2>/dev/null && for f in *; do printf '%s=[%s] ' $f "$(cat $f)"; done)"
echo "FACT mounts: $(findmnt -no TARGET,FSTYPE,OPTIONS / ; findmnt -no TARGET,FSTYPE,OPTIONS /tmp; findmnt -no TARGET,FSTYPE,OPTIONS /root) | sched: $(for d in /sys/block/*/queue/scheduler; do printf '%s=%s ' $(echo $d | cut -d/ -f4) "$(cat $d)"; done)"
python3 - <<'PY' 2>&1
import os, time
n=200000; s=time.perf_counter()
for _ in range(n): os.getppid()
print("SYSCALL getppid_ns=%.0f" % ((time.perf_counter()-s)/n*1e9))
fd=os.open("/dev/zero", os.O_RDONLY); s=time.perf_counter()
for _ in range(n): os.read(fd, 64)
print("SYSCALL read64_zero_ns=%.0f" % ((time.perf_counter()-s)/n*1e9))
PY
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

# Does the machine's own I/O (firecracker's threads, on the host) eat the guest's CPU limit? A CPU loop
# on the last vCPU alone, then beside disk writes that bypass the guest's cache (each one a VMM job).
if [ $N -gt 1 ]; then
  L=$((N-1))
  loop() { taskset -c $L python3 -c 'import time;s=time.perf_counter();x=0
for i in range(30000000): x+=i
print(int((time.perf_counter()-s)*1000))'; }
  echo "VMM loop_alone_ms=$(loop) loop_alone2_ms=$(loop)"
  ( for i in 1 2 3 4 5 6; do taskset -c 0 dd if=/dev/zero of=/root/vmm.bin bs=1M count=512 oflag=direct conv=fsync 2>/dev/null; done ) & io=$!
  sleep 0.3; a=($(st))
  echo "VMM loop_beside_direct_writes_ms=$(loop) loop2_ms=$(loop) steal_ticks_during=$(b=($(st)); echo $((b[3]-a[3])))"
  wait $io; rm -f /root/vmm.bin
  s0=$(date +%s%N); taskset -c 0 dd if=/dev/zero of=/root/vmm.bin bs=1M count=1024 oflag=direct conv=fsync 2>/dev/null; echo "VMM direct_write_1G_ms=$(( ($(date +%s%N)-s0)/1000000 ))"; rm -f /root/vmm.bin
fi
if [ "${FSIO:-1}" = 1 ]; then
  sed 's#/tmp/bench.db#/dev/shm/bench.db#' /root/fs-io-workload.js > /root/fs-io-shm.js
  sed 's#/tmp/bench.db#/root/bench.db#' /root/fs-io-workload.js > /root/fs-io-root.js
  for mode in ${FSIO_MODES:-default fsync}; do
    for where in tmp root shm; do
      s=/root/fs-io-workload.js; [ $where = shm ] && s=/root/fs-io-shm.js; [ $where = root ] && s=/root/fs-io-root.js
      out=$(cd /root && { TIMEFORMAT='%R %U %S'; time BENCH_SUITE=fs-io BENCH_MODE=$mode node $s > /root/fsio.out 2>&1; } 2> /root/fsio.time; tail -1 /root/fsio.out)
      echo "FSIOTIME mode=$mode where=$where real_user_sys=$(cat /root/fsio.time) thp=$(cat /sys/kernel/mm/transparent_hugepage/enabled 2>&1)"
      echo "FSIO mode=$mode where=$where $(echo "$out" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);const m=j.meta||{};const k=["sequentialInsertsMs","batchInsertsMs","rangeQueriesMs","likeQueriesMs","updatesMs","transactionInsertsMs","concurrentReadsMs"];console.log("total="+Math.round(j.metric.value)+" "+k.map(x=>x.replace("Ms","")+"="+Math.round(m[x]??j[x]??-1)).join(" "))}catch(e){console.log("unparsed "+d.slice(0,300))}})')"
    done
  done
fi
