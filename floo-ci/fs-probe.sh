# Runs inside a floo sandbox: where a default sandbox's filesystem time goes (round 3).
now() { date +%s%N; }
t() { local s=$(now); eval "$2" >/dev/null 2>&1; local e=$(now); echo "T $1 $(( (e-s)/1000000 )) ms"; }
mi() { awk '/^(MemFree|MemAvailable|Cached|Dirty|Writeback):/{printf "%s=%dM ", $1, $2/1024}' /proc/meminfo; }
sampled() {  # name cmd: run cmd, printing meminfo every 200 ms
  ( while :; do echo "  S $(( ($(now)-$1)/1000000 ))ms $(mi)"; sleep 0.2; done ) & local p=$!
  t "$2" "$3"; kill $p; wait $p 2>/dev/null
}
id; echo "$(mi)"
mount -t debugfs none /sys/kernel/debug 2>/dev/null; ls /sys/kernel/debug/bdi 2>/dev/null | head
bdi() { for b in /sys/kernel/debug/bdi/*/stats; do echo "$b: $(grep -E 'BdiWriteBandwidth|DirtyThresh|BackgroundThresh|BdiDirtyThresh' $b | tr -s ' ' | tr '\n' ' ')"; done 2>/dev/null; }
bdi
cd "$HOME"; mkdir -p probe && cd probe
echo "== default dirty settings: 256 MiB new file + sync, x3"
for r in 1 2 3; do sampled $(now) "new256-$r" "head -c 268435456 /dev/zero > seq.bin && sync"; rm -f seq.bin; sync; done
bdi
echo "== write without sync (where does the time go)"
t "new256-nosync" "head -c 268435456 /dev/zero > seq.bin"; echo "$(mi)"; t "then-sync" "sync"; rm -f seq.bin; sync
echo "== vm.dirty_ratio=60 background=30"
sysctl -w vm.dirty_ratio=60 vm.dirty_background_ratio=30 2>&1
for r in 1 2 3; do sampled $(now) "hi-dirty-new256-$r" "head -c 268435456 /dev/zero > seq.bin && sync"; rm -f seq.bin; sync; done
t "hi-dirty-small" "mkdir -p sm && cd sm && for i in \$(seq 100); do head -c 65536 /dev/zero > f\$i && sync || exit 1; done"
bdi
echo "== vm.dirty_ratio=20 background=10, drop caches first"
sysctl -w vm.dirty_ratio=20 vm.dirty_background_ratio=10 >/dev/null
sync; echo 3 > /proc/sys/vm/drop_caches 2>/dev/null; echo "$(mi)"
sampled $(now) "dropped-new256" "head -c 268435456 /dev/zero > seq.bin && sync"; rm -f seq.bin; sync
