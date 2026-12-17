#!/usr/bin/env bash
# The request page with Flight Intake v2's Leon writes OFF, as production runs it until ops have watched one real request:
# the rig's agent restarted without the flag, the same suite, then the agent back as it was (whatever the result).
#   bash rig/intake/v2-page-off.sh
cd "$(dirname "$0")/../.." || exit 1
back() { sh rig/manifest/start.sh > /dev/null 2>&1 < /dev/null; }
trap back EXIT
RIG_INTAKE_V2=off sh rig/manifest/start.sh > /dev/null 2>&1 < /dev/null
for _ in $(seq 30); do curl -s -m 2 http://127.0.0.1:5175/api/health > /dev/null && break; sleep 1; done
RIG_V2_EXPECT=off node --env-file=.env.rig rig/intake/v2-page-check.mjs
