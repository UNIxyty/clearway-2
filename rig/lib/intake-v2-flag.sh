#!/bin/sh
# The rig's agents run with Flight Intake v2's Leon writes ON (2026-12-16, after the sandbox proof), so a full run covers
# them against the MOCK Leon. Prints the assignment for an agent's environment, or nothing:
#   - only when the env file's Leon is a loopback address (the mock, rig/intake/mock-leon.mjs): never a real one;
#   - RIG_INTAKE_V2=off leaves it out, to prove the send as it is in production (rig/intake/v2-page-check.mjs, both ways).
# The rig only: production's compose file and the .env examples never set INTAKE_V2_LEON_WRITES.
#   env -i … $(sh rig/lib/intake-v2-flag.sh .env.rig) node --env-file=.env.rig server.mjs
[ "${RIG_INTAKE_V2:-on}" = "off" ] && exit 0
grep -Eq '^LEON_API_BASE=http://(127\.0\.0\.1|localhost):[0-9]+/?$' "${1:?env file}" && echo "INTAKE_V2_LEON_WRITES=true"
exit 0
