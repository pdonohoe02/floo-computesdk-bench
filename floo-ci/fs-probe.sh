# Runs inside a floo sandbox: where a default sandbox's filesystem time goes (round 2).
now() { date +%s%N; }
t() { local s=$(now); eval "$2" >/dev/null 2>&1; local e=$(now); echo "T $1 $(( (e-s)/1000000 )) ms"; }
st() { awk '/^cpu /{printf "STAT iowait=%s steal=%s ", $6, $9}' /proc/stat; awk '/^(nr_dirty|nr_writeback) /{printf "%s=%s ", $1, $2}' /proc/vmstat; echo; }
cd "$HOME"; mkdir -p probe && cd probe
echo "== bench sequence x3 (256 MiB + sync, read, 100 x 64 KiB + sync)"
for r in 1 2 3; do
  t "bench$r-seq" "head -c 268435456 /dev/zero > seq.bin && sync"
  t "bench$r-read" "cat seq.bin"
  t "bench$r-small" "mkdir -p small$r && cd small$r && for i in \$(seq 100); do head -c 65536 /dev/zero > f\$i && sync || exit 1; done"
  st; rm -rf seq.bin small$r; sync
done
echo "== size sweep (write + sync), 2 s apart"
for mb in 32 64 96 128 192 256 384; do
  sleep 2; t "size-$mb" "head -c $((mb<<20)) /dev/zero > s.bin && sync"; st; rm -f s.bin; sync
done
echo "== direct IO (guest page cache bypassed)"
t "direct-256" "dd if=/dev/zero of=d.bin bs=1M count=256 oflag=direct"; st; rm -f d.bin; sync
t "direct-256-again" "dd if=/dev/zero of=d.bin bs=1M count=256 oflag=direct"; st; rm -f d.bin; sync
echo "== same 256 MiB rewritten in place 4x (no new blocks)"
head -c 268435456 /dev/zero > r.bin; sync
for i in 1 2 3 4; do t "rewrite-$i" "dd if=/dev/zero of=r.bin bs=1M count=256 conv=notrunc && sync"; st; done
echo "== idle 20 s, then again"; sleep 20
t "after-idle-seq" "head -c 268435456 /dev/zero > seq.bin && sync"; st
t "after-idle-small" "mkdir -p s9 && cd s9 && for i in \$(seq 100); do head -c 65536 /dev/zero > f\$i && sync; done"; st
cat /proc/pressure/io /proc/pressure/memory 2>/dev/null
