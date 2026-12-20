// How long the runner's resolver takes for floo's API, one lookup after another and 20 at once,
// and whether a second lookup of the same name is any faster (a cache).
import { lookup } from 'node:dns/promises';
import { execSync } from 'node:child_process';
const name = 'api.getfloo.com';
const t = async (f: () => Promise<unknown>) => { const s = performance.now(); await f(); return Math.round(performance.now() - s); };
console.log('FACT', execSync('cat /etc/resolv.conf | grep -v "^#"; resolvectl status 2>/dev/null | head -12 || true').toString());
for (const opts of [{}, { all: true }, { family: 4 }, { family: 6 }] as any[]) {
  const seq = [];
  for (let i = 0; i < 5; i++) seq.push(await t(() => lookup(name, opts).catch(() => {})));
  const par = await t(() => Promise.all(Array.from({ length: 20 }, () => lookup(name, opts).catch(() => {}))));
  console.log('DNS', JSON.stringify(opts), 'sequential_ms', seq.join(','), 'twenty_at_once_ms', par);
}
