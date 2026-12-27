// A benchmark run needs a ticket: floo-ci/ticket.json, committed together with the file that
// starts the run. It names that file's sha256 and the minutes in which the run may start, so a
// run that waited too long, or whose tests changed since, stops before it measures anything.
//   ticket.mjs            checks the ticket (first step of a workflow)
//   { "files": { "floo-ci/upstream-set.json": "<sha256>" }, "from": "<ISO time>", "until": "<ISO time>" }
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

const refuse = (why) => { console.log(`::error::No run: ${why}. Ask for a new ticket and push again.`); process.exit(1); };
if (!existsSync('floo-ci/ticket.json')) refuse('there is no floo-ci/ticket.json');
const { files, from, until } = JSON.parse(readFileSync('floo-ci/ticket.json', 'utf8'));
if (!Object.keys(files ?? {}).length) refuse('the ticket names no file');
for (const [path, sha256] of Object.entries(files)) {
  if (createHash('sha256').update(readFileSync(path)).digest('hex') !== sha256) refuse(`${path} is not what the ticket was given for`);
}
const now = Date.now();
if (!(now >= Date.parse(from) && now <= Date.parse(until))) refuse(`the ticket is for ${from} to ${until}`);
console.log(`Ticket good until ${until}`);
