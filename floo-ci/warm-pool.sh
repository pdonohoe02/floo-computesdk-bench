#!/usr/bin/env bash
# Warm one floo pool host before a run that has a burst bench, so the burst's first creates
# are not timed against a cold host's boot. Warming per run, not a standby host: about $0.35 a
# run (the boot, the window and the host's retirement), only for runs that burst.
#
# Usage: warm-pool.sh <benches> [minutes]
#   benches  the run's comma list, or 'all'. Only a list with a burst bench warms a host.
#   minutes  how long floo keeps the host (default 30), then it retires as usual.
#
# Needs FLOO_STAFF_KEY, a floo platform-admin key (it expires every 30 days); without it the
# run goes on cold. A warm window floo already has (a launch window, say) is left alone: a
# new one would replace it, and could shrink it.
set -euo pipefail
benches="${1// /}" minutes="${2:-30}"
case ",$benches," in
  *,all,* | *burst*) ;;
  *) echo "no burst bench in '$benches': no warm host"; exit 0 ;;
esac
if [ -z "${FLOO_STAFF_KEY:-}" ]; then
  echo "::warning::FLOO_STAFF_KEY is not set: the run goes on without a warm pool host"
  exit 0
fi
pool="${FLOO_API_URL:-https://api.getfloo.com}/v1/admin/sandbox-pool"
ask() { curl -fsS -H "Authorization: Bearer $FLOO_STAFF_KEY" "$@"; }

status=$(ask "$pool")
if [ "$(jq -r .seconds_left <<<"$status")" -gt 0 ]; then
  echo "floo already holds a warm window ($(jq -c '{minimum, seconds_left, ready}' <<<"$status")): left as it is"
  exit 0
fi
ask -X POST "$pool?hosts=1&minutes=$minutes" | jq -c '{minimum, seconds_left, ceiling, ready}'
# A new host boots in a few minutes; the run waits for one to take starts, at most 8 minutes.
for _ in $(seq 48); do
  if [ "$(ask "$pool" | jq -r .ready)" -ge 1 ]; then
    echo "a pool host takes starts"
    exit 0
  fi
  sleep 10
done
echo "::warning::no pool host took starts within 8 minutes: the run goes on"
