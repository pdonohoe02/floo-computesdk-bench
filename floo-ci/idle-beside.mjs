// What a default sandbox keeps, second by second, beside four busy ones, by the kind of its work. Prints numbers only.
import { FlooClient } from 'floo-sandbox';

const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('idle-cpu-check', { createIfMissing: true });
const image = client.images.fromRegistry('node:22');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const live = new Set();

async function ran(sb, cmd) {
  const p = await sb.exec(['sh', '-c', cmd]);
  const [out, code] = await Promise.all([p.stdout.readText(), p.wait()]);
  if (code !== 0) throw new Error(`exit ${code}: ${(await p.stderr.readText()).slice(-200)}`);
  return out.trim();
}
async function made() {
  const t = performance.now();
  const sb = await client.sandboxes.create(app, image, { timeoutMs: 600_000 });
  live.add(sb);
  const up = performance.now();
  const cores = await ran(sb, 'nproc');
  return { sb, create: Math.round(up - t), first: Math.round(performance.now() - up), cores };
}
// `n` workers each hash `mib` MiB, timed inside the sandbox: MiB/s of all.
async function rate(sb, n, mib = 512) {
  const ms = await ran(sb, `s=$(date +%s%N); for i in $(seq ${n}); do (head -c ${mib}M /dev/zero | openssl dgst -sha256 >/dev/null) & done; wait; e=$(date +%s%N); echo $(( (e-s)/1000000 ))`);
  return Math.round((n * mib * 1000) / Number(ms));
}
async function end(sb) { live.delete(sb); await sb.terminate(); }


// MiB/s of each of `n` runs in a row of one kind of work, each about half a second.
const kinds = {
  pipe: 'head -c 768M /dev/zero | openssl dgst -sha256 >/dev/null',
  pinned: 'taskset -c 0 sh -c "head -c 768M /dev/zero | openssl dgst -sha256 >/dev/null"',
  file: 'openssl dgst -sha256 /dev/shm/f >/dev/null',
};
async function series(sb, kind, n) {
  const out = await ran(sb, `for i in $(seq ${n}); do s=$(date +%s%N); ${kinds[kind]}; e=$(date +%s%N); echo $(( (e-s)/1000000 )); done`);
  return out.split('\n').map((ms) => Math.round(768000 / Number(ms)));
}
// The same work beside four busy sandboxes, as the machine is and with its idle CPUs set to halt at once.
const POLL = '/sys/module/haltpoll/parameters/guest_halt_poll_ns';
try {
  const [a, ...others] = await Promise.all([1, 2, 3, 4, 5].map(made));
  console.log('poll', await ran(a.sb, `cat ${POLL} /sys/devices/system/cpu/cpuidle/current_* 2>&1 | tr "\\n" " "`));
  await sleep(3000);
  const use = `awk '/^cpu /{print $2+$3+$4+$7+$8, $9}' /proc/stat | tr "\\n" " "`;
  for (const how of ['as it is', 'halts at once', 'as it is']) {
    const set = await ran(a.sb, `echo ${how === 'as it is' ? 200000 : 0} > ${POLL} && cat ${POLL}`).catch((e) => String(e).slice(0, 120));
    const alone = await series(a.sb, 'pipe', 6);
    await sleep(4000);
    const busy = Promise.all(others.map((o) => rate(o.sb, 4, 3072)));
    await sleep(500);
    const before = await ran(a.sb, use);
    const beside = await series(a.sb, 'pipe', 9);
    console.log(how, set, 'alone', JSON.stringify(alone), 'beside', JSON.stringify(beside), 'ticks used, stolen', before, await ran(a.sb, use));
    await busy;
    await sleep(4000);
  }
} finally {
  await Promise.allSettled([...live].map(end));
}
