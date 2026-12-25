// Small synced files in one sandbox: as it is, and with its work kept to one CPU in several ways. Prints numbers only.
import { FlooClient } from 'floo-sandbox';

const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('idle-cpu-check', { createIfMissing: true });
const image = client.images.fromRegistry('node:22');

async function ran(sb, cmd) {
  const p = await sb.exec(['sh', '-c', cmd]);
  const [out, code] = await Promise.all([p.stdout.readText(), p.wait()]);
  if (code !== 0) throw new Error(`exit ${code}: ${(await p.stderr.readText()).slice(-200)}`);
  return out.trim();
}
const LOOP = 'mkdir -p /root/s && cd /root/s && for i in $(seq 1 100); do f=f$i && head -c 65536 /dev/zero > "$f" && ((command -v fsync >/dev/null 2>&1 && fsync "$f") || sync) || exit 1; done';
const TRUE = 'i=0; while [ $i -lt 200 ]; do /bin/true; i=$((i+1)); done';
const CORE = 'head -c 512M /dev/zero | openssl dgst -sha256 >/dev/null';
const POLL = '/sys/module/haltpoll/parameters/guest_halt_poll_ns';
const all = (n) => ((1 << n) - 1).toString(16);
const online = (n, v) => `for c in $(seq 1 ${n - 1}); do echo ${v} > /sys/devices/system/cpu/cpu$c/online; done;`;
const irqs = (m) => `echo ${m} > /sys/devices/virtual/workqueue/cpumask; for p in /proc/irq/[0-9]*/smp_affinity; do echo ${m} > $p; done 2>/dev/null; true;`;
const workers = (m) => `echo ${m} > /sys/devices/virtual/workqueue/cpumask;`;
const journal = (l) => `for c in /proc/[0-9]*/comm; do read -r x < $c && case $x in jbd2*) p=\${c#/proc/}; taskset -pc ${l} \${p%/comm} >/dev/null;; esac; done 2>/dev/null; true;`;
const ways = (n) => ({
  'as it is': ['', '', ''],
  'loop on one': ['', 'taskset -c 0 ', ''],
  'loop, journal on one': [journal(0), 'taskset -c 0 ', journal(`0-${n - 1}`)],
  'loop, journal, workers on one': [`${journal(0)} ${workers(1)}`, 'taskset -c 0 ', `${journal(`0-${n - 1}`)} ${workers(all(n))}`],
  'loop, journal, workers, irqs on one': [`${journal(0)} ${irqs(1)}`, 'taskset -c 0 ', `${journal(`0-${n - 1}`)} ${irqs(all(n))}`],
  'one CPU online': [online(n, 0), '', online(n, 1)],
});
const mid = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

for (const [cpu, memoryMiB] of [[undefined, undefined], [4, 8192]]) {
  const sb = await client.sandboxes.create(app, image, { timeoutMs: 600_000, ...(cpu ? { cpu, memoryMiB } : {}) });
  try {
    const n = Number(await ran(sb, 'nproc'));
    console.log(cpu ?? 'default', memoryMiB ?? '', 'cpus', n, await ran(sb, `cat ${POLL}; uname -v`));
    if (n === 1) continue;
    const seen = {};
    for (let round = 0; round < 7; round++) {
      for (const [way, [before, pre, after]] of Object.entries(ways(n))) {
        const t = (c) => `s=$(date +%s%N); ${pre}sh -c '${c}'; e=$(date +%s%N); echo $(( (e-s)/1000 ));`;
        const out = await ran(sb, `${before} sleep 0.05; awk '/^cpu /{print $9}' /proc/stat; ${t(LOOP)} awk '/^cpu /{print $9}' /proc/stat; ${t(TRUE)} ${t(CORE)} ${after} rm -rf /root/s; sync`);
        const [st0, file, st1, tru, core] = out.split('\n').map(Number);
        const o = (seen[way] ??= { file: [], tru: [], core: [], stolen: [] });
        o.file.push(Math.round(file / 100)); o.tru.push(Math.round(tru / 200)); o.core.push(Math.round(512e6 / core)); o.stolen.push(st1 - st0);
      }
    }
    for (const [way, o] of Object.entries(seen)) console.log(way.padEnd(34), 'file us', mid(o.file), 'best', Math.min(...o.file), '| true us', mid(o.tru), '| core MiB/s', mid(o.core), '| ticks stolen', JSON.stringify(o.stolen));
  } finally {
    await sb.terminate();
  }
}
