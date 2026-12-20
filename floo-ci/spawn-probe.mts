// What starting a small process costs in a floo sandbox, against the runner this runs on: the
// cost rootfs's small-files step and fs-io's many short commands pay each time.
import { execSync } from 'node:child_process';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const script = `
now() { date +%s%N; }
per() { echo $(( ($(now) - $1) / $2 / 1000 )); }
echo "FACT kernel=$(uname -r) cpus=$(nproc) thp=$(cat /sys/kernel/mm/transparent_hugepage/enabled 2>/dev/null) cmdline=$(cat /proc/cmdline | cut -c1-200)"
for r in 1 2 3; do
  s=$(now); for i in $(seq 1 500); do /bin/true; done; t=$(per $s 500)
  s=$(now); for i in $(seq 1 500); do head -c 65536 /dev/zero > /tmp/f; done; h=$(per $s 500)
  s=$(now); for i in $(seq 1 200); do sync; done; y=$(per $s 200)
  s=$(now); for i in $(seq 1 200); do python3 -c pass 2>/dev/null || true; done; p=$(per $s 200)
  s=$(now); i=0; while [ $i -lt 200000 ]; do i=$((i+1)); done; b=$(per $s 200)
  echo "SPAWN r=$r true_us=$t head64k_us=$h sync_us=$y python_us=$p bashloop1000_us=$b minflt_true=$(/usr/bin/time -f %R /bin/true 2>&1 || echo na)"
done
`;
console.log('==== runner\n' + execSync(script, { shell: '/bin/bash' }).toString());
for (const n of [1, 2]) {
  const sb: any = await floo(opts).sandbox.create({ timeout: 300_000 });
  try {
    const r = await sb.runCommand(script, { timeout: 240_000 });
    console.log(`==== floo default ${n} ${sb.sandboxId}\n${r.stdout}${r.stderr}`);
  } finally { await sb.destroy().catch(() => {}); }
}
