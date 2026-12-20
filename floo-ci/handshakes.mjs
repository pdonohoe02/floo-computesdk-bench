// Times n TLS handshakes at once to a host (no request), to tell a slow door from a busy client.
import tls from 'node:tls';
const host = process.argv[2], n = +process.argv[3];
const t = [];
await Promise.all(Array.from({length:n}, () => new Promise((res) => {
  const t0 = performance.now();
  const s = tls.connect({host, port:443, servername:host}, () => { t.push(performance.now()-t0); s.destroy(); res(); });
  s.on('error', (e) => { t.push(-1); console.log(e.message); res(); });
})));
t.sort((a,b)=>a-b); console.log(host, n, 'p0', t[0]|0, 'p50', t[n>>1]|0, 'max', t[n-1]|0);
