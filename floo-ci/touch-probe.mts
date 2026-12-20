// First touch vs second touch in a fresh floo sandbox: small files (rootfs's loop of `head`), 100 bare
// forks, and a 256 MiB write, each three times. If the first is much slower, the cost is in pages the
// machine touches for the first time since its restore, not in its disk.
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const script = `
now() { date +%s%N; }
ms() { echo $(( ($(now) - $1) / 1000000 )); }
for r in 1 2 3; do
  d=/root/t$r; mkdir -p $d/small; s=$(now)
  ( cd $d/small && for i in $(seq 1 100); do head -c 65536 /dev/zero > f$i || exit 1; done ); small=$(ms $s)
  s=$(now); for i in $(seq 1 100); do /bin/true; done; forks=$(ms $s)
  s=$(now); head -c 268435456 /dev/zero > $d/big && sync $d/big; write=$(ms $s)
  echo "TOUCH r=$r small100_ms=$small forks100_ms=$forks write256_ms=$write"
  rm -rf $d
done
grep -E 'MemFree|^Cached' /proc/meminfo | tr -s ' ' | tr '\\n' ' '; echo
`;
for (const [name, size] of [['default', {}], ['default', {}], ['2x2048', { cpu: 2, memoryMiB: 2048 }]] as [string, any][]) {
  const sb: any = await floo(opts).sandbox.create({ ...size, timeout: 300_000 });
  try {
    const r = await sb.runCommand(script, { timeout: 240_000 });
    console.log(`==== ${name} ${sb.sandboxId}\n${r.stdout}${r.stderr}`);
  } finally { await sb.destroy().catch(() => {}); }
}
