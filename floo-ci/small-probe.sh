#!/bin/bash
# Where a small-file op's ~2 ms goes in a floo sandbox (volumes and rootfs "small files": 64 KiB + sync, x100).
set -u
t() { local s e; s=$(date +%s%N); eval "$2" >/dev/null 2>&1; e=$(date +%s%N); printf '%-34s %8.3f ms/op\n' "$1" "$(awk -v d=$((e-s)) -v n=$N 'BEGIN{print d/1e6/n}')"; }
N=200
uname -a; nproc; grep -c . /proc/mounts; awk '{print $3}' /proc/mounts | sort | uniq -c | tr '\n' ' '; echo
cat /proc/cmdline; echo
command -v fsync || echo "no fsync"; command -v python3 || echo "no python3"; command -v strace || echo "no strace"
for D in /root/sp /tmp/sp; do
  mkdir -p $D && cd $D || continue
  echo "== $D ($(stat -f -c %T .))"
  t "true (builtin)"              'for i in $(seq $N); do true; done'
  t "/bin/true (fork+exec)"       'for i in $(seq $N); do /bin/true; done'
  t "( true ) subshell"           'for i in $(seq $N); do ( true ); done'
  t "head 64k > f"                'for i in $(seq $N); do head -c 65536 /dev/zero > f$i; done'
  t "sync (nothing dirty)"        'for i in $(seq $N); do sync; done'
  t "sync -f . (syncfs)"          'for i in $(seq $N); do sync -f .; done'
  t "sync -d f1 (fdatasync)"      'for i in $(seq $N); do sync -d f1; done'
  t "bench op (head + (sync))"    'for i in $(seq $N); do head -c 65536 /dev/zero > g$i && (command -v fsync >/dev/null 2>&1 && fsync g$i || sync) || exit 1; done'
  t "head + sync, no subshell"    'for i in $(seq $N); do head -c 65536 /dev/zero > h$i && sync; done'
  t "head + sync -f ."            'for i in $(seq $N); do head -c 65536 /dev/zero > k$i && sync -f .; done'
  t "head + sync -d file"         'for i in $(seq $N); do head -c 65536 /dev/zero > m$i && sync -d m$i; done'
  rm -f f* g* h* k* m*
  s=$(date +%s%N); head -c 268435456 /dev/zero > seq.bin && sync; e=$(date +%s%N); echo "seq 256 MiB + sync: $(( (e-s)/1000000 )) ms"
  s=$(date +%s%N); head -c 268435456 /dev/zero > seq.bin && sync; e=$(date +%s%N); echo "seq 256 MiB again (overwrite) + sync: $(( (e-s)/1000000 )) ms"
  rm -f seq.bin; sync
done
grep -E "^(nr_dirty|nr_writeback) " /proc/vmstat
