/**
 * floo provider for ComputeSDK, on floo's Modal-compatible Node client (npm `floo-sandbox`).
 *
 * Shaped after `@computesdk/modal`: floo's client takes Modal's names (`apps.fromName`,
 * `images.fromRegistry`, `sandboxes.create`, `sb.exec`, `sb.filesystem.*`,
 * `sb.snapshotFilesystem`, volumes), so the mapping is the same, with floo's differences:
 *
 * - Sizes are fixed (small 1 vCPU / 512 MiB, medium 2 / 2048, large 4 / 4096); floo rounds a
 *   request up to the smallest that holds it and refuses one larger than large.
 * - `create` refuses options it does not know, so only floo's own are passed on.
 * - Sandboxes are persistent by default (FLOO_PERSISTENT=0 turns it off): a persistent sandbox
 *   keeps what runs in it between commands, can pause and resume, and lives a day at most.
 * - Pause and resume are floo's `experimentalPause` / `experimentalResume`, offered on the
 *   handle `getInstance()` returns as `pause()` / `resume()`.
 */
import { defineProvider, escapeShellArg, resolveVolumeRef, isUnifiedVolumeMounts, withVolumeSettle } from '@computesdk/provider';
import { FlooClient, NotFoundError, SandboxFilesystemNotFoundError } from 'floo-sandbox';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const DEFAULT_IMAGE = 'node:22'; // prebuilt on floo hosts (floo #5840); unlike slim it has openssl
/** floo app names are unique across all of floo, not per org: a fixed name works for the first
 *  org that takes it and fails for every other with "'computesdk-bench' is taken". So the default
 *  carries a short digest of the org (or of the API key, when no org is given); FLOO_APP_NAME or
 *  `appName` names it outright. */
const APP_NAME_PREFIX = 'computesdk-bench';
function defaultAppName(config: FlooConfig): string {
  const named = process.env.FLOO_APP_NAME?.trim();
  if (named) return named;
  const owner = config.orgId ?? process.env.FLOO_ORG_ID ?? config.apiKey ?? process.env.FLOO_API_KEY;
  if (!owner) return APP_NAME_PREFIX;
  return `${APP_NAME_PREFIX}-${createHash('sha256').update(owner).digest('hex').slice(0, 8)}`;
}
const DEFAULT_TIMEOUT_MS = 15 * 60_000;

/** floo's sizes, smallest first: vCPUs, memory MiB, disk MiB (hybrid-sandbox/floo_sandbox/size.py). */
const FLOO_SIZES = [
  { name: 'small', vcpus: 1, memoryMiB: 512, diskMiB: 4096 },
  { name: 'medium', vcpus: 2, memoryMiB: 2048, diskMiB: 8192 },
  { name: 'large', vcpus: 4, memoryMiB: 4096, diskMiB: 16384 },
  { name: 'xlarge', vcpus: 8, memoryMiB: 16384, diskMiB: 32768 },
] as const;
const LARGEST = FLOO_SIZES[FLOO_SIZES.length - 1];

/** Sandboxes this run paused and has not resumed: floo's SDK has no status call, and a
 *  paused one reads as running to `poll`. */
const PAUSED = new WeakSet<object>();

/** The options floo's `sandboxes.create` takes (floo-sandbox CREATE_TAKES). */
const FLOO_CREATE_KEYS = [
  'cpu', 'cpuLimit', 'memoryMiB', 'memoryLimitMiB', 'command', 'secrets', 'blockNetwork',
  'outboundCidrAllowlist', 'outboundDomainAllowlist', 'experimentalEnableSnapshot',
  'experimentalPersistent', 'encryptedPorts', 'experimentalOptions',
] as const;

export interface FlooConfig {
  apiKey?: string;
  apiUrl?: string;
  orgId?: string;
  appName?: string;
  /** Sandbox lifetime when the caller gives none. */
  timeout?: number;
  /** Create persistent sandboxes (default true, or FLOO_PERSISTENT). */
  persistent?: boolean;
}

interface Shared {
  _client: FlooClient;
  _getApp: () => Promise<any>;
  _imageCache: Map<string, Promise<any>>;
}

