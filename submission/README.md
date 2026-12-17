# floo on ComputeSDK: submission kit

Drafted 2026-12-15. **Sent 2026-12-17:** the package PR is https://github.com/computesdk/computesdk/pull/1501 (from pdonohoe02/computesdk, branch add-floo-provider). The benchmarks patch is held until `@computesdk/floo` is published (their install needs it) or ComputeSDK wires it themselves.

## What ComputeSDK asks for

`computesdk/benchmarks` CONTRIBUTING says a provider goes in as a package in **`computesdk/computesdk`** (`packages/<provider>`), which they publish as `@computesdk/<provider>`. They then add it to the benchmarks and the provider supplies credentials for daily runs. Every sandbox provider in `benchmarks` imports an `@computesdk/*` package; none uses a local adapter like the one in this fork's `benchmarks/src/floo.ts`.

So there are two drafts:

| File | Goes to | Base |
|---|---|---|
| `computesdk-0001-add-floo-provider.patch` | PR to `computesdk/computesdk`: new `packages/floo` + changeset | `9fc5f84` (main, 2026-12-17); sent as #1501 |
| `benchmarks-0001-add-floo-provider.patch` | Optional PR to `computesdk/benchmarks`: registers `@computesdk/floo` everywhere lumicage (#807) is registered, plus a `pricing.json` entry | `f9543c5` (master, 2026-12-17) |

ComputeSDK says they do the benchmarks wiring themselves, so the second patch is a head start for them, not a requirement.

## How to send (when Patrick says)

1. Fork both upstream repos under the account that should own the PRs (see "Identity" below).
2. `git am` each patch on a fresh branch from current upstream; resolve any drift.
3. In `computesdk`: `pnpm install` (adds `floo-sandbox` to the lockfile; it was left out of the patch because the lockfile churns daily), then `pnpm --filter @computesdk/floo run typecheck build test`.
4. In `benchmarks`: the lockfile can only take `@computesdk/floo` after ComputeSDK publishes it, so send this PR after the package PR merges, or leave it to them. Run `node benchmarks/scripts/workflow-secret-names.mjs --check` and `pnpm typecheck`.
5. Give ComputeSDK the `FLOO_API_KEY` from the account below. Nothing else is needed: the key acts in its own org, so no `FLOO_ORG_ID`.

## What was checked

- The package depends on `floo-sandbox ^0.7.0` (wire 3, which prod speaks).
- Node: the SDK needs >= 22.19 and is ESM-only. ComputeSDK's CI uses Node 22 (current 22.x) and the benchmarks use Node 24. The package's CJS build loads it through `require(esm)`; both builds were loaded on Node 24.
- `packages/floo`: typecheck, tsup build (CJS + ESM + d.ts) and the unit tests pass inside their monorepo.
- **Live, on floo dev (2026-12-15): all 29 tests pass**, including ComputeSDK's 20-test conformance suite (create, exec, background, env, cwd, info, tunnel URL, filesystem, quoting, snapshot restore into a new instance). The run left no sandboxes behind. It has not run against prod, and no benchmark has run on the ported package yet: before sending, run the suite once on prod with the ComputeSDK key, and have one floo suite run use this package on current upstream, since runs 1-3 used the fork's adapter on an older base.
- Benchmarks wiring: covers every workflow that lists providers by name (lumicage's #807 set plus the Sandbox Capabilities Matrix); the other stealth benches take providers from `providers.ts`. `pnpm typecheck` passes with the package linked locally; the secret-declaration check and the provider-list unit tests pass.

## Changes from the fork's adapter (review these)

The adapter logic is the one runs 1-3 scored with. What changed while porting:

1. **`runCommand` throws on an API failure** instead of returning exit 127, which is ComputeSDK's contract since provider 2.1.42. A command that runs and fails still returns its exit code; a timeout is still 124.
2. **Docker via a create option**, `preset: 'docker'`, not the `FLOO_PRESET` env var. The benchmarks patch sets it for the CI-capabilities workload and deadline boxes. It still goes through floo's REST API, because floo-sandbox 0.6.1 has no `preset`. A later SDK release could add it and drop the raw call.
3. **Pause-resume asks for `persistent: true`** on create (was `flooPersistent`).
4. **Config replaces env knobs**: `persistent` (default true) replaces `FLOO_PERSISTENT`; `FLOO_API_KEY`, `FLOO_API_URL`, `FLOO_ORG_ID`, `FLOO_APP_NAME` are still read as defaults.
5. **The floo client is made on first use**, since FlooClient refuses to start without a key and ComputeSDK builds providers before checking keys.
6. **`getById` and `volume.get` return null only on NotFoundError**; other errors throw (they returned null on any error).
7. **Standard sizes are honest.** ComputeSDK's size classes require vCPU inside the class and RAM within 10% of it. floo's sizes (1/0.5, 2/2, 4/4, 8/16 GiB) are CPU-heavy, so only `xl` maps (to xlarge); `xs` to `lg` report unsupported. The benchmarks still size floo through native `cpu`/`memoryMiB` options, as the fork does, so scores are not affected. A RAM-heavier shape per class (1/2, 2/4, 4/8) would let floo answer every class.
8. **ComputeSDK's `ports` create option becomes floo tunnels** (`encryptedPorts`), so `getUrl` works as the conformance suite expects. floo refuses tunnels on a sandbox made for memory snapshots, so those get none: a floo gap worth closing.
9. Default app name prefix is `computesdk-<digest>` (was `computesdk-bench-<digest>`).
10. Comments that named internal issues or stale SDK versions are gone.

Choices upstream reviewers may ask about: persistent by default, `keep_warm` equal to the timeout on preset sandboxes, the prebuilt `node:22` default image, and the Docker MTU 1400 daemon config (host network MTU is 1460).

Public claims to confirm before sending:
- The package README lists an **xlarge** size (8 vCPU / 16 GiB / 32 GiB disk). floo's public sandbox docs list only small, medium and large, though the DAX runs use xlarge. Either document xlarge or drop it from the README.
- The `pricing.json` entry cites https://getfloo.com/docs/guides/sandboxes#pricing (rates read from floo-docs main, not from the live page) and leaves storage and egress `unknown`, since the docs publish no sandbox storage or egress rate.
- With no org given, the default app name is a digest of the API key (8 hex characters of its SHA-256).

- floo-sandbox (0.6.1 and 0.7.0) gives a persistent sandbox a 24 h lifetime client-side, whatever `timeout` says (the server would honour it). The package README says so, and the benchmarks patch sends floo's CI-capabilities deadline box through the docker preset, which ends at its timeout (checked live on dev: alive to 82 s, gone by 112 s of a 90 s timeout). The real fix is an SDK release that keeps an explicit timeout on a persistent sandbox; it needs Patrick's tag approval.

## Identity

Both patches are authored `Patrick Donohoe <patrick@getfloo.com>` (Patrick's choice, 2026-12-15). Commit as that identity when sending (`git am` keeps it; set `user.email` to patrick@getfloo.com on the sending machine so the committer matches). The commit messages name no internal projects or people.

## The ComputeSDK account (created 2026-12-17)

Created on prod with Patrick's go:
- **Org:** `ComputeSDK bench` (slug `computesdk-bench`, id `01c61c15-ee63-40e9-82f7-cb9d0f14560d`). It was made with `POST /v1/admin/orgs` and is `plan: enterprise`, `is_internal: true`, `is_trial: false`. It has no Stripe contract, and patrick@getfloo.com is its only member (admin).
- **Key:** `computesdk-daily` (id `8f8a37ae-3225-4dcd-999d-16f985d51080`, write scope, ends `…9Rus`). The value is on Patrick's Air at `~/floo-computesdk-bench-key-prod.txt` (mode 600). floo has no service-account keys, so it belongs to Patrick's user and acts only in this org. Revoke it with `DELETE /v1/auth/api-keys/<id>`, or through `/v1/admin/users/<email>/revoke-keys`.
- **Checked:** create, exec, list and destroy with the key alone. The package's live suite passed 35/35 on prod, and no sandboxes were left behind.
- **Capacity:** Enterprise allows 1000 vCPUs at once. floo has no per-org override yet, so burst-1k at the default size uses all of it.
- **Hand-over:** Patrick sends the key to ComputeSDK privately, never in a PR or issue.

### Original plan


Patrick wants a separate comped Enterprise org with its own non-personal key for ComputeSDK's daily runs.

floo keys belong to a user and act in one org, so "non-personal" means a dedicated service user that is the only member of a dedicated org. Steps, on **prod** (api.getfloo.com), with Patrick's go:

1. **Service identity.** Create a mailbox floo controls (for example a `computesdk-bench@` alias on the floo domain) and sign up with it, so the key survives any person leaving. Name the org something like `computesdk-bench`.
2. **Comp it on Enterprise, before anyone picks a plan or adds a card.** As staff: `PATCH /v1/admin/orgs/<org> {"plan":"enterprise","is_internal":true}`. Send `is_internal` explicitly: on prod the route marks a comp by itself only on a no plan → paid change after a Stripe lookup confirms no billable subscription, and the flag removes that dependence. Do not use `PUT .../enterprise-contract` (it creates a Stripe customer and subscription) and do not set `is_trial` (prepaid trial credits). Confirm the response shows `plan: enterprise`, `is_internal: true`. (Read from `api/app/routes/admin/organization_updates.py` on main; not yet done on prod.)
3. **Mint the key as the service user**, in that org: `POST /v1/auth/api-keys` with a name like `computesdk-daily`. Member (write) scope is enough for sandboxes; admin is not needed. The key acts only in its org, so ComputeSDK needs no `FLOO_ORG_ID`.
4. **Smoke it** with the key alone: create a sandbox, `exec echo ok`, terminate. Then run the package's live suite with that key.
5. **Capacity.** Enterprise allows 1000 sandbox vCPUs at once. The Burst TTI 1k bench holds 1000 sandboxes for 60 s, so at the default size that is the whole allowance, with nothing left for a second bench running at the same time. Decide whether this org gets a higher custom limit, and check host capacity for 1000 at once.
6. **Cost.** Comped, so the usage is floo's cost. Estimate a day of ComputeSDK's runs from this fork's suite runs (`floo billing sandboxes` on the benchmark org) before handing over the key.
7. **Hand over** the key to ComputeSDK through a private channel, never in a PR. Record the org id, the service user and the key's name (not its value) where floo keeps internal accounts, so the key can be rotated or revoked.
