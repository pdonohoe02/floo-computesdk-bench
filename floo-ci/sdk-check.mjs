// The published SDKs, Node's and Python's: a sandbox that ends with 4,000 new files in a volume.
// terminate() takes as long as the save, and every file is there as it returns.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { FlooClient } from 'floo-sandbox';
const FILES = 4000;
const make = `mkdir -p /data/many && cd /data/many && for d in $(seq 0 39); do mkdir d$d; for f in $(seq 1 100); do echo $d.$f > d$d/f$f; done; done`;
const python = `
import time, importlib.metadata
from floo_sandbox import App, Sandbox, Volume
print("python", importlib.metadata.version("floo-sandbox"), flush=True)
name = f"sdk-check-py-{int(time.time())}"
app, volume = App.lookup("sdk-check", create_if_missing=True), Volume.from_name(name, create_if_missing=True)
try:
    box = Sandbox.create(app=app, volumes={"/data": volume}, timeout=600)
    print(box.object_id, flush=True)
    made = box.exec("sh", "-c", ${JSON.stringify(make)}); made.stdout.read(); assert made.wait() == 0
    began = time.monotonic(); code = box.terminate(wait=True)
    print(f"python terminate: {time.monotonic() - began:.1f} s, exit code {code}", flush=True)
    print("python files:", sum("/f" in each.path for each in volume.iterdir("/", recursive=True)), "of ${FILES}", flush=True)
finally:
    Volume.objects.delete(name)
`;
const pkg = realpathSync(new URL('./node_modules/floo-sandbox/package.json', import.meta.url));
console.log('node', JSON.parse(readFileSync(pkg)).version);
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('sdk-check', { createIfMissing: true });
const name = `sdk-check-js-${Date.now()}`;
const volume = await client.volumes.fromName(name, { createIfMissing: true });
try {
  const box = await client.sandboxes.create(app, client.images.fromRegistry('node:22'), { volumes: { '/data': volume }, timeoutMs: 600_000 });
  console.log(box.sandboxId);
  const made = await box.exec(['sh', '-c', make]); if (await made.wait() !== 0) throw new Error('the files were not made');
  const began = Date.now(); const code = await box.terminate({ wait: true });
  console.log(`node terminate: ${(Date.now() - began) / 1000} s, exit code ${code}`);
  const other = await client.sandboxes.create(app, client.images.fromRegistry('node:22'), { volumes: { '/data': volume }, timeoutMs: 600_000 });
  console.log(other.sandboxId);
  const count = await other.exec(['sh', '-c', 'find /data/many -type f | wc -l']);
  console.log('node files:', (await count.stdout.readText()).trim(), `of ${FILES}`);
  await other.terminate();
} finally { await client.volumes.delete(name); }
client.close();
execFileSync('sh', ['-c', 'python3 -m venv /tmp/py && /tmp/py/bin/pip -q install floo-sandbox==0.7.1'], { stdio: 'inherit' });
execFileSync('/tmp/py/bin/python', ['-c', python], { stdio: 'inherit' });
