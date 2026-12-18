# Runs inside a floo sandbox: the rootfs bench's steps, cold or after the guest's memory was touched once (round 4).
now() { date +%s%N; }
t() { local s=$(now); eval "$2" >/dev/null 2>&1; local e=$(now); echo "T $1 $(( (e-s)/1000000 )) ms"; }
mi() { awk '/^(MemFree|Cached|Dirty|Writeback):/{printf "%s=%dM ", $1, $2/1024}' /proc/meminfo; }
cd "$HOME"; mkdir -p probe && cd probe
if [ "$PRETOUCH" = 1 ]; then
  t "pretouch-350M" "node -e 'Buffer.alloc(350<<20, 1)'"; echo "  $(mi)"
  t "pretouch-again" "node -e 'Buffer.alloc(350<<20, 1)'"
fi
for r in 1 2 3; do
  t "seq$r" "head -c 268435456 /dev/zero > seq.bin && sync"; echo "  $(mi)"
  t "read$r" "cat seq.bin"
  t "small$r" "mkdir -p sm$r && cd sm$r && for i in \$(seq 100); do head -c 65536 /dev/zero > f\$i && sync || exit 1; done"
  rm -rf seq.bin sm$r; sync
done
