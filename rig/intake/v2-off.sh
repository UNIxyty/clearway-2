#!/usr/bin/env bash
# Any intake suite with Flight Intake v2's Leon writes OFF, as production runs: the rig's agent restarted without the
# flag, the suite, then the agent back as it was (whatever the result).   bash rig/intake/v2-off.sh rig/intake/<suite>.mjs
cd "$(dirname "$0")/../.." || exit 1
back() { sh rig/manifest/start.sh > /dev/null 2>&1 < /dev/null; }
trap back EXIT
RIG_INTAKE_V2=off sh rig/manifest/start.sh > /dev/null 2>&1 < /dev/null
for _ in $(seq 30); do curl -s -m 2 http://127.0.0.1:5175/api/health > /dev/null && break; sleep 1; done
node --env-file=.env.rig "$@"
