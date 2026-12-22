// Preload (node --import) for the bench runner: logs whether floo-sandbox's file and exec calls went
// direct to the host or through the API. It changes no behaviour; it only counts and prints.
//   - every TLS connect (the carrier's public door to a host) with its UTC time;
//   - every carrier warning (a refused token or no direct path), with its UTC time and exact text;
//   - API calls by name (fetch to <api>/v1/...), and a tally at exit.
import { createRequire, syncBuiltinESMExports } from 'node:module';
const require = createRequire(import.meta.url);
const tls = require('node:tls');
const now = () => new Date().toISOString();
const say = (line) => process.stderr.write(`[direct-probe] ${now()} ${line}\n`);
const tally = { tls: {}, api: {}, warnings: 0 };

const connect = tls.connect;
tls.connect = function (...args) {
  const o = typeof args[0] === 'object' ? args[0] : {};
  const where = o.servername ?? o.host ?? (o.socket ? 'tunnel' : '?');
  const key = `${where}:${o.port ?? '?'}`;
  tally.tls[key] = (tally.tls[key] ?? 0) + 1;
  if (tally.tls[key] <= 3) say(`tls connect ${key}`);
  const t0 = performance.now(), start = now();
  const socket = connect.apply(this, args);
  // Handshake time per connection: "[direct-probe] <iso> handshake <host:port> ms=<ms> start=<iso>".
  socket.once('secureConnect', () => say(`handshake ${key} ms=${(performance.now() - t0).toFixed(1)} start=${start}`));
  return socket;
};
syncBuiltinESMExports();

const api = process.env.FLOO_API_URL ?? 'https://api.getfloo.com';
const fetch0 = globalThis.fetch;
globalThis.fetch = function (input, init) {
  const url = typeof input === 'string' ? input : input?.url ?? String(input);
  if (url.startsWith(api)) {
    const call = url.slice(api.length).replace(/\?.*$/, '');
    tally.api[call] = (tally.api[call] ?? 0) + 1;
    // Each API call's time to its answer: "[direct-probe] <iso> api <call> status=<n> ms=<ms> start=<iso>".
    const t0 = performance.now(), start = now();
    return fetch0.call(this, input, init).then((response) => {
      say(`api ${call} status=${response.status} ms=${(performance.now() - t0).toFixed(1)} start=${start}`);
      return response;
    });
  }
  return fetch0.call(this, input, init);
};

process.on('warning', (w) => {
  if (/direct path|took no connection|token/i.test(w.message)) { tally.warnings++; say(`WARNING ${w.message}`); }
});
process.on('exit', () => say(`tally ${JSON.stringify(tally)}`));
say(`loaded in pid ${process.pid}`);

// Each call the carrier sends straight to a host: its name, bytes sent, bytes back, start and time taken.
// Lines: "[direct-probe] <iso> part <call> sent=<bytes> back=<bytes> ms=<ms> start=<iso>".
try {
  const { realpathSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const dir = realpathSync(join(process.cwd(), 'node_modules', 'floo-sandbox'));
  const { Host } = await import(pathToFileURL(join(dir, 'dist', 'carrier.js')).href);
  const call0 = Host.prototype.call;
  const head = (m) => { if (Array.isArray(m)) { try { return [JSON.parse(Buffer.from(m[0]).toString()), m[1].length]; } catch { return [{}, 0]; } } const end = m.indexOf(0x0a); try { return [JSON.parse(Buffer.from(m.subarray(0, end < 0 ? m.length : end)).toString()), end < 0 ? 0 : m.length - end - 1]; } catch { return [{}, 0]; } };
  Host.prototype.call = async function (link, message) {
    const [h, sent] = head(message);
    const t0 = performance.now(), start = now();
    let back = 0;
    try { const a = await call0.call(this, link, message); back = a?.[1]?.length ?? 0; return a; }
    finally { say(`part ${h.call ?? '?'} sent=${sent} back=${back} ms=${(performance.now() - t0).toFixed(1)} start=${start}`); }
  };
  say(`parts: timing Host.call from ${dir}`);
} catch (error) { say(`parts: not timed: ${error.message}`); }

// Event-loop lag: once a second while it is over 20 ms, "[direct-probe] <iso> lag max=<ms>".
{
  let last = performance.now(), worst = 0, since = last;
  const tick = setInterval(() => {
    const t = performance.now();
    worst = Math.max(worst, t - last - 10);
    last = t;
    if (t - since >= 250) { if (worst > 20) say(`lag max=${worst.toFixed(0)}`); worst = 0; since = t; }
  }, 10);
  tick.unref();
}
