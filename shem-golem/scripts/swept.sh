#!/usr/bin/env bash
# Run a command between a snapshot of the app's agents and a sweep of those it made (scripts/run-agents.mjs), as test.sh
# ends: a property suite's server in npm run test:parallel (scripts/parallel.mjs) ends with its own sweep so.
#   bash scripts/swept.sh <command> [args...]
# On a server with the ordering copy (SHEM_GOLEM_ORDERING_APP, scripts/golem-server.mjs --ordering), the copy's agents
# are swept: from its directory, whose golem.yaml is its app's, its component named (SHEM_GOLEM_COMPONENTS).
# Exits with the command's code, or 1 if the sweep failed.
set -uo pipefail
cd "$(dirname "$0")/.."
app=$(pwd -P)
if [[ -n ${SHEM_GOLEM_ORDERING_APP:-} ]]; then app=$(dirname "$SHEM_GOLEM_ORDERING_APP"); export SHEM_GOLEM_COMPONENTS=shemgolem108:effect-main; fi
before="$app/golem-temp/agents-before-swept.json"
mkdir -p "$app/golem-temp"
agents() { (cd "$app" && node scripts/run-agents.mjs "$@"); }
if ! out=$(agents snapshot "$before"); then echo "not ok - run-agents-deleted: no snapshot of the agents before the run: ${out#\# }"; exit 1; fi
"$@"
s=$?
if out=$(agents sweep "$before"); then echo "ok - run-agents-deleted: ${out#\# }"
else echo "not ok - run-agents-deleted: ${out#\# }"; s=1; fi
exit $s
