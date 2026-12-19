# Runs inside a default-size floo sandbox (guest-probe.mts): what the guest kernel and CPU cost
# per syscall, page-cache read, pipe and clock read, and fs-io's SQLite suite on /tmp vs /dev/shm.
t() { local s=$(date +%s%N); "$@" >/dev/null 2>&1; echo $(( ($(date +%s%N) - s) / 1000000 )); }
echo "FACT nproc=$(nproc) mem=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)M kernel=$(uname -r)"
echo "FACT model=$(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | xargs) family=$(grep -m1 'cpu family' /proc/cpuinfo | cut -d: -f2 | xargs) modelno=$(grep -m1 '^model\s' /proc/cpuinfo | cut -d: -f2 | xargs) mhz=$(awk -F: '/cpu MHz/{print $2; exit}' /proc/cpuinfo)"
echo "FACT flags_of_note=$(grep -m1 '^flags' /proc/cpuinfo | tr ' ' '\n' | grep -xE 'sha_ni|avx512f|avx2|pcid|invpcid|md_clear|arch_capabilities|ibrs_enhanced|hypervisor|tsc_known_freq|constant_tsc|nonstop_tsc|rdpid|fsrm|erms|ssbd|ibpb|stibp|flush_l1d|amx_tile|tsc_deadline_timer' | tr '\n' ' ')"
echo "FACT cmdline=$(cat /proc/cmdline)"
echo "FACT clocksource=$(cat /sys/devices/system/clocksource/clocksource0/current_clocksource) available=$(cat /sys/devices/system/clocksource/clocksource0/available_clocksource)"
for f in /sys/devices/system/cpu/vulnerabilities/*; do echo "VULN $(basename $f): $(cat $f)"; done
echo "FACT mounts: $(awk '$2=="/"||$2=="/tmp"||$2=="/dev/shm"||$2=="/root"{printf "%s %s %s %s; ", $2, $1, $3, $4}' /proc/mounts)"
echo "FACT dmesg_mitig=$(dmesg 2>/dev/null | grep -iE 'mitigat|spectre|retbleed|pti|mds|tsx|gds|its' | head -12 | tr '\n' '|')"
for r in 1 2; do
  echo "MICRO r$r syscalls_2M_ms=$(t dd if=/dev/zero of=/dev/null bs=1 count=1000000)"
  dd if=/dev/urandom of=/tmp/f64 bs=1M count=64 2>/dev/null; cat /tmp/f64 >/dev/null
  echo "MICRO r$r pread4k_64M_x8_ms=$(t sh -c 'for i in 1 2 3 4 5 6 7 8; do dd if=/tmp/f64 of=/dev/null bs=4k; done')"
  echo "MICRO r$r pipe_2G_ms=$(t sh -c 'dd if=/dev/zero bs=1M count=2048 | cat >/dev/null')"
  echo "MICRO r$r sha_pipe_2G_ms=$(t sh -c 'dd if=/dev/zero bs=1M count=2048 | openssl dgst -sha256')"
  echo "MICRO r$r openssl_speed=$(openssl speed -seconds 2 -bytes 1048576 -evp sha256 2>/dev/null | tail -1 | awk '{print $NF}')"
  echo "MICRO r$r clock_1M_ms=$(node -e 'const s=process.hrtime.bigint();let x=0n;for(let i=0;i<1e6;i++)x+=process.hrtime.bigint();console.log(Number((process.hrtime.bigint()-s)/1000000n))')"
  echo "MICRO r$r memcpy_ms=$(node -e 'const a=Buffer.alloc(64<<20,1),b=Buffer.alloc(64<<20);const s=Date.now();for(let i=0;i<32;i++)a.copy(b);console.log(Date.now()-s)')"
done
sed 's#/tmp/bench.db#/dev/shm/bench.db#' /root/fs-io-workload.js > /root/fs-io-shm.js
for mode in default large; do
  for where in tmp shm; do
    s=/root/fs-io-workload.js; [ $where = shm ] && s=/root/fs-io-shm.js
    out=$(BENCH_SUITE=fs-io BENCH_MODE=$mode node $s 2>&1 | tail -1)
    echo "FSIO mode=$mode where=$where $(echo "$out" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);const m=j.meta||{};const k=["sequentialInsertsMs","batchInsertsMs","rangeQueriesMs","likeQueriesMs","updatesMs","transactionInsertsMs","concurrentReadsMs"];console.log("total="+Math.round(j.metric.value)+" "+k.map(x=>x.replace("Ms","")+"="+Math.round(m[x]??j[x]??-1)).join(" "))}catch(e){console.log("unparsed "+d.slice(0,300))}})')"
  done
done
