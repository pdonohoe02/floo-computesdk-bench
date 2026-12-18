// FS API: is the guest the bottleneck? Guest CPU and network offloads while the host reads/writes a big file.
import { randomBytes } from 'node:crypto';
import { floo } from '../benchmarks/src/floo.ts';

const opts = { apiKey: process.env.FLOO_API_KEY!, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID };
const content = randomBytes(128 << 20).toString('base64');
const ms = async (f: () => Promise<any>) => { const t = performance.now(); await f(); return Math.round(performance.now() - t); };
const sampler = `nohup sh -c 'while :; do echo "$(date +%s%N) $(head -1 /proc/stat) $(grep eth0 /proc/net/dev)"; sleep 0.1; done' > /tmp/samp.log 2>&1 &`;
for (const size of ['default', 'medium']) {
  const sb: any = await floo(opts).sandbox.create(size === 'medium' ? { cpu: 2, memoryMiB: 2048 } : {});
  try {
    const fs = sb.filesystem;
    const info = await sb.runCommand(`ip -o link show eth0; (ethtool -k eth0 2>/dev/null || echo no-ethtool) | grep -E 'segmentation|checksum|scatter' ; cat /sys/class/net/eth0/mtu; ls /sys/class/net/eth0/queues`);
    console.log(`INFO ${size}`, info.stdout.replace(/\n/g, ' | '));
    await fs.writeFile('/root/w.b64', 'x'); // warm the connection
    await sb.runCommand(sampler);
    const w = await ms(() => fs.writeFile('/root/a.b64', content));
    const r = await ms(() => fs.readFile('/root/a.b64'));
    await sb.runCommand(`pkill -f samp.log; pkill -f 'sleep 0.1'; true`);
    const samp = (await sb.runCommand(`cat /tmp/samp.log`)).stdout;
    const lines = samp.trim().split('\n').map((l: string) => l.trim().split(/\s+/));
    // cols: ts cpu user nice system idle iowait irq softirq steal ... eth0: rxbytes ...
    let busy: string[] = [];
    for (let i = 1; i < lines.length; i++) {
      const a = lines[i - 1], b = lines[i];
      const d = (k: number) => Number(b[k]) - Number(a[k]);
      const tot = [2, 3, 4, 5, 6, 7, 8, 9].reduce((s, k) => s + d(k), 0) || 1;
      const ei = b.indexOf('eth0:'); const rx = ei > 0 ? (Number(b[ei + 1]) - Number(a[ei + 1])) : 0; const tx = ei > 0 ? (Number(b[ei + 9]) - Number(a[ei + 9])) : 0;
      busy.push(`u${Math.round(100 * d(2) / tot)}s${Math.round(100 * d(4) / tot)}si${Math.round(100 * d(8) / tot)}st${Math.round(100 * d(9) / tot)}:rx${Math.round(rx / 1e5) / 10}tx${Math.round(tx / 1e5) / 10}`);
    }
    console.log(`RESULT ${size} ${sb.sandboxId}: write171MB=${w}ms read171MB=${r}ms`);
    console.log(`SAMPLES(100ms: user%,sys%,softirq%,steal%:rxMB,txMB) ${busy.join(' ')}`);
  } finally {
    await sb.destroy().catch((e: any) => console.log('destroy failed', e));
  }
}
