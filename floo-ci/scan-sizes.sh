# Runs inside a floo sandbox (scan-probe.mts): the fs-io suite as the bench runs it, each mode twice.
cd /root
echo "FACT nproc=$(nproc) mem=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)M"
for i in 1 2; do for m in default fsync large; do BENCH_SUITE=fs-io BENCH_MODE=$m node fs-io-workload.js 2>/dev/null | tail -1 | sed "s/^/FSIO $m /"; done; done
