# Experiment log

Newest first. Rating points use ComputeSDK's weights (README). Runs link to this repo's Actions.
Verdicts: **kept** (ship / keep it), **dropped**, **reading** (one run a side or confounded: rerun before acting).

## Current standing (baseline.json, 2026-12-18 23:00Z)

**71.8 under ComputeSDK's rules** with burst-1k and tmp-filesystem at 0, because floo has no score for either.
`rating.mjs`'s way (missing benches left out) says 79.2 for the same scores. The two are worth 6.7 and 4.0
rating points at a perfect score; at modest scores (60 and 65) the rating would be 78.4.

| group | benches (score, run) |
|---|---|
| startup | tti-burst100 49.7 (50364241219, cold, submission pkg; stale, see E5), oci-tti 92.6 (50399329454), burst-1k **none** |
| compute | cpu 43.6, cpu-burst 64.1, dax 63.7 (50399329454), ci-capabilities 100 |
| filesystem | fs-api 70.7, fs-io 64.7, rootfs 55.7, volumes 67.7, tmp-filesystem **none (no bench in our suite or in the public repo)** |
| state | snapshot 95.4, snapshot-fanout 93.5, filesystem-snapshot 93.9, fidelity 90.3, pause-resume 95.9 (50365097901) |
| reliability | soak 100 (50115151374), burst-survival 97.5, os-capabilities 97.6 (50399329454) |

## Queue (next experiments, ranked by rating points at stake)

| # | Question | Pts at stake | How |
|---|---|---|---|
| Q1 | What does floo score on burst-1k? It has never completed in our CI. | up to 6.7 | `dispatch <pkg-suite branch> benches=burst-1k warm=0`: 1,000 sandboxes on prod, so it needs a go-ahead first |
| Q2 | What is `sandbox-tmp-filesystem-daily` and can floo run it? | up to 4.0 | not in the public benchmarks repo; ask ComputeSDK or find it in their platform |
| Q3 | Burst TTI under official conditions on today's prod (d2f2708b4): 1 of 3 runs done (E6) | re-baseline | `dispatch claude/project-thread-72uh5z benches=tti-burst100 warm=0 --repeat 2` more |
| Q4 | Burst variance: same code scored 49.7–78.5 today. How much is host state (pool host up or not) vs prod releases? | decides how many repeats a call needs | 3 cold + 3 warm on one prod release, then `telemetry` on the slowest and fastest |

## Log

| id | when (UTC) | question | A | B | result | Δ rating | verdict |
|---|---|---|---|---|---|---|---|
| E6 | 12-18 22:52 | Burst TTI, official conditions (submission pkg, cold, `warm=0`) on prod d2f2708b4 | 50364241219 (prod ee1fa434f): p50 5.02 s, 49.7 | 50405303419: p50 1.35 s / p95 1.55 / p99 1.58, 100/100 | 85.7. Waterfall: one serial app lookup 127 ms (image check gone), create 387/622 ms client-timed, door connection 371/664 ms, first `run` waits 243/506 ms for a machine, output 84/422 ms | +2.4 | **reading** (1 run; prod changed between A and B): repeat 2 more before rebaselining |
| E5 | 12-18 18:25–22:31 | How stable is burst TTI run to run? | | 11 burst runs across 6 branches | p50 1.96–5.02 s, score 49.7–78.5. Main @27b6290 (fork adapter, vendored 0.7.2) gave 78.0 (50387715104) and 78.5 (50401089857) on two prod releases. kcssa6 gave 77.5 (50401692478) then 61.0 (50402164700) three minutes later; the second ran during the d2f2708b4 release, which the lab now flags | n/a | **reading**: one burst run decides nothing; repeat ≥3 and check prod |
| E4 | 12-18 18:52 | Does reusing the sandbox handle (no `session` call on destroy/snapshot, patch 4/4) help the state tests? | 05:04Z scores | 50365097901 | fidelity 89.4→90.3, snapshot 93.5→95.4, pause-resume 95.1→95.9; destroy 212→118 ms (fidelity) | +0.15 | **kept**; upstream computesdk#1501 needs the same commit |
| E3 | 12-18 18:25–18:49 | Is our CI number the official number? | 0.6.1 fork adapter, pool host up: 50360068569 | submission pkg on npm 0.7.1, cold: 50364241219 | burst p50 2.90 s (69.6) vs 5.02 s (49.7). Waterfall on B: create 0.87/1.93 s p50/p95 client-timed, first `run` waits 1.87/2.26 s for a machine, 0.4 s of serial app+image lookups first | −1.3 | **kept as a rule**: startup benches are measured on the submission build with `warm=0` |
| E2 | 12-18 ~16:50 | Rust machine (6248/6284) on prod | burst before: p50 4.77 s, 45.3 | after: p50 2.86 s, 69.9 (100/100) | from plan-to-90 (16:53Z); measured on the fork adapter, so it overstates the official gain | +1.6 (platform weights) | **kept** |
| E1 | 12-18 05:04 | Full suite on the submission build | | 50229414879 | 17 benches; OCI 60 from one 48 s cold image build (fixed by 6281, OCI now 92.6) | baseline | **kept** as the base of baseline.json |
