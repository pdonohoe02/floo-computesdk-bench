# floo on ComputeSDK: submission kit

Drafted 2026-12-15. Nothing here has been sent. Patrick sends it, after the Product Hunt launch, once scores are good.

## What ComputeSDK asks for

`computesdk/benchmarks` CONTRIBUTING says a provider goes in as a package in **`computesdk/computesdk`** (`packages/<provider>`), which they publish as `@computesdk/<provider>`. They then add it to the benchmarks and the provider supplies credentials for daily runs. Every sandbox provider in `benchmarks` imports an `@computesdk/*` package; none uses a local adapter like the one in this fork's `benchmarks/src/floo.ts`.

So there are two drafts:

| File | Goes to | Base |
|---|---|---|
| `computesdk-0001-add-floo-provider.patch` | PR to `computesdk/computesdk`: new `packages/floo` + changeset | `96b37b4` (main, 2026-12-15) |
| `benchmarks-0001-add-floo-provider.patch` | Optional PR to `computesdk/benchmarks`: registers `@computesdk/floo` everywhere lumicage (#807) is registered, plus a `pricing.json` entry | `0d8be73` (master, 2026-12-15) |

ComputeSDK says they do the benchmarks wiring themselves, so the second patch is a head start for them, not a requirement.

## How to send (when Patrick says)

1. Fork both upstream repos under the account that should own the PRs (see "Identity" below).
2. `git am` each patch on a fresh branch from current upstream; resolve any drift.
3. In `computesdk`: `pnpm install` (adds `floo-sandbox` to the lockfile; it was left out of the patch because the lockfile churns daily), then `pnpm --filter @computesdk/floo run typecheck build test`.
4. In `benchmarks`: the lockfile can only take `@computesdk/floo` after ComputeSDK publishes it, so send this PR after the package PR merges, or leave it to them. Run `node benchmarks/scripts/workflow-secret-names.mjs --check` and `pnpm typecheck`.
5. Give ComputeSDK the `FLOO_API_KEY` from the account below. Nothing else is needed: the key acts in its own org, so no `FLOO_ORG_ID`.

## What was checked

- `floo-sandbox@0.6.1` is `latest` on npm, and its tarball is byte-identical (sha1 `da8b9b97…`) to `vendor/floo-sandbox-0.6.1.tgz`, the build runs 1-3 used. No SDK change since that tag, so no new SDK release is needed.
- Node: the SDK needs >= 22.19 and is ESM-only. ComputeSDK's CI uses Node 22 (current 22.x) and the benchmarks use Node 24. The package's CJS build loads it through `require(esm)`; both builds were loaded on Node 24.
- `packages/floo`: typecheck, tsup build (CJS + ESM + d.ts) and 23 unit tests pass inside their monorepo. The live suite (`runProviderTestSuite`) runs only with `FLOO_API_KEY` and has **not** been run on the ported package yet.
- Benchmarks wiring: `pnpm typecheck` passes with the package linked locally; the secret-declaration check and the provider-list unit tests pass.

## Changes from the fork's adapter (review these)

The adapter logic is the one runs 1-3 scored with. What changed while porting:

1. **`runCommand` throws on an API failure** instead of returning exit 127, which is ComputeSDK's contract since provider 2.1.42. A command that runs and fails still returns its exit code; a timeout is still 124.
2. **Docker via a create option**, `preset: 'docker'`, not the `FLOO_PRESET` env var. The benchmarks patch sets it for the CI-capabilities workload only. It still goes through floo's REST API, because floo-sandbox 0.6.1 has no `preset`. A later SDK release could add it and drop the raw call.
3. **Pause-resume asks for `persistent: true`** on create (was `flooPersistent`).
4. **Config replaces env knobs**: `persistent` (default true) replaces `FLOO_PERSISTENT`; `FLOO_API_KEY`, `FLOO_API_URL`, `FLOO_ORG_ID`, `FLOO_APP_NAME` are still read as defaults.
5. **The floo client is made on first use**, since FlooClient refuses to start without a key and ComputeSDK builds providers before checking keys.
6. **`getById` and `volume.get` return null only on NotFoundError**; other errors throw (they returned null on any error).
7. **Standard sizes are honest.** ComputeSDK's size classes require vCPU inside the class and RAM within 10% of it. floo's sizes (1/0.5, 2/2, 4/4, 8/16 GiB) are CPU-heavy, so only `xl` maps (to xlarge); `xs` to `lg` report unsupported. The benchmarks still size floo through native `cpu`/`memoryMiB` options, as the fork does, so scores are not affected. A RAM-heavier shape per class (1/2, 2/4, 4/8) would let floo answer every class.
8. Default app name prefix is `computesdk-<digest>` (was `computesdk-bench-<digest>`).
9. Comments that named internal issues or stale SDK versions are gone.

Choices upstream reviewers may ask about: persistent by default, `keep_warm` equal to the timeout on preset sandboxes, the prebuilt `node:22` default image, and the Docker MTU 1400 daemon config (host network MTU is 1460).

## Identity

Both patches are authored `Patrick Donohoe <pdonohoe@ascendtradingtech.com>` from this machine's git config. Decide which name and email (and GitHub account) should appear on the public PRs and re-author before sending (`git commit --amend --reset-author`). The commit messages name no internal projects or people.

## The ComputeSDK account (create later, not yet)

Patrick wants a separate comped Enterprise org with its own non-personal key for ComputeSDK's daily runs.

floo keys belong to a user and act in one org, so "non-personal" means a dedicated service user that is the only member of a dedicated org. Steps, on **prod** (api.getfloo.com), with Patrick's go:

1. **Service identity.** Create a mailbox floo controls (for example a `computesdk-bench@` alias on the floo domain) and sign up with it, so the key survives any person leaving. Name the org something like `computesdk-bench`.
2. **Comp it on Enterprise.** As staff: `PATCH /v1/admin/orgs/<org> {"plan":"enterprise"}`. With no Stripe customer this marks the org internal and complimentary. Do not use `PUT .../enterprise-contract` (that creates a Stripe customer and subscription) and do not set `is_trial` (that bills prepaid trial credits). Confirm the response shows `plan: enterprise`, `is_internal: true`.
3. **Mint the key as the service user**, in that org: `POST /v1/auth/api-keys` with a name like `computesdk-daily`. Member (write) scope is enough for sandboxes; admin is not needed. The key acts only in its org, so ComputeSDK needs no `FLOO_ORG_ID`.
4. **Smoke it** with the key alone: create a sandbox, `exec echo ok`, terminate. Then run the package's live suite with that key.
5. **Capacity.** Enterprise allows 1000 sandbox vCPUs at once. The Burst TTI 1k bench holds 1000 sandboxes for 60 s, so at the default size that is the whole allowance, with nothing left for a second bench running at the same time. Decide whether this org gets a higher custom limit, and check host capacity for 1000 at once.
6. **Cost.** Comped, so the usage is floo's cost. Estimate a day of ComputeSDK's runs from this fork's suite runs (`floo billing sandboxes` on the benchmark org) before handing over the key.
7. **Hand over** the key to ComputeSDK through a private channel, never in a PR. Record the org id, the service user and the key's name (not its value) where floo keeps internal accounts, so the key can be rotated or revoked.