const sharedByKey = new Map<string, Shared>();

/** Ids of memory snapshots this process took: `create` restores these, not images. */
const memorySnapshots = new Set<string>();

/** The sandboxes this process made, by id, until destroyed: a later call by id (destroy, snapshot,
 *  getById) uses the handle it already has instead of asking floo for the sandbox again. */
const madeHere = new Map<string, any>();
function made(sandbox: any): { instance: any; instanceId: string } {
  madeHere.set(sandbox.sandboxId, sandbox);
  return { instance: sandbox, instanceId: sandbox.sandboxId };
}
async function sandboxById(config: any, sandboxId: string): Promise<any> {
  return madeHere.get(sandboxId) ?? config._client.sandboxes.fromId(sandboxId);
}

function sharedResources(config: FlooConfig, appName: string): Shared {
  const key = JSON.stringify([config.apiKey, config.apiUrl, config.orgId, appName]);
  let shared = sharedByKey.get(key);
  if (!shared) {
    const client = new FlooClient({ apiKey: config.apiKey, apiUrl: config.apiUrl, orgId: config.orgId });
    let appPromise: Promise<any> | undefined;
    shared = {
      _client: client,
      _getApp: () => {
        appPromise ??= client.apps.fromName(appName, { createIfMissing: true }).catch((error: unknown) => {
          appPromise = undefined;
          throw error;
        });
        return appPromise;
      },
      _imageCache: new Map(),
    };
    sharedByKey.set(key, shared);
  }
  return shared;
}

/** Docker's daemon config for a docker-preset sandbox: MTU 1400, so HTTPS from containers does
 *  not hang at the host's 1460 (floo fix pending), and the classic snapshotter. */
const DOCKER_DAEMON_JSON = JSON.stringify({
  features: { 'containerd-snapshotter': false },
  mtu: 1400,
  'default-network-opts': { bridge: { 'com.docker.network.driver.mtu': '1400' } },
});

/** How long a preset create is made again while floo says the host restarts (floo-sandbox's own wait). */
const RESTARTS_WITHIN_MS = 300_000;

/** Create through floo's REST API with an image preset (FLOO_PRESET, e.g. docker), which
 *  floo-sandbox 0.4.0 cannot pass. The size is the smallest that holds the request, medium at
 *  least (presets need it); the machine stays attached for the sandbox's life so a daemon a
 *  command starts keeps running. */
