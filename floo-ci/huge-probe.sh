#!/bin/bash
# Compare kernel memory settings on this machine alone, for floo-ci/huge-probe.c. Run as root.
set -eu
cd "$(dirname "$0")"
gcc -O2 -pthread -o /tmp/huge-probe huge-probe.c
uname -r; free -m; nproc
cat /sys/kernel/mm/transparent_hugepage/{enabled,defrag}
sysctl vm.min_free_kbytes vm.watermark_scale_factor vm.compaction_proactiveness vm.defrag_mode vm.watermark_boost_factor || true
total=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
scale=$(sysctl -n vm.watermark_scale_factor); pro=$(sysctl -n vm.compaction_proactiveness)
truncate -s "${total}M" /tmp/sparse
stat() { awk -v k="$1" '$1==k{print $2}' /proc/vmstat; }
round() {  # name, watermark_scale_factor, compaction_proactiveness, defrag_mode
  sysctl -q vm.watermark_scale_factor="$2" vm.compaction_proactiveness="$3"
  sysctl -q vm.defrag_mode="$4" 2>/dev/null || [ "$4" = 0 ] || { echo "$1: no vm.defrag_mode"; return; }
  /tmp/huge-probe fill /tmp/sparse "$total"
  sleep 5  # what the kernel does ahead, it does here
  free=$(awk '/MemFree/{print int($2/1024)}' /proc/meminfo)
  a=$(stat thp_fault_fallback) b=$(stat compact_stall) c=$(stat thp_fault_alloc) d=$(stat allocstall_movable)
  out=$(/tmp/huge-probe touch $((total / 2)) "$PACE")
  echo "HUGE pace=$PACE $1 free_mib=$free $out alloc=$(($(stat thp_fault_alloc) - c)) fallback=$(($(stat thp_fault_fallback) - a)) stall=$(($(stat compact_stall) - b)) reclaim_stall=$(($(stat allocstall_movable) - d))"
}
for PACE in 400 4000; do
  for turn in 1 2; do
    round default "$scale" "$pro" 0
    round scale100 100 "$pro" 0
    round scale300 300 "$pro" 0
    round proactive80 "$scale" 80 0
    round defrag "$scale" "$pro" 1
    round defrag+scale100 100 "$pro" 1
    round defrag+scale100+proactive80 100 80 1
  done
done
