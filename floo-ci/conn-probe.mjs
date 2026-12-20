// Diagnostic, read only: what a burst of 100 calls at once costs the client before floo answers.
// Each round sends N GET /health at once to api.getfloo.com, three ways:
//   fetch  - Node's fetch, as floo-sandbox calls the API (one new connection per call in flight)
//   https  - node:https with a fresh socket per call, timed by phase: dns, tcp, tls, first byte
//   h2     - one HTTP/2 session, N streams on it (its own connect timed once)
// and prints p50/p95/max per way and phase. No auth, no writes.
import https from 'node:https';
import http2 from 'node:http2';
import { performance } from 'node:perf_hooks';

const HOST = process.env.PROBE_HOST || 'api.getfloo.com';
const PATH = process.env.PROBE_PATH || '/health';
const N = Number(process.env.PROBE_N || 100);
const ROUNDS = Number(process.env.PROBE_ROUNDS || 3);

const q = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN;
};
const line = (name, xs) =>
  console.log(`${name.padEnd(22)} n=${xs.length} p50=${q(xs, 0.5).toFixed(0)} p95=${q(xs, 0.95).toFixed(0)} max=${Math.max(...xs).toFixed(0)} min=${Math.min(...xs).toFixed(0)}`);

async function viaFetch() {
  const t0 = performance.now();
  const done = await Promise.all(Array.from({ length: N }, async () => {
    const start = performance.now();
    const r = await fetch(`https://${HOST}${PATH}`);
    await r.arrayBuffer();
    return { total: performance.now() - start, status: r.status, end: performance.now() - t0 };
  }));
  line('fetch total', done.map((d) => d.total));
  line('fetch end after start', done.map((d) => d.end));
  return done;
}

function viaHttps() {
  const agent = new https.Agent({ keepAlive: false, maxSockets: Infinity });
  const t0 = performance.now();
  return Promise.all(Array.from({ length: N }, () => new Promise((resolve) => {
    const start = performance.now();
    const t = {};
    const req = https.get({ host: HOST, path: PATH, agent }, (res) => {
      t.firstByte = performance.now();
      res.resume();
      res.on('end', () => resolve({ ...t, start, end: performance.now(), status: res.statusCode, t0 }));
    });
    req.on('socket', (s) => {
      s.on('lookup', () => { t.lookup = performance.now(); });
      s.on('connect', () => { t.connect = performance.now(); });
      s.on('secureConnect', () => { t.tls = performance.now(); });
    });
    req.on('error', (e) => resolve({ error: String(e), start, end: performance.now() }));
  }))).then((done) => {
    const ok = done.filter((d) => !d.error);
    line('https dns', ok.map((d) => d.lookup - d.start));
    line('https tcp', ok.map((d) => d.connect - d.lookup));
    line('https tls', ok.map((d) => d.tls - d.connect));
    line('https first byte', ok.map((d) => d.firstByte - d.tls));
    line('https total', ok.map((d) => d.end - d.start));
    line('https end after start', ok.map((d) => d.end - t0));
    if (ok.length < done.length) console.log(`https errors: ${done.length - ok.length}`, done.find((d) => d.error)?.error);
    return done;
  });
}

async function viaH2() {
  const t0 = performance.now();
  const session = http2.connect(`https://${HOST}`);
  await new Promise((resolve, reject) => { session.once('connect', resolve); session.once('error', reject); });
  const connected = performance.now() - t0;
  const done = await Promise.all(Array.from({ length: N }, () => new Promise((resolve) => {
    const start = performance.now();
    const s = session.request({ ':path': PATH });
    let status = 0;
    s.on('response', (h) => { status = h[':status']; });
    s.resume();
    s.on('end', () => resolve({ total: performance.now() - start, end: performance.now() - t0, status }));
    s.on('error', (e) => resolve({ error: String(e), total: performance.now() - start, end: performance.now() - t0 }));
  })));
  session.close();
  console.log(`h2 session connect      ${connected.toFixed(0)} ms (once)`);
  line('h2 stream total', done.map((d) => d.total));
  line('h2 end after start', done.map((d) => d.end));
  return done;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
console.log(`conn-probe ${HOST}${PATH} N=${N} rounds=${ROUNDS} node ${process.version}`);
for (let round = 1; round <= ROUNDS; round++) {
  for (const [name, way] of [['fetch', viaFetch], ['https', viaHttps], ['h2', viaH2]]) {
    console.log(`--- round ${round} ${name}`);
    const done = await way();
    const statuses = {};
    for (const d of done) statuses[d.status ?? 'error'] = (statuses[d.status ?? 'error'] ?? 0) + 1;
    console.log('statuses', JSON.stringify(statuses));
    await sleep(5000);
  }
}
