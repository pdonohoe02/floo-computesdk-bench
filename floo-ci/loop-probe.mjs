// Diagnostic preload (NODE_OPTIONS="--import .../loop-probe.mjs"), read only: what holds a burst's
// client between its calls and floo receiving them. It logs
//   - each stall of the event loop of 50 ms or more (a 10 ms timer that fired late), with when;
//   - for every TLS socket to a floo host: dns, tcp and tls times and when it began.
// A uniform delay in every create with short server times is either a stall here or the network.
import tls from 'node:tls';
import { performance } from 'node:perf_hooks';

const at = () => new Date().toISOString();
const TICK = 10;
let last = performance.now();
setInterval(() => {
  const now = performance.now();
  const late = now - last - TICK;
  if (late >= 50) console.log(`[loop-probe] ${at()} stall ms=${late.toFixed(0)}`);
  last = now;
}, TICK).unref();

const connect = tls.connect;
tls.connect = function (...args) {
  const socket = connect.apply(this, args);
  const opts = typeof args[0] === 'object' ? args[0] : args[1] ?? {};
  const host = opts.servername || opts.host || '';
  if (!/getfloo\.com$/.test(host)) return socket;
  const start = performance.now();
  const began = at();
  const t = {};
  socket.once('lookup', () => { t.dns = performance.now() - start; });
  socket.once('connect', () => { t.tcp = performance.now() - start; });
  socket.once('secureConnect', () => {
    const tlsMs = performance.now() - start;
    console.log(`[loop-probe] ${at()} socket ${host} began=${began} dns=${t.dns?.toFixed(0)} tcp=${t.tcp?.toFixed(0)} tls=${tlsMs.toFixed(0)}`);
  });
  return socket;
};
console.log(`[loop-probe] ${at()} loaded in pid ${process.pid}`);
