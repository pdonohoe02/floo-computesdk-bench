// What a score was measured on: how many CPUs a default sandbox has, and how fast one core
// hashes. `before FILE` stops the job when the CPUs are not EXPECT_CPUS (default 1), as its
// scores would not compare with others. `after FILE` says when the speed moved during the run.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { FlooClient } from 'floo-sandbox';

const [when, file] = process.argv.slice(2);
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const app = await client.apps.fromName('bench-conditions', { createIfMissing: true });
const sb = await client.sandboxes.create(app, client.images.fromRegistry('node:22'), { timeoutMs: 120_000 });
let seen;
try {
  const p = await sb.exec(['sh', '-c', 'nproc; openssl speed -seconds 2 -bytes 16384 -evp sha256 2>/dev/null | tail -1']);
  const [out, code] = await Promise.all([p.stdout.readText(), p.wait()]);
  const [cpus, speed] = out.trim().split('\n');
  const kbs = Number(/([\d.]+)k\s*$/.exec(speed ?? '')?.[1]); // openssl's 1000s of bytes a second
  if (code !== 0 || !kbs) throw new Error(`exit ${code}, printed: ${out.slice(-200)}`);
  seen = { cpus: Number(cpus), sha256MBs: Math.round(kbs / 1000) };
} finally {
  await sb.terminate();
}
const say = (line) => { console.log(line); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`); };
if (when === 'before') {
  writeFileSync(file, JSON.stringify(seen));
  say(`Conditions before: ${JSON.stringify(seen)}`);
  const expected = Number(process.env.EXPECT_CPUS || 1);
  if (seen.cpus !== expected) { console.log(`::error::No run: a default sandbox has ${seen.cpus} CPUs, not ${expected}, so these scores would not compare`); process.exit(1); }
} else {
  const before = JSON.parse(readFileSync(file, 'utf8'));
  say(`Conditions after: ${JSON.stringify(seen)}`);
  const moved = Math.round((seen.sha256MBs / before.sha256MBs - 1) * 100);
  if (Math.abs(moved) >= 10) say(`::warning::Core speed moved ${moved}% during the run: measure again before comparing`);
}
