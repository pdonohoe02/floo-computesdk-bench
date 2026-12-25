// The SDK a run has (OLD) against floo-sandbox 0.9.2 (NEW), in turns: each burst of 30 is a process
// of its own, so each opens its own connections. The first burst readies the hosts and isn't counted.
import { spawnSync } from 'node:child_process';
const turns = [['unscored', 'floo-sandbox'], ...Array.from({ length: Number(process.env.PAIRS ?? 3) }, () => [['old', 'floo-sandbox'], ['new', 'floo-sandbox-next']]).flat()];
for (const [name, sdk] of turns) {
  console.log(`== ${name} ${new Date().toISOString()}`);
  const { status } = spawnSync('node', ['floo-ci/burst-split.mjs'], { stdio: 'inherit', env: { ...process.env, SDK: sdk, ROW: '0', BURSTS: '1' } });
  if (status !== 0) process.exit(status ?? 1);
}
