#!/usr/bin/env bash
# Run a command between a snapshot of the app's agents and a look at those it made (scripts/run-agents.mjs `seen`, never a
# delete: the server goes with its data, ticket 322), as test.sh ends: a property suite's server in npm run test:parallel
# (scripts/parallel.mjs) ends with its own look so.
#   bash scripts/seen.sh <command> [args...]
# On a server with the ordering copy (SHEM_GOLEM_ORDERING_APP, scripts/golem-server.mjs --ordering), the copy's agents
# are looked at: from its directory, whose golem.yaml is its app's, its component named (SHEM_GOLEM_COMPONENTS).
# Exits with the command's code, or 1 if the look failed.
# Each look is judged by its progress, a line per page answered, under test.sh's hang guard (scripts/progress.mjs), not
# by a bound on a page (ticket 490).
set -uo pipefail
cd "$(dirname "$0")/.."
here=$(pwd -P)
app=$here
guard=$(sed -n 's/^HANG_GUARD=//p' "$here/test.sh")
[[ $guard =~ ^[0-9]+$ ]] || { echo "not ok - run-agents-seen: test.sh's HANG_GUARD could not be read"; exit 1; }
if [[ -n ${SHEM_GOLEM_ORDERING_APP:-} ]]; then app=$(dirname "$SHEM_GOLEM_ORDERING_APP"); export SHEM_GOLEM_COMPONENTS=shemgolem108:effect-main; fi
before="$app/golem-temp/agents-before-seen.json"
mkdir -p "$app/golem-temp"
agents() { (cd "$app" && node "$here/scripts/progress.mjs" "run-agents-$1" "$guard" -- node scripts/run-agents.mjs "$@"); }
if ! out=$(agents snapshot "$before"); then echo "not ok - run-agents-seen: no snapshot of the agents before the run: ${out#\# }"; exit 1; fi
"$@"
s=$?
if out=$(agents seen "$before"); then echo "ok - run-agents-seen: ${out#\# }"
else echo "not ok - run-agents-seen: ${out#\# }"; s=1; fi
exit $s
