// Preload (node --import): profiles this process's CPU and GC, and prints the functions that
// took the most time when it exits, as "[cpu-probe] ..." lines. It changes no behaviour.
import inspector from 'node:inspector';
import { PerformanceObserver } from 'node:perf_hooks';
const say = (line) => process.stderr.write(`[cpu-probe] pid=${process.pid} ${line}\n`);
const session = new inspector.Session();
session.connect();
session.post('Profiler.enable');
session.post('Profiler.setSamplingInterval', { interval: 500 });
session.post('Profiler.start');
const gc = { count: 0, ms: 0, max: 0, kinds: {} };
new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    gc.count++; gc.ms += e.duration; gc.max = Math.max(gc.max, e.duration);
    const k = e.detail?.kind ?? e.kind; gc.kinds[k] = (gc.kinds[k] ?? 0) + e.duration;
  }
}).observe({ entryTypes: ['gc'] });
process.on('exit', () => {
  session.post('Profiler.stop', (err, { profile } = {}) => {
    if (err || !profile) return say(`no profile: ${err}`);
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const self = new Map();
    const dt = profile.timeDeltas;
    profile.samples.forEach((id, i) => {
      const n = byId.get(id); const f = n.callFrame;
      const key = `${f.functionName || '(anon)'} ${f.url.split('/').slice(-2).join('/')}:${f.lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0) / 1000);
    });
    const total = [...self.values()].reduce((a, b) => a + b, 0);
    say(`total sampled ms=${total.toFixed(0)} gc count=${gc.count} ms=${gc.ms.toFixed(0)} max=${gc.max.toFixed(0)} kinds=${JSON.stringify(Object.fromEntries(Object.entries(gc.kinds).map(([k, v]) => [k, Math.round(v)])))}`);
    for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 40)) say(`self ms=${v.toFixed(0)} ${k}`);
  });
});
