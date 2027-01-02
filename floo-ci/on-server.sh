#!/bin/bash
# One of ComputeSDK's benches against a floo test server, for floo-server.yml.
#
#   on-server.sh tests           the names, as a JSON list
#   on-server.sh connect         reads the secret BENCH_SERVER ({"ip", "key", "ca"}) and sets this
#                                machine up to reach the server by its two names
#   on-server.sh run NAME OUT    runs one bench in the current folder, a built checkout of
#                                computesdk/benchmarks with floo-ci/ in it, and scores it into OUT
#
# The server holds test sandboxes alone, and its key goes with it. Its names end in .test, which
# no DNS serves, so nothing here can reach a live floo by mistake.
set -euo pipefail
S=benchmarks/stealth/sandbox
# name | file | arguments | minutes at most | settings. As ComputeSDK's own workflows give them.
# Left out: volumes, which the test server has none of, and the burst of 1,000, which it has no
# room for. soak runs only when it is named.
tests() {
  cat <<E
tti-burst100|benchmarks/sandbox/tti.bench.ts|--iterations 100 --concurrency 100|25|
oci-tti|$S/oci-tti.bench.ts|--iterations 5|40|
dax|benchmarks/sandbox/dax.bench.ts||60|
cpu|$S/cpu.bench.ts|--iterations 3|80|
cpu-burst|$S/sandbox-cpu-burst.bench.ts|--iterations 5|40|
ci-capabilities|$S/sandbox-ci-capabilities.bench.ts||60|
snapshot|$S/sandbox-snapshot.bench.ts|--iterations 3|50|BENCH_DOWNTIME_MS=60000
snapshot-fanout|$S/sandbox-snapshot-fanout.bench.ts|--iterations 3|50|BENCH_FANOUT_COUNT=5
fidelity|$S/sandbox-fidelity.bench.ts|--iterations 3|50|BENCH_DOWNTIME_MS=60000
pause-resume|$S/sandbox-pause-resume.bench.ts|--iterations 3|50|BENCH_PAUSE_WAIT_MS=0
filesystem-snapshot|$S/filesystem-snapshot.bench.ts|--iterations 3|50|BENCH_DOWNTIME_MS=60000
fs-api|$S/sandbox-fs-api.bench.ts||60|
fs-io|$S/sandbox-fs-io.bench.ts|--iterations 3|60|
rootfs|$S/rootfs.bench.ts|--iterations 2|50|
burst-survival|$S/sandbox-burst-survival.bench.ts|--iterations 3|40|BURST_COUNT=5 IDLE_MS=60000
os-capabilities|$S/os-capabilities.bench.ts|--iterations 3|25|
soak|$S/sandbox-soak.bench.ts|--iterations 1|320|SOAK_SHIFT_MS=18000000 SOAK_EPOCH_MS=86400000 SOAK_CHECK_INTERVAL_MS=60000
E
}
API=https://api.bench.test
case ${1:-} in
  tests) tests | cut -d'|' -f1 | jq -Rnc '[inputs]' ;;
  connect)
    [ -n "${BENCH_SERVER:-}" ] || { echo "::error::The secret BENCH_SERVER is not set: no server to run on"; exit 1; }
    ip=$(jq -re .ip <<< "$BENCH_SERVER"); key=$(jq -re .key <<< "$BENCH_SERVER")
    echo "::add-mask::$ip"; echo "::add-mask::$key"
    ca=${RUNNER_TEMP:-/tmp}/bench-ca.pem
    jq -re .ca <<< "$BENCH_SERVER" > "$ca"
    echo "$ip api.bench.test sandbox.bench.test" | sudo tee -a /etc/hosts > /dev/null
    { echo "FLOO_API_KEY=$key"; echo "FLOO_API_URL=$API"; echo "NODE_EXTRA_CA_CERTS=$ca"; echo "BENCH_IP=$ip"; } >> "$GITHUB_ENV"
    # Any answer from the server's own certificate will do: a GET has none to give but 404.
    said=$(curl -sS --max-time 20 --cacert "$ca" -o /dev/null -w '%{http_code}' "$API/") || { echo "::error::The server does not answer: is its door open?"; exit 1; }
    echo "the server answers ($said)"
    ;;
  run)
    name=$2 out=$3
    [ "${FLOO_API_URL:-}" = "$API" ] || { echo "::error::connect first"; exit 1; }
    IFS='|' read -r _ file args minutes settings < <(tests | grep "^$name|") || { echo "::error::no bench is named $name"; exit 1; }
    mkdir -p "$out"
    log=$out/$name.log
    status=0
    # shellcheck disable=SC2086 # each is several words
    env $settings timeout "${minutes}m" npx tsx packages/benchsdk-runner/dist/bin.js run "$file" \
      --provider floo --no-ingest $args < /dev/null > "$log" 2>&1 || status=$?
    echo "exit=$status" >> "$log"
    # The log is uploaded, where nothing is masked.
    sed -i "s/${BENCH_IP//./\\.}/SERVER/g; s/$FLOO_API_KEY/KEY/g" "$log"
    tail -n 40 "$log" | cut -c1-1500
    npx tsx floo-ci/score.mts "$file" "$log" < /dev/null > "$out/$name.jsonl"
    [ -s "$out/$name.jsonl" ] || { echo "::error::$name has no score: see its log"; exit 1; }
    cut -c1-300 "$out/$name.jsonl"
    ;;
  *) sed -n '2,12p' "$0"; exit 1 ;;
esac
