// A new sandbox's first long write, at once and after a rest, and the one after it: where its time goes. Prints numbers only.
import { FlooClient } from 'floo-sandbox';

const PY = `
import json, os, sys, time
def stat(): return [int(x) for x in open("/proc/stat").readline().split()[1:9]]
time.sleep(float(sys.argv[1])); b = bytes(1 << 17); R = []
for name in ("/root/f", "/root/g"):
    s0 = stat(); a = time.perf_counter(); fd = os.open(name, os.O_CREAT | os.O_WRONLY); at = []
    for i in range(2048):
        os.write(fd, b)
        if i % 512 == 511: at.append(round((time.perf_counter() - a) * 1e3))
    c = time.perf_counter(); os.sync(); e = time.perf_counter(); s1 = stat(); os.close(fd)
    R.append([round((c - a) * 1e3), round((e - c) * 1e3), *at, *[(y - x) * 10 for x, y in zip(s0, s1)]])
    os.unlink(name); os.sync(); time.sleep(1.5)
print(json.dumps(R))
`;
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('idle-cpu-check', { createIfMissing: true });
const image = client.images.fromRegistry('node:22');
const mid = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const rows = {};
for (let round = 0; round < 9; round++) {
  for (const rest of ['0', '0.15', '0.5', '2']) {
    const sb = await client.sandboxes.create(app, image, { timeoutMs: 120_000 });
    try {
      const p = await sb.exec(['python3', '-c', PY, rest]);
      const [out] = await Promise.all([p.stdout.readText(), p.wait()]);
      const [first, second] = JSON.parse(out);
      (rows[`after ${rest} s`] ??= []).push(first);
      (rows[`second, ${rest}`] ??= []).push(second);
    } finally {
      await sb.terminate();
    }
  }
}
console.log('ms, median: write, sync | at 64, 128, 192, 256 MB | user nice sys idle iowait irq softirq steal');
for (const [k, v] of Object.entries(rows)) {
  const m = v[0].map((_, i) => mid(v.map((r) => r[i])));
  console.log(k.padEnd(14), m.slice(0, 2).join(' '), '|', m.slice(2, 6).join(' '), '|', m.slice(6).join(' '), '| all', v.map((r) => r[0] + r[1]).sort((a, b) => a - b).join(' '));
}
