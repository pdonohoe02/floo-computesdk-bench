// Diagnostic, read only: which call of sandboxes.list({}) answers 500 on prod (list, or one
// sandbox's session), with each call's status, time and any request id. Prints no secret.
import { FlooClient } from 'floo-sandbox';
const realFetch = globalThis.fetch;
const shown = (bytes) => Buffer.from(bytes).toString('utf8').replace(/[^\x20-\x7e]/g, '.').slice(0, 160);
globalThis.fetch = async (input, init = {}) => {
  const began = Date.now();
  const url = typeof input === 'string' ? input : input.url;
  let sent = '';
  if (init.body instanceof Uint8Array || init.body instanceof ArrayBuffer) sent = shown(init.body);
  else if (typeof init.body === 'string') sent = init.body.slice(0, 160);
  const response = await realFetch(input, init);
  const ids = [...response.headers].filter(([k]) => /request|trace|cf-ray|x-floo/i.test(k)).map(([k, v]) => `${k}=${v}`);
  let answer = '';
  if (response.status >= 400) answer = (await response.clone().text()).slice(0, 400);
  console.log(`${new Date(began).toISOString()} ${response.status} ${Date.now() - began}ms ${url.replace(/\?.*/, '')} sent=[${sent}] ${ids.join(' ')} ${answer}`);
  return response;
};
const client = new FlooClient({ apiKey: process.env.FLOO_API_KEY, apiUrl: process.env.FLOO_API_URL, orgId: process.env.FLOO_ORG_ID });
for (let attempt = 1; attempt <= 3; attempt++) {
  const listed = [];
  try {
    for await (const sb of client.sandboxes.list({})) listed.push(sb.sandboxId);
    console.log(`attempt ${attempt}: list ok, ${listed.length} sandboxes`);
  } catch (error) {
    console.log(`attempt ${attempt}: FAILED after ${listed.length} sandboxes (${listed.slice(-3).join(',')}): ${error}`);
  }
  await new Promise((r) => setTimeout(r, 5000));
}
