// Where DAX's time goes in a floo xlarge (8 vCPU / 16 GiB) sandbox outside its timed phases, and
// what the build costs on /tmp (the machine's disk) against /dev/shm (memory): the bench's script
// as is, kept, then its trailing `du -skx` and `rm -rf` timed apart.
import fs from 'fs';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const bench = fs.readFileSync('benchmarks/scripts/dax-benchmark.sh', 'utf8');
const mark = '__DAXPROBE__';
const setup = `cat > /tmp/dax.sh <<'${mark}'\n${bench}\n${mark}\n`;
const facts = `echo "FACT tmp=$(findmnt -no SOURCE,FSTYPE,OPTIONS -T /tmp | head -1) shm=$(findmnt -no SOURCE,FSTYPE,SIZE,OPTIONS -T /dev/shm | head -1) nproc=$(nproc) mem=$(free -m | awk '/Mem/{print $2"/"$7}')"`;
const one = (root: string) => `
now() { date +%s%N; }
ms() { echo $(( ($(now) - $1) / 1000000 )); }
s=$(now); BENCH_PROVIDER=floo BENCH_ROOT=${root} BENCH_KEEP_ROOT=true bash /tmp/dax.sh > /tmp/out.txt 2>&1; rc=$?; script=$(ms $s)
grep -E "^BENCH_(PHASE|DISK|ERROR)" /tmp/out.txt | tr '\\t' ' ' | tr '\\n' ';'; echo
files=$(find ${root} -xdev | wc -l)
s=$(now); du -skx ${root} >/dev/null; du1=$(ms $s)
s=$(now); rm -rf ${root}; rm1=$(ms $s)
echo "RUN root=${root} rc=$rc script_ms=$script files=$files du_ms=$du1 rm_ms=$rm1"
`;
// A fresh machine's first touch of its memory against its second: the host fills each 2 MiB
// as the guest first writes it, and a page the guest freed and takes again costs the host nothing.
const touch = `
now() { date +%s%N; }
for i in 1 2 3; do s=$(now); head -c 4G /dev/zero > /tmp/touch; t=$(( ($(now) - s) / 1000000 )); rm -f /tmp/touch; echo "TOUCH round=$i write4g_ms=$t"; done
`;
for (const n of [1, 2]) {
  const sb: any = await floo(opts).sandbox.create({ cpu: 8, memoryMiB: 16384, timeout: 900_000 });
  try {
    await sb.runCommand(setup + facts, { timeout: 60_000 }).then((r: any) => console.log(`#### machine ${n} ${sb.sandboxId}\n` + r.stdout + r.stderr));
    const order = n === 1 ? ['/tmp/dax-a', '/tmp/dax-b'] : ['touch', '/tmp/dax-c', '/tmp/dax-d'];
    for (const root of order) {
      const t = Date.now();
      const r = await sb.runCommand(root === 'touch' ? touch : one(root), { timeout: 600_000 });
      console.log(`==== ${root} client_ms=${Date.now() - t}\n${r.stdout}${r.stderr}`);
    }
  } finally { await sb.destroy().catch(() => {}); }
}
