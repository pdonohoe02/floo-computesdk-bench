# The scan and the fs-io suite on the machine this runs on, no sandbox: what its core alone does.
cd "$(dirname "$0")"
echo "FACT $(uname -r) nproc=$(nproc) $(lscpu | sed -n 's/^Model name: */cpu=/p') $(lscpu | grep -E 'Thread|L2|L3|max MHz' | tr -s ' ' | paste -sd' ') thp=$(cat /sys/kernel/mm/transparent_hugepage/enabled) node=$(node -v)"
grep -i specul /proc/self/status | paste -sd' '
gcc -O2 -w -o /tmp/micro scan-micro.c && for i in 1 2; do echo "MICRO $(/tmp/micro | paste -sd' ')"; done
for L in warm base; do L=$L node scan-like.js 2>/dev/null | tail -2; done; L=mmap MMAP=1 node scan-like.js 2>/dev/null | tail -2
bash ./scan-build.sh /tmp/build
for i in 1 2; do for b in node o2 pgo; do /tmp/build/$b $b | tail -1; done; /tmp/build/node node-ssbd ssbd | tail -1; done
mkdir -p /tmp/s; cp ../benchmarks/stealth/scripts/fs-io-workload.js /tmp/s/; cp ../benchmarks/stealth/scripts/fs-io-stdout.js /tmp/s/stdout.js; cd /tmp/s
for i in 1 2; do for m in default fsync large; do BENCH_MODE=$m node fs-io-workload.js 2>/dev/null | tail -1 | sed "s/^/FSIO $m /"; done; done