async function createFromPreset(config: any, options: any, preset: string): Promise<any> {
  const cpu = Number(options.cpu ?? 0);
  const mem = Number(options.memoryMiB ?? 0);
  const fit = FLOO_SIZES.find((s) => s.vcpus >= Math.max(cpu, 2) && s.memoryMiB >= Math.max(mem, 2048)) ?? LARGEST;
  const timeoutS = Math.min(86400, Math.ceil((options.timeout ?? config.timeout ?? DEFAULT_TIMEOUT_MS) / 1000));
  const url = `${(config.apiUrl ?? process.env.FLOO_API_URL ?? 'https://api.getfloo.com').replace(/\/+$/, '')}/v1/orgs/sandboxes`;
  const send = () => fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.apiKey ?? process.env.FLOO_API_KEY}`,
      'content-type': 'application/json',
      ...(config.orgId ?? process.env.FLOO_ORG_ID ? { 'X-Floo-Org-Id': config.orgId ?? process.env.FLOO_ORG_ID } : {}),
    },
    body: JSON.stringify({
      app: config.appName ?? defaultAppName(config), preset, size: fit.name, timeout: timeoutS, keep_warm: timeoutS,
      ...(options.envs && Object.keys(options.envs).length > 0 ? { env: options.envs } : {}),
    }),
  });
  // floo answers 503 SANDBOX_HOST_RESTARTING for a create it did not make while the host restarts
  // for a release or builds the preset's image; floo-sandbox makes such a call again for up to
  // 300 s, so this does too (2026-12-20: a release's restart failed 2 of 3 os-capabilities creates).
  const began = Date.now();
  let response = await send();
  let body: any = await response.json().catch(() => ({}));
  while (response.status === 503 && body?.detail?.code === 'SANDBOX_HOST_RESTARTING' && Date.now() - began < RESTARTS_WITHIN_MS) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    response = await send();
    body = await response.json().catch(() => ({}));
  }
  if (!response.ok) throw new Error(`floo preset create ${response.status}: ${JSON.stringify(body).slice(0, 300)}`);
  const id = body?.data?.id ?? body?.id;
  const sandbox = await config._client.sandboxes.fromId(id);
  if (preset === 'docker') {
    const proc = await sandbox.exec(['sh', '-c', `mkdir -p /etc/docker && printf '%s' '${DOCKER_DAEMON_JSON}' > /etc/docker/daemon.json`]);
    const code = await proc.wait();
    if (code !== 0) throw new Error(`writing /etc/docker/daemon.json exited ${code}`);
  }
  return sandbox;
}

/** A snapshot's id is floo's image id; anything else is a registry tag. */
function looksLikeImageId(source: string): boolean {
  return !source.includes(':') && !source.includes('/');
}

/** floo-sandbox 0.4.0 has no `Image.build`: `sandboxes.create` takes the image and builds it. */
async function loadImage(client: FlooClient, source: string | undefined): Promise<any> {
  if (source && looksLikeImageId(source)) return client.images.fromId(source);
  const image = client.images.fromRegistry(source ?? DEFAULT_IMAGE);
  // The default is floo's own default image, node:22 with Docker, which every floo host builds
  // before it takes sandboxes (floo v2026.12.20.5), as @computesdk/floo's default is.
  // FLOO_DOCKER_DEFAULT=0 keeps bare node:22.
  if (!source && process.env.FLOO_DOCKER_DEFAULT !== '0') {
    const steps = JSON.parse(readFileSync(new URL('../../floo-ci/docker-default.json', import.meta.url), 'utf8'));
    return image.dockerfileCommands(steps);
  }
  return image;
}

const workdirs = new WeakMap<object, Promise<string>>();
function workdirOf(sandbox: any, runCommand: (s: any, c: string) => Promise<any>): Promise<string> {
  let probe = workdirs.get(sandbox);
  if (!probe) {
    probe = runCommand(sandbox, 'pwd').then((result: any) => {
      const dir = String(result.stdout ?? '').trim();
      return result.exitCode === 0 && dir.startsWith('/') ? dir : '/';
    });
    workdirs.set(sandbox, probe);
    probe.catch(() => workdirs.delete(sandbox));
  }
  return probe;
}

async function resolvePath(sandbox: any, path: string, runCommand: (s: any, c: string) => Promise<any>): Promise<string> {
  const combined = path.startsWith('/') ? path : `${await workdirOf(sandbox, runCommand)}/${path}`;
  return '/' + combined.split('/').filter((s) => s !== '' && s !== '.').join('/');
}

/** The handle `getInstance()` gives: floo's sandbox, with pause/resume under the usual names. */
function handleOf(sandbox: any) {
  return {
    sandbox,
    sandboxId: sandbox.sandboxId,
    pause: async () => { await sandbox.experimentalPause(); PAUSED.add(sandbox); },
    resume: async () => { await sandbox.experimentalResume(); PAUSED.delete(sandbox); },
  };
}

const _floo = defineProvider<any, any>({
  name: 'floo',
  sizes: (_config: any, profile: any) => {
    const fit = FLOO_SIZES.find((s) => profile.vcpus <= s.vcpus && profile.memoryMiB <= s.memoryMiB);
    if (!fit) {
      return {
        status: 'unsupported',
        reason: `floo's largest sandbox is ${LARGEST.vcpus} vCPUs / ${LARGEST.memoryMiB} MiB; asked ${profile.vcpus} / ${profile.memoryMiB}`,
      };
    }
    return {
      status: 'supported',
      nativeOptions: { cpu: fit.vcpus, memoryMiB: fit.memoryMiB },
      resolved: { vcpus: fit.vcpus, memoryMiB: fit.memoryMiB, diskMiB: fit.diskMiB },
    };
  },
  methods: {
    instances: {
      create: async (config: any, options: any = {}) => {
        const client: FlooClient = config._client;
        const app = await config._getApp();
        const { timeout, envs, name, templateId, snapshotId, image: imageTag, volumes } = options;
        if (snapshotId && memorySnapshots.has(snapshotId)) {
          // A restore keeps the snapshot's image, env, network and timeout; floo takes nothing else.
          const snapshot = await client.sandboxSnapshots.fromId(snapshotId);
          return made(await client.sandboxes.experimentalFromSnapshot(snapshot));
        }
        if (process.env.FLOO_PRESET && !snapshotId) {
          return made(await createFromPreset(config, options, process.env.FLOO_PRESET));
        }
        const source: string | undefined = snapshotId || templateId || imageTag;
        const cacheKey = source ?? DEFAULT_IMAGE;
        let image = config._imageCache.get(cacheKey);
        if (!image) {
          image = loadImage(client, source);
          config._imageCache.set(cacheKey, image);
          image.catch(() => config._imageCache.delete(cacheKey));
        }
        const params: Record<string, any> = {};
        for (const key of FLOO_CREATE_KEYS) if (options[key] !== undefined) params[key] = options[key];
        const persistent = config.persistent ?? process.env.FLOO_PERSISTENT !== '0';
        if (persistent && params.experimentalPersistent === undefined && !params.command) params.experimentalPersistent = true;
        // A bench that pauses asks for a persistent sandbox: floo pauses only those, and a
        // persistent one takes no memory snapshot, so the snapshot flag goes.
        if (options.flooPersistent) {
          params.experimentalPersistent = true;
          delete params.experimentalEnableSnapshot;
        }
        params.timeoutMs = timeout ?? config.timeout ?? DEFAULT_TIMEOUT_MS;
        if (envs && Object.keys(envs).length > 0) params.env = envs;
        if (name) params.name = name;
        if (isUnifiedVolumeMounts(volumes)) {
          const map: Record<string, any> = {};
          for (const m of volumes) {
            const ref = resolveVolumeRef(m.volume);
            map[m.mountPath] = ref.native ?? await client.volumes.fromName((ref.name ?? ref.id)!, { createIfMissing: true });
          }
          params.volumes = map;
        }
        return made(await client.sandboxes.create(app, await image, params));
      },
      getById: async (config: any, sandboxId: string) => {
        try {
          return { instance: await sandboxById(config, sandboxId), instanceId: sandboxId };
        } catch {
          return null;
        }
      },
      list: async () => {
        throw new Error('floo provider does not list sandboxes through ComputeSDK');
      },
      destroy: async (config: any, sandboxId: string) => {
        try {
          await (await sandboxById(config, sandboxId)).terminate();
        } catch (error) {
          if (!(error instanceof NotFoundError)) throw error;
        }
        madeHere.delete(sandboxId);
      },
      runCommand: async (sandbox: any, command: string, options: any = {}) => {
        const start = Date.now();
        let full = command;
        if (options.background) full = `nohup sh -c '${full.replace(/'/g, `'\\''`)}' > /dev/null 2>&1 &`;
        try {
          const proc = await sandbox.exec(['sh', '-c', full], {
            ...(options.cwd ? { workdir: options.cwd } : {}),
            ...(options.env && Object.keys(options.env).length > 0 ? { env: Object.fromEntries(Object.entries(options.env).map(([k, v]) => [k, String(v)])) } : {}),
            ...(options.timeout ? { timeoutMs: options.timeout } : {}),
          });
          const [stdout, stderr, exitCode] = await Promise.all([proc.stdout.readText(), proc.stderr.readText(), proc.wait()]);
          return { stdout, stderr, exitCode: exitCode === -1 ? 124 : exitCode, durationMs: Date.now() - start };
        } catch (error) {
          return { stdout: '', stderr: error instanceof Error ? error.message : String(error), exitCode: 127, durationMs: Date.now() - start };
        }
      },
      getInfo: async (sandbox: any) => {
        let status = PAUSED.has(sandbox) ? 'paused' : 'running';
        if (status === 'paused') return { id: sandbox.sandboxId, provider: 'floo', status, createdAt: new Date(), timeout: DEFAULT_TIMEOUT_MS, metadata: {} };
        try {
          const code = await sandbox.poll();
          if (code !== null) status = code === 0 ? 'stopped' : 'error';
        } catch { /* still running */ }
        return { id: sandbox.sandboxId, provider: 'floo', status, createdAt: new Date(), timeout: DEFAULT_TIMEOUT_MS, metadata: {} };
      },
      getUrl: async (sandbox: any, options: { port: number; protocol?: string }) => {
        const tunnels = await sandbox.tunnels();
        const tunnel = tunnels[options.port];
        if (!tunnel) throw new Error(`No tunnel for port ${options.port}: create the sandbox with encryptedPorts`);
        return tunnel.url;
      },
      filesystem: {
        readFile: async (sandbox: any, path: string, run: any) => sandbox.filesystem.readText(await resolvePath(sandbox, path, run)),
        writeFile: async (sandbox: any, path: string, content: string, run: any) =>
          sandbox.filesystem.writeText(content, await resolvePath(sandbox, path, run)),
        mkdir: async (sandbox: any, path: string, run: any) =>
          sandbox.filesystem.makeDirectory(await resolvePath(sandbox, path, run), { createParents: true }),
        readdir: async (sandbox: any, path: string, run: any) => {
          const entries = await sandbox.filesystem.listFiles(await resolvePath(sandbox, path, run));
          return entries.map((e: any) => ({
            name: e.name,
            type: e.type === 'directory' ? 'directory' : 'file',
            size: e.size,
            modified: new Date((e.modifiedTime ?? 0) * 1000),
          }));
        },
        exists: async (sandbox: any, path: string, run: any) => {
          try {
            await sandbox.filesystem.stat(await resolvePath(sandbox, path, run));
            return true;
          } catch (error) {
            if (error instanceof SandboxFilesystemNotFoundError) return false;
            throw error;
          }
        },
        remove: async (sandbox: any, path: string, run: any) => {
          if (path.split('/').every((s) => s === '' || s === '.')) throw new Error(`remove: refusing ambiguous path ${JSON.stringify(path)}`);
          try {
            await sandbox.filesystem.remove(await resolvePath(sandbox, path, run), { recursive: true });
          } catch (error) {
            if (!(error instanceof SandboxFilesystemNotFoundError)) throw error;
          }
        },
      },
      getInstance: (sandbox: any) => handleOf(sandbox),
    },
    // ComputeSDK's snapshot suites snapshot a live source and need what runs in it to go on, so
    // they map to floo's memory snapshot (`experimentalSnapshot`). floo's filesystem snapshot
    // stops the source's machine and refuses while a persistent sandbox still runs something.
    snapshot: {
      create: async (config: any, sandboxId: string) => {
        const snapshot = await (await sandboxById(config, sandboxId)).experimentalSnapshot();
        memorySnapshots.add(snapshot.snapshotId);
        return { id: snapshot.snapshotId, snapshot, provider: 'floo', createdAt: new Date() };
      },
      list: async () => [],
      // floo's client has no delete for a memory snapshot; it expires by itself.
      delete: async (_config: any, snapshotId: string) => {
        memorySnapshots.delete(snapshotId);
      },
      capabilities: {
        scope: 'rootfs',
        memory: true,
        source: 'kept',
        destroysSource: false,
        fork: true,
        // floo refuses a memory snapshot of a persistent sandbox.
        createOptions: { experimentalEnableSnapshot: true, experimentalPersistent: false },
      },
    },
    volume: {
      create: async (config: any, options: { name: string }) => {
        const volume = await config._client.volumes.fromName(options.name, { createIfMissing: true });
        return { name: options.name, native: volume };
      },
      get: async (config: any, name: string) => {
        try {
          return { name, native: await config._client.volumes.fromName(name) };
        } catch {
          return null;
        }
      },
      delete: async (config: any, name: string) => {
        await withVolumeSettle(() => config._client.volumes.delete(name, { allowMissing: true }));
      },
    },
  },
} as any);

export function floo(config: FlooConfig = {}) {
  const appName = config.appName ?? defaultAppName(config);
  return (_floo as any)({ ...config, appName, ...sharedResources(config, appName) });
}

// Only for escaping in callers that build shell text themselves.
export { escapeShellArg };
