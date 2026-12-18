// Probe: where a fresh sandbox's first `node -v` spends its time, seen from inside the guest.
// Creates sandboxes the way the bench does (node:22, default size, persistent), then:
//   1. the first command (what Burst TTI times), wrapped to time `node -v` in the guest with
//      major-fault / pgpgin counts and the guest's memory and page-cache state;
//   2. the same again (warm);
//   3. after dropping the page cache (is the cold cost disk reads, or memory first-touch?);
//   4. one-off facts: mounts, block devices' read-ahead, node's size, kernel cmdline.
// Usage: node floo-ci/guest-probe.mjs [sequential=6] [parallel=10]
import { FlooClient } from 'floo-sandbox';

const [seq = 6, par = 10, onlyCold = 0, raKb = 0] = process.argv.slice(2).map(Number);
// With raKb, every other parallel sandbox first sets the image disk's read-ahead to raKb KiB.
const ra = (tag) => raKb && /^p\d*[13579]$/.test(tag) ? `echo ${raKb} > /sys/block/vdb/queue/read_ahead_kb; echo "${tag} ra=${raKb}"; ` : '';
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName(process.env.FLOO_APP_NAME ?? 'computesdk-bench', { createIfMissing: true });
const image = await client.images.fromRegistry('node:22');

const VM = `grep -E '^(pgmajfault|pgfault|pgpgin|pgscan_direct|pgsteal_direct|workingset_refault_file) ' /proc/vmstat | tr '\\n' ' '`;
const MEM = `grep -E '^(MemTotal|MemFree|MemAvailable|Cached|Buffers):' /proc/meminfo | tr -s ' ' | tr '\\n' ' '`;
// Shell builtins and /proc reads only around node, so nothing but node itself faults in between.
const timed = (label) => `read up _ < /proc/uptime; echo "${label} uptime=$up"; echo "${label} mem0 $(${MEM})"; echo "${label} vm0 $(${VM})"; ` +
  `read a _ < /proc/uptime; node -v; read b _ < /proc/uptime; ` +
  `echo "${label} vm1 $(${VM})"; echo "${label} mem1 $(${MEM})"; echo "${label} node_s $a $b"`;
const FACTS = `echo facts; nproc; cat /proc/cmdline; mount | grep -vE 'cgroup|proc|sys|devpts|mqueue' ; ` +
  `for d in /sys/block/*; do echo "$d ra=$(cat $d/queue/read_ahead_kb) rot=$(cat $d/queue/rotational) sched=$(cat $d/queue/scheduler 2>/dev/null)"; done; ` +
  `ls -laL $(command -v node) /lib/x86_64-linux-gnu/libc.so.6 2>&1; cat /proc/pressure/memory /proc/pressure/io 2>/dev/null; ` +
  `cat /proc/sys/vm/swappiness /proc/sys/vm/min_free_kbytes; uname -r`;

async function run(sb, cmd) {
  const t0 = performance.now();
  const proc = await sb.exec(['sh', '-c', cmd]);
  const [out, err, code] = await Promise.all([proc.stdout.readText(), proc.stderr.readText(), proc.wait()]);
  return { ms: performance.now() - t0, out: out.trim(), err: err.trim(), code };
}

async function one(tag, facts) {
  const t0 = performance.now();
  const sb = await client.sandboxes.create(app, image, { experimentalPersistent: true, timeoutMs: 10 * 60_000 });
  const created = performance.now() - t0;
  const lines = [`${tag} sandbox=${sb.sandboxId} create_ms=${created.toFixed(0)}`];
  try {
    const steps = [['cold', ra(tag) + timed('cold')], ['warm', timed('warm')], ['dropped', `sync; echo 3 > /proc/sys/vm/drop_caches; ${timed('dropped')}`]];
    for (const [label, cmd] of onlyCold ? steps.slice(0, 2) : steps) {
      const r = await run(sb, cmd);
      lines.push(`${tag} ${label} client_ms=${r.ms.toFixed(0)} code=${r.code}${r.err ? ` err=${JSON.stringify(r.err.slice(0, 300))}` : ''}`);
      for (const l of r.out.split('\n')) lines.push(`${tag}   ${l}`);
    }
    if (facts) { const r = await run(sb, FACTS); for (const l of r.out.split('\n')) lines.push(`${tag}   ${l}`); }
  } finally {
    await sb.terminate().catch((e) => lines.push(`${tag} terminate failed ${e}`));
  }
  console.log(lines.join('\n'));
}

console.log(`# sequential x${seq}`);
for (let i = 0; i < seq; i++) await one(`s${i}`, i === 0);
console.log(`# parallel x${par}`);
await Promise.all(Array.from({ length: par }, (_, i) => one(`p${i}`, false).catch((e) => console.log(`p${i} failed ${e}`))));
