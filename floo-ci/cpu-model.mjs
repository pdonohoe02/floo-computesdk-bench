// One sandbox of 2 vCPUs: the CPU model it sees and one core's SHA-256 speed, so that a score
// can be read beside the CPU it ran on. Not a benchmark.
import { FlooClient } from 'floo-sandbox';
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('computesdk-bench', { createIfMissing: true });
const sb = await client.sandboxes.create(app, client.images.fromRegistry('node:22'), { cpu: 2, memoryMiB: 4096, timeoutMs: 120_000 });
try {
  const p = await sb.exec(['sh', '-c', 'grep -m4 -E "^(cpu family|model|stepping)" /proc/cpuinfo | tr -s "\\t\\n" " "; uname -r; openssl speed -seconds 1 -bytes 16384 -evp sha256 2>/dev/null | tail -1']);
  const [out] = await Promise.all([p.stdout.readText(), p.wait()]);
  console.log(`CPU ${process.argv[2]} ${new Date().toISOString()} ${sb.sandboxId} ${out.replace(/\s+/g, ' ')}`);
} finally { await sb.terminate(); }
