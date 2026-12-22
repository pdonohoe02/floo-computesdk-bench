# Runs inside a floo sandbox (scan-probe.mts): one scan under Node's SQLite and under the same source built other ways.
cd /root; chmod +x bin-*
grep -i specul /proc/self/status | paste -sd' '
echo "FACT $(uname -r) nproc=$(nproc)"
for r in 1 2 3; do
  L=image-node node scan-like.js 2>/dev/null | tail -1
  for b in node o2 pgo; do ./bin-$b $b | tail -1; done
done
./bin-node node-ssbd ssbd | tail -1
awk '/^cpu /{print "steal_ticks="$9}' /proc/stat
