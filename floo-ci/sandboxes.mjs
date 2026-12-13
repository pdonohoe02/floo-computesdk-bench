// floo Tools sandbox sweep for CI. `snapshot FILE` records the org's unfinished sandboxes;
// `sweep FILE LOGDIR` terminates only sandboxes that are new since the snapshot AND whose id
// appears in this run's logs, so nothing another run or person made is touched.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { FlooClient } from 'floo-sandbox';
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
const ids = async () => { const out = []; for await (const sb of client.sandboxes.list({})) out.push(sb.sandboxId); return out; };
const [mode, file, logdir] = process.argv.slice(2);
if (mode === 'snapshot') {
  const now = await ids(); writeFileSync(file, now.join('\n')); console.log(`unfinished sandboxes before the run: ${now.length}`);
} else if (mode === 'sweep') {
  const before = new Set(readFileSync(file, 'utf8').split('\n').filter(Boolean));
  const logs = readdirSync(logdir).map((f) => readFileSync(join(logdir, f), 'utf8')).join('\n');
  const now = await ids(); const fresh = now.filter((id) => !before.has(id));
  console.log(`unfinished now: ${now.length}, new since the run began: ${fresh.length}`);
  for (const id of fresh) {
    if (!logs.includes(id)) { console.log(`new but not in this run's logs, left alone: ${id}`); continue; }
    try { await (await client.sandboxes.fromId(id)).terminate(); console.log(`terminated ${id}`); } catch (e) { console.log(`terminate failed ${id}: ${e}`); }
  }
} else { console.error('usage: sandboxes.mjs snapshot FILE | sweep FILE LOGDIR'); process.exit(2); }
