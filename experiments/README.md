# Experiments: how floo moves its ComputeSDK rating

One loop, used by every change that aims at the rating: **question → run → readout → verdict → log**.
Nothing here changes prod. Runs use the existing suite on GitHub's free runners against prod, so they add
no infra cost; the one cost is the warm pool host a run asks for unless it passes `warm=0`.

## The tools (`floo-ci/lab.mjs`, needs only `gh` signed in)

| command | what it gives |
|---|---|
| `node floo-ci/lab.mjs dispatch REF k=v ... --repeat N --wait` | starts the suite on a branch with its inputs, N times back to back, waits, prints the readout |
| `node floo-ci/lab.mjs readout RUN...` | per bench: n, p50/p95/p99, score, what one bench point is worth in rating points, **which prod release served it and whether a release ran during it**; the rating with these benches over the baseline; for burst and OCI benches, the client-side waterfall (lookups, create, door connection, first `run`, output) |
| `node floo-ci/lab.mjs compare A1,A2 B1,B2` | A against B per bench: medians, min–max, Δ score, Δ rating points, a verdict only when the two sets don't overlap, and a warning when prod changed between or during runs |
| `node floo-ci/lab.mjs telemetry RUN [--exec ~/floo]` | each bench's exact window and floo's prod-side reader for it (`scripts/ops/sandbox-timings.py`: API create timings, per-boot phases, per-host pressure). `--exec` runs it; it needs gcloud with log read on floo-prod |
| `node floo-ci/lab.mjs baseline RUN...` | updates `baseline.json`, the current best-known score per bench, which every readout fills missing benches from |

The readout works from job logs, not artifacts, so it runs from a cloud session too.

## The weights (ComputeSDK's, not ours)

ComputeSDK's composite (`SANDBOX_BENCH_GROUPS` and `aggregateWeek` in
`benchmarks/stealth/composite/provider-weekly-composite.ts`, computesdk/benchmarks master as of 2026-12-18) is five
equal groups. Each day, a group is the mean of the benches that **ran that day**: a bench that ran without a floo row
scores 0, and a bench that didn't run is left out. The weekly rating is the mean of the daily ones.

Two benches in the composite have no schedule today, so they count for nobody: `burst-1k` (its cron is commented
out, "Parked until release") and `tmp-filesystem` (no workflow in the repo). `lab.mjs` leaves them out (`PARKED`).
When either gets a schedule, it counts from that day, and floo scores 0 on it unless it passes. So check
`.computesdk/workflows/` upstream now and then.

| group | benches that run | rating pts per bench pt | 100 ms is worth |
|---|---|---|---|
| startup | tti-burst100 (09:00 UTC daily), oci-tti | 0.10 | burst: ~0.1 pts; OCI: ~0.17 pts |
| compute | cpu, cpu-burst, dax, ci-capabilities | 0.05 | |
| filesystem | fs-api, fs-io, rootfs, volumes | 0.05 | |
| state | snapshot, snapshot-fanout, filesystem-snapshot, fidelity, pause-resume | 0.04 | fidelity destroy: ~0.1 pts |
| reliability | soak, burst-survival, os-capabilities | 0.067 | |

## Rules for a run that counts

1. **Official conditions.** ComputeSDK runs the submission package (`@computesdk/floo` on floo-sandbox ^0.7) with no
   warm pool host. For startup benches use the pkg-suite line (`claude/project-thread-72uh5z` or later) with `warm=0`.
   A number from main's fork adapter or a warmed host is a reading about that setup, not about the rating.
2. **One change at a time.** A and B differ in one thing: a branch of the bench repo, one input, or one prod release.
3. **Repeat and interleave.** Burst TTI swung from 49.7 to 78.5 across today's runs. Run each side at least 3 times
   (`--repeat 3`), alternating A and B when the variant is a bench-side change, and call a result only when the sets
   don't overlap. One run a side is a reading.
4. **Check prod.** Every readout names the prod release that served each bench and flags a release during it.
   A confounded run is rerun, not argued about. A prod change between A and B makes the comparison A-on-X vs B-on-Y.
5. **Read prod's side for anything that moved.** `telemetry RUN` gives the windows; the boot phases, room-lock waits
   and per-host pressure say *why* a number moved. Put the one or two lines that explain it in the log.
6. **Log it, win or lose.** Add a row to `LOG.md` with the runs, the Δ rating points and the verdict. Dead ends save
   the next person a day.

## Turning telemetry into the next experiment

Rank waste by rating points, not milliseconds: `Δ ms × (pts per 100 ms)` from the table above, times the fraction of
the waste a fix can remove. The readout's waterfall gives the client side (lookups, create queueing, first `run`
waiting for a machine, output). `telemetry` gives the host side (boot phases, room lock, host pressure). The biggest
row that someone can change without added infra cost, without benchmark detection, and that every customer gets,
is the next experiment.
