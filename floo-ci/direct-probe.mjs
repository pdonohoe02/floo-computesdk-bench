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
  return connect.apply(this, args);
};
syncBuiltinESMExports();

const api = process.env.FLOO_API_URL ?? 'https://api.getfloo.com';
const fetch0 = globalThis.fetch;
globalThis.fetch = function (input, init) {
  const url = typeof input === 'string' ? input : input?.url ?? String(input);
  if (url.startsWith(api)) {
    const call = url.slice(api.length).replace(/\?.*$/, '');
    tally.api[call] = (tally.api[call] ?? 0) + 1;
  }
  return fetch0.call(this, input, init);
};

process.on('warning', (w) => {
  if (/direct path|took no connection|token/i.test(w.message)) { tally.warnings++; say(`WARNING ${w.message}`); }
});
process.on('exit', () => say(`tally ${JSON.stringify(tally)}`));
say(`loaded in pid ${process.pid}`);
