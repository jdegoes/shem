#!/usr/bin/env bash
# End-to-end test of Shem on Golem: build, deploy to a Golem server, and
# check each mapping (actor state, function workers, actor-to-actor
# triggers, scheduled timers). Run it with `npm test`, which starts a fresh
# throwaway server of its own for it and stops it at the end
# (scripts/golem-server.mjs), never the main local server.
#
# SHEM_GOLEM_PARTS, a comma-separated list, runs only those parts of it, each check in the order below (unset: all, as
# npm test runs it); npm run test:parallel (scripts/parallel.mjs) runs each server's share so. The parts: setup (the
# Shem copy refreshed, cards, typecheck, names: no server needed), old (the earlier revision's agents, made and checked),
# shared (the checks that can share a server), held-bound, throughput, latency (leases, timer-prompt and
# interrupt-prompt, whose bounds are for a server running nothing else), watch-held, deploy (deploy-check, then
# `shem deploy golem`'s), guard
# (handover-prompt, then move-guard: they need only two deployments of their own, loaded, not deploy-check's, so the
# two parts run on two servers in npm run test:parallel), deploys (ticket 13: deploys of other versions of its actors,
# built and deployed in turn, then v1 again). Without the old part, the current app is deployed already (scripts/golem-server.mjs --prebuilt); with
# SHEM_GOLEM_OLD_APP, the old part deploys the earlier revision from that directory, built there already, and this
# directory holds the current build.
set -euo pipefail
ALL=setup,old,shared,held-bound,throughput,latency,watch-held,deploy,guard,deploys
parts=",${SHEM_GOLEM_PARTS:-$ALL},"
for p in ${parts//,/ }; do [[ ",$ALL," == *",$p,"* ]] || { echo "not ok - SHEM_GOLEM_PARTS: no part $p (the parts: $ALL)"; exit 2; }; done
part() { [[ $parts == *",$1,"* ]]; }
cd "$(dirname "$0")"
D=$(pwd -P)
# Each check runs under a progress deadline (scripts/progress.mjs): one that prints no ok, not ok or # line for that
# many minutes, about three times its longest silence in passing runs and two at least (said at the end, "longest
# silences"; measured 2026-12-14: held-bound 96 s, deploy-check 74 s, watch-held 48 s, throughput and old-agents
# check 41 s, the rest 34 s or less), is stopped and fails as hung, with its last lines and the server's;
# scripts/golem-server.mjs keeps one for the whole run.
checked() { local name=$1 minutes=$2; shift 2; node scripts/progress.mjs "$name" "$minutes" -- "$@"; }
if part setup; then
  # Shem is copied at install time (install-links): refresh the copy first, under code/shem's lock (npm run reinstall,
  # code/shem/test/lock.mjs), which fails loudly while code/shem is being built or has no dist/
  if ! npm run --silent reinstall >/dev/null; then echo "not ok - reinstall: Shem not copied (said above)"; exit 1; fi
  # (that lock, checked: a reinstall or an ordering copy's build during a build of Shem, or of a Shem without dist/, fails
  # loudly and copies nothing)
  node scripts/lock-check.mjs
  # Permission cards are generated from the implementations: golem.yaml must carry the current ones.
  if ! diff <(npm run cards --silent) <(sed -n '/^agents:/,$p' golem.yaml) >/dev/null; then echo "not ok - cards: run npm run cards and update golem.yaml"; exit 1; fi
  echo "ok - cards current"
  # golem build bundles without type checking: check both components first
  node_modules/.bin/tsc -p . --noEmit && node_modules/.bin/tsc -p other --noEmit
  echo "ok - typecheck"
  # host's Golem names, checked outside Golem (the SDK stubbed): names Golem takes for one (kebab-case) or for a helper
  # agent's are refused when host runs, and a long key maps to a hash (adversarial pass 83)
  ../shem-cloudflare/node_modules/.bin/esbuild scripts/names-check.ts --bundle --platform=node --format=esm --alias:@golemcloud/effect-golem=./scripts/sdk-stub.mjs --outfile=golem-temp/names-check.mjs --log-level=warning
  node golem-temp/names-check.mjs
  # the sweep's reader of oplog databases (scripts/oplog-read.mjs), on databases made as Golem leaves them: one just
  # made, with no table yet, holds no agent
  node scripts/oplog-read-check.mjs
  # nothing awaits the creator, and it deletes nothing (G30, G32, G38): read from the source, with its mutants
  node scripts/creator-gate.mjs
  # the router answers no inspection route before its gate (decision 496, tickets 65 to 69): read from the source, with
  # a mutant per route class (the gate itself, inspectionGate, is the core's: its test/inspection-gate.ts)
  node scripts/inspection-gate.mjs
  # `shem --provider golem-local`'s checks before anything starts (ticket 57; local.mjs): no golem CLI, a
  # --golem-server not answering, the note that nothing is kept
  node scripts/cli-local.mjs
  # shem-golem's deploy library (`shem-golem/deploy`, deploy.mjs; ticket 76) with a stand-in golem and REST API: its
  # typed result, exit 3 for an application that did not start or a server not reached, and the wrappers over it
  node scripts/deploy-lib.mjs
  # `shem init --provider golem` (ticket 59): the template installed, built and tested, answering on memory
  node scripts/cli-init.mjs
fi
[[ $parts == ",setup," ]] && exit 0
# (on the throwaway server npm test starts, scripts/golem-server.mjs: its HTTP API's base)
H="${SHEM_GOLEM_HTTP:?run through npm test, which starts a Golem server of its own (scripts/golem-server.mjs)}"
run=$(date +%s)
# agents of an earlier revision (the provider before tickets 20 and 26, scripts/old-revision): deploy it, make agents
# on it (some hung, as they hung then), then build the current code, start a long call through the old router, deploy,
# and move that call's actor at once; scripts/old-agents.mjs checks them at the end
# (with its permission cards, 5f4810b's: the current ones without what tickets 20, 24 and 26 added, self-view, an
# inbox's `finish`, the reaper's `reap`, the settler's `settle` and the waker's `wake`, and the pool inboxes' `finishCall`
# and `pushCall`, and the inboxes' `pushAll`, `pushCallAll` and `waitRoom`, the stream bound's: scripts/old-revision/apply.sh)
cp src/shem-golem.ts golem-temp/current-provider.ts && cp src/main.ts golem-temp/current-main.ts && cp golem.yaml golem-temp/current-golem.yaml
# the agents this run makes are deleted at its end (scripts/run-agents.mjs; on an early exit too): Golem keeps each,
# and an idle one in memory for hours, so runs that left theirs filled the server's memory
node scripts/run-agents.mjs snapshot "$D/golem-temp/agents-before.json"
swept=0
# (on an early exit the sweep's outcome is shown, and a failed sweep fails the run too)
# (not after a signal: golem-server.mjs stops this, then its server, whose data it deletes, so a sweep deletes nothing
# that would stay, and one after a deploy cut short failed for pool agents that deploy never made, 2026-12-14)
signalled=""
for sig in TERM INT HUP; do trap "signalled=$sig; exit 130" $sig; done
early_sweep() {
  local s=$? out
  cp "$D/golem-temp/current-provider.ts" "$D/src/shem-golem.ts"; cp "$D/golem-temp/current-main.ts" "$D/src/main.ts"; cp "$D/golem-temp/current-golem.yaml" "$D/golem.yaml"
  [[ $swept == 1 ]] && exit $s
  if [[ -n $signalled ]]; then echo "# test.sh: stopped (SIG$signalled): no sweep, the server and its data go with the stop"; exit $s; fi
  if out=$(node "$D/scripts/run-agents.mjs" sweep "$D/golem-temp/agents-before.json"); then echo "ok - run-agents-deleted (after an early exit): ${out#\# }"
  else echo "not ok - run-agents-deleted (after an early exit): ${out#\# }"; (( s != 0 )) || s=1; fi
  exit $s
}
trap early_sweep EXIT
old_phase() { # run, create mode: sets oldmade
  # (deployed with its code loaded, so that making the old agents does not wait for the load: see README, Deploy)
  if [[ -n ${SHEM_GOLEM_OLD_APP:-} ]]; then
    # (built already there, by scripts/parallel.mjs: deployed from there, to this server, its ports copied)
    cp golem-server-ports.yaml "$SHEM_GOLEM_OLD_APP/" && (cd "$SHEM_GOLEM_OLD_APP" && node scripts/deploy.mjs -L >/dev/null)
  else
    bash scripts/old-revision/apply.sh golem-temp/current-golem.yaml
    golem build --force-build -Y >/dev/null && node scripts/deploy.mjs -L >/dev/null
    cp golem-temp/current-provider.ts src/shem-golem.ts && cp golem-temp/current-main.ts src/main.ts && cp golem-temp/current-golem.yaml golem.yaml
  fi
  oldmade=$(node scripts/old-agents.mjs "$2" "$1" 2>&1) || true
  old=$(node scripts/deployment.mjs)
  # the Shem copy changes without the components' sources changing (with SHEM_GOLEM_OLD_APP, this directory's build is
  # the current code's: never rewritten)
  [[ -n ${SHEM_GOLEM_OLD_APP:-} ]] || golem build --force-build -Y >/dev/null
  # the current code deployed and loaded first (its first load can take minutes, longer than a router's call: see
  # README, Deploy), then traffic rolled back to the old deployment, whose code is loaded too, for the old router's
  # call, and forward again once that call is in its actor's agent, sent by the old router (old-agents.mjs long-seen
  # watches the agent's oplog for it, at most 60 s; old-router-end-after-move fails if it was not seen): rolling back or
  # forward re-activates those revisions, loads nothing, and takes well under a second, so the move comes within the call
  # (the old agents left on their revision, --skip-agent-updates: what is checked is the router's move of them)
  node scripts/deploy.mjs -L --skip-agent-updates >/dev/null
  new=$(node scripts/deployment.mjs)
  golem deploy --revision "$old" -Y -L >/dev/null
  node scripts/old-agents.mjs long "$1" >/dev/null 2>&1 &
  node scripts/old-agents.mjs long-seen "$1" >/dev/null 2>&1 || true
  golem deploy --revision "$new" -Y -L >/dev/null
  node scripts/old-agents.mjs move-long "$1" >/dev/null 2>&1 || true
}
part old && { old_phase "$run" create; echo "# the earlier revision's phase done (its deploys over)"; }
fail=0
# (the components' ids, for the checks that read agents through Golem's REST API)
comp=$(golem component get shemgolem:effect-main --format json 2>/dev/null | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).componentId))') || true
other=$(golem component get shemgolem:effect-other --format json 2>/dev/null | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).componentId))') || true
check() { # name, expected, actor, key, method, argument[, waiter type]
  local name=$1 expected=$2 waiter=${7:-ShemCall}
  local out
  out=$(golem agent invoke -L "$waiter(\"$run-$name\")" invoke "$3" "$4" "$5" "$6" 2>&1 | tail -1) || true   # a failed invoke is reported, not fatal
  if [[ "$out" == *"$expected"* ]]; then echo "ok - $name"; else echo "not ok - $name: $out"; fail=1; fi
}
if part shared; then
key="arg:{\"start\":$run}"
check counter-1 "\\\"value\\\":$((run + 1))" counter "$key" next ''
check counter-2 "\\\"value\\\":$((run + 2))" counter "$key" next ''         # state persists in the agent
# a wire the actor cannot handle is a defect, not the end of the actor: it keeps its state and callers
golem agent invoke -L "ShemCounter(\"${key//\"/\\\"}\")" deliver '"not json"' >/dev/null 2>&1 || true
check bad-wire "\\\"value\\\":$((run + 3))" counter "$key" next ''
check function "tea: 300" desk 'arg:' quote '{"item":"tea","waitMillis":10000}' # a function worker agent
check function-timeout "timed out" desk 'arg:' quote '{"item":"tea","waitMillis":1}' # its timeout, when it ends first
check actor-to-actor "_tag\\\":\\\"Success" front 'arg:' bump ''        # triggers between agents
check timer "rang" alarm 'arg:' ring '{"millis":500}'                     # a scheduled delivery
# a timeout lost (its sleep interrupted, no call to cancel) leaves the actor working (decision 235)
check racer-1 "won" racer "arg:{\"run\":$run}" race ''
check racer-2 "won" racer "arg:{\"run\":$run}" race ''
# two sleeps of one time end in the order set, each time (decision 235)
for i in 1 2 3; do check "pairtwo-$i" "ab" pairtwo "arg:{\"run\":$((run * 10 + i))}" order ''; done
# a linked creation removed in its opening turn, or whose opening crashed, sends nothing: the actor keeps working (decision 236)
check maker-go "done" pmaker "arg:{\"run\":$run}" go ''
check maker-alive "\\\"value\\\":1" pmaker "arg:{\"run\":$run}" count ''
check crash-go "Interrupt" pcrash "arg:{\"run\":$run}" go ''
check crash-alive "\\\"value\\\":1" pcrash "arg:{\"run\":$run}" count ''
# sleeps of 1001, 1000, 1000 ms set in one turn end by due time, then the order set (decision 236)
for i in 1 2; do check "trio-$i" "bcL" ptrio "arg:{\"run\":$((run * 10 + i))}" order ''; done
# a fractional sleep ends, and its agent goes on; a negative spend is a defect, not over budget (decision 243)
check timer-frac "rang" alarmrun "arg:{\"run\":$run}" ring '{"millis":500.5}'
check timer-frac-after "rang" alarmrun "arg:{\"run\":$run}" ring '{"millis":200}'
check budget-negative "interrupted" meter 'arg:' charge '{"amount":-1}'
# 300 timers tied in one turn, due before a timer set in an earlier turn, all end first (decision 244)
check xorder "x and 300 ties ended" xorder "arg:{\"run\":$run}" order '{"n":300,"x":2150,"t":2000}'
# a call to the actor's own method, and a forged timer wire, leave the agent working (decision 245)
check selfcall "\\\"value\\\":7" selfy "arg:{\"run\":$run}" go ''
k2="arg:{\"start\":$((run + 50))}"
golem agent invoke -L "ShemCounter(\"${k2//\"/\\\"}\")" deliver '"{\"t\":\"~later\",\"at\":1e300,\"wire\":\"x\"}"' >/dev/null 2>&1 || true
check forged-later "\\\"value\\\":$((run + 51))" counter "$k2" next ''
# an actor driving itself leaves room for other callers: a stop sent meanwhile lands before its cap (decision 246)
sk="arg:{\"cap\":150000,\"run\":$run}"
check spin-kick "Success" spin "$sk" kick ''
check spin-stop "Success" spin "$sk" stop ''
c=$(golem agent invoke -L "ShemCall(\"$run-spin-count\")" invoke spin "$sk" count '' 2>&1 | tail -1)
if [[ "$c" =~ value\\\":([0-9]+) ]] && (( ${BASH_REMATCH[1]} < 150000 )); then echo "ok - spin-stop-lands"; else echo "not ok - spin-stop-lands: $c"; fail=1; fi
check over-budget "over budget" meter 'arg:' charge '{"amount":1000}'      # a Golem quota rejects
check budget "charged 1" meter 'arg:' charge '{"amount":1}'                # within the quota
check cross-component "\\\"value\\\":$((run + 8))" relay "arg:{\"run\":$run}" bump "{\"start\":$((run + 7))}" ShemOtherCall # actors across components
check receives "HI THERE" shouter 'arg:' shout '{"words":["hi","there"]}'   # a function receives while it runs
check stream "elements\\\":[1,2,3]" ticker 'arg:' count '{"to":3}'          # elements to an external caller
# live: the waiter's `stream` method emits each element as it arrives, then the exit
live=$(golem agent invoke -L "ShemCall(\"$run-live\")" stream ticker 'arg:' count '{"to":3}' 2>&1) || true
if [[ "$live" == *'{\"element\":1}'*'{\"element\":3}'*'\"value\":\"done\"'* ]]; then echo "ok - live-stream"; else echo "not ok - live-stream: $live"; fail=1; fi
# a harness on Golem: its model steps are streaming function calls in worker agents
h=$(golem agent invoke -L "ShemCall(\"$run-harness\")" stream harness "arg:{\"instructions\":\"Echo $run.\",\"workspace\":null}" prompt '{"text":"hi"}' 2>&1) || true
if [[ "$h" == *'heard: 1'*'\"_tag\":\"Success\"'* ]]; then echo "ok - harness"; else echo "not ok - harness: $h"; fail=1; fi
# a harness with a workspace: Workspace.files keeps the files in the workspace agent's state
ws="arg:{\"name\":\"w$run\"}"
sk="arg:{\"instructions\":\"Scribe.\",\"workspace\":{\"actor\":\"workspace\",\"key\":\"arg:{\\\"name\\\":\\\"w$run\\\"}\"}}"
n=$(golem agent invoke -L "ShemCall(\"$run-scribe\")" stream scribe "$sk" prompt '{"text":"Note it."}' 2>&1) || true
if [[ "$n" == *'noted'* ]]; then echo "ok - scribe"; else echo "not ok - scribe: $n"; fail=1; fi
check workspace "from the scribe" workspace "$ws" read '{"path":"note.md"}'
# Effect code outside Golem, with Shem's client API over the ShemHttp router (Http.provider)
hc=$(checked http-client 2 node scripts/http-client.mjs $((run + 20)) 2>&1) || true
if [[ "$hc" == *"\"next\":$((run + 21))"*'"ticks":[1,2]'* ]]; then echo "ok - http-client"; else echo "not ok - http-client: $hc"; fail=1; fi
# the router answers as Http.handler does: 405, 404 for Object's names, 400 for an argument where none is taken
st() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
codes="$(st -X GET "$H/shem/counter/arg%3A%7B%22start%22%3A1%7D/next") $(st -X POST "$H/shem/counter/arg%3A%7B%22start%22%3A1%7D/constructor") $(st -X POST -d 5 "$H/shem/counter/arg%3A%7B%22start%22%3A1%7D/next")"
if [[ "$codes" == "405 404 400" ]]; then echo "ok - http-statuses"; else echo "not ok - http-statuses: $codes"; fail=1; fi
# a created id never created does not come into existence: its caller hears interruption (decision 184)
check never-created "Interrupt" workspace "create:never-made-$run" read '{"path":"x.md"}'
# through the router, as Http.handler answers an id it cannot start: 404, for a call, a submission and a re-attachment
# (ticket 19: it answered 409, a submission 202)
nc="$(st -X POST -d '{"path":"a","content":"b"}' "$H/shem/workspace/create%3Anever-http-$run/write") $(st -X POST -d '{"path":"a"}' "$H/shem/workspace/create%3Anever-http-$run/read") $(st -X POST -d '{"path":"a"}' "$H/shem/workspace/create%3Anever-http-$run/read/receipts") $(st -X POST "$H/shem/workspace/create%3Anever-http-$run/read/receipts/never-$run")"
if [[ "$nc" == "404 404 404 404" ]]; then echo "ok - never-created-http"; else echo "not ok - never-created-http: $nc"; fail=1; fi
# another component's actor type (listed in host's remote) answered as Http.handler answers: a method it does not
# declare 404, an argument its Schema refuses 400, a key that is not its constructor's 400, a creation's argument that
# is not 400, an id never created 404 (ticket 19: each answered 409, but the creation 200 and the submission 202)
ok="$H/shem/otick"; okey="arg%3A%7B%22run%22%3A%22s$run%22%7D"
oc="$(st -X POST -d '{"to":3}' "$ok/$okey/nope") $(st -X POST -d '{"to":"x"}' "$ok/$okey/count") $(st -X POST -d '{"to":3}' "$ok/arg%3A%7B%22run%22%3A5%7D/count") $(st -X POST -d '{"run":5}' "$ok") $(st -X POST -d '{"to":3}' "$ok/create%3Anever-$run/count") $(st -X POST -d '{"to":3}' "$ok/create%3Anever-$run/count/receipts")"
if [[ "$oc" == "404 400 400 400 404 404" ]]; then echo "ok - http-statuses-other-component"; else echo "not ok - http-statuses-other-component: $oc"; fail=1; fi
# an id created through the router is there: called, it answers (its creation came before the call)
ock=$(curl -s -m 30 -X POST -d "{\"run\":\"c$run\"}" "$ok" | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{try{console.log(encodeURIComponent(JSON.parse(s).key))}catch{console.log("none")}})')
occ=$(curl -s -m 60 -X POST -d '{"to":2}' "$ok/$ock/count")
if [[ "$occ" == *'{"element":2}'*'"result":"done"'* ]]; then echo "ok - created-other-component"; else echo "not ok - created-other-component: $ock $occ"; fail=1; fi
# a function's implementation uses the whole client API in its worker agent (ticket 17: only triggerAt was offered, so
# it failed): called by an actor, and through the router's /fn/ route (ticket 18)
api="called=$((run + 1)) created=101 streamed=1,2,3 fed=10,20:3 attached=102 triggered=104 function=true heard=true ghost=true never=true"
check client-api "$api" apiuser "arg:{\"run\":$run}" go "{\"start\":$run}"
fa=$(curl -s -m 120 -X POST -d "{\"start\":$((run + 500))}" "$H/shem/fn/clientapi")
if [[ "$fa" == "\"called=$((run + 501)) ${api#* }\"" ]]; then echo "ok - client-api-http"; else echo "not ok - client-api-http: $fa"; fail=1; fi
# a request to an actor that cannot start (its argument key does not decode as its constructor argument) ends,
# failed (decision 185); the key is new each run (an agent keeps the revision it was created with)
bad="arg:{\"instructions\":\"Scribe.\",\"workspace\":{\"actor\":\"workspace\",\"key\":\"arg:{\\\"nope\\\":$run}\"}}"
g=$(perl -e 'alarm 60; exec @ARGV' golem agent invoke -L "ShemCall(\"$run-scribe-bad\")" stream scribe "$bad" prompt '{"text":"Note it."}' 2>&1) || true
if [[ "$g" == *'"type\":\"result\"'*'\"failed\":true'* ]]; then echo "ok - unstartable-callee"; else echo "not ok - unstartable-callee: $(echo "$g" | tail -2)"; fail=1; fi
# a workspace id spelled otherwise than its Schema spells it (a field it does not declare) reaches the
# actor an outside call reaches with that key: keys are respelled through the definition (decision 191)
sk9="arg:{\"instructions\":\"Scribe.\",\"workspace\":{\"actor\":\"workspace\",\"key\":\"arg:{\\\"name\\\":\\\"x$run\\\",\\\"extra\\\":1}\"}}"
golem agent invoke -L "ShemCall(\"$run-scribe9\")" stream scribe "$sk9" prompt '{"text":"Note it."}' >/dev/null 2>&1 || true
check respelled-key "from the scribe" workspace "arg:{\"name\":\"x$run\",\"extra\":1}" read '{"path":"note.md"}'
# an id passed in an argument from another component (which has not the workspace's definition, so it
# sorts the key's JSON only) reaches the workspace an outside call reaches with that key (decision 192)
check other-component-key "written" poker 'arg:' poke "{\"target\":{\"actor\":\"workspace\",\"key\":\"arg:{\\\"name\\\":\\\"p$run\\\",\\\"extra\\\":1}\"}}" ShemOtherCall
check other-component-read "poked" workspace "arg:{\"name\":\"p$run\",\"extra\":1}" read '{"path":"note.md"}'
# the router streams another component's streaming method as NDJSON, elements and all (decision 201),
# and answers 404 for an actor type no component hosts, as Http.handler does
os=$(curl -s -m 60 -X POST -d '{"to":3}' "$H/shem/otick/arg%3A%7B%22run%22%3A%22r$run%22%7D/count")
if [[ "$os" == *'{"element":1}'*'{"element":3}'*'"result":"done"'* ]]; then echo "ok - other-component-stream"; else echo "not ok - other-component-stream: $os"; fail=1; fi
# an argument whose values include null and void, sent as no body, arrives as undefined, not null (decision 257)
nv=$(curl -s -m 60 -X POST "$H/shem/voidarg/arg%3A%7B%22run%22%3A$run%7D/nv")
if [[ "$nv" == '"undefined"' ]]; then echo "ok - void-member-no-body"; else echo "not ok - void-member-no-body: $nv"; fail=1; fi
# the same through the other component's waiter, which has not the definition (decision 258)
nvo=$(perl -e 'alarm 60; exec @ARGV' golem agent invoke -L "ShemOtherCall(\"$run-nv-other\")" invoke voidarg "arg:{\"run\":$((run + 60))}" nv '' 2>&1 | tail -1) || true
if [[ "$nvo" == *'\"value\":\"undefined\"'* ]]; then echo "ok - void-member-other-waiter"; else echo "not ok - void-member-other-waiter: $nvo"; fail=1; fi
ns=$(st -X POST "$H/shem/nosuch$run/arg%3A/next")
if [[ "$ns" == "404" ]]; then echo "ok - unknown-actor-type"; else echo "not ok - unknown-actor-type: $ns"; fail=1; fi
# a 3 MB result through the router answers 200, in full: one 3 MB response element trapped the router, its host
# fuel for copying to the host exhausted, after the invocation had run (adversarial pass 95)
bigk="arg%3A%7B%22name%22%3A%22big$run%22%7D"
python3 -c "import json; print(json.dumps({'path':'big.txt','content':'a'*(3*1024*1024)}))" > golem-temp/big-$run.json
bw=$(curl -s -o /dev/null -w '%{http_code}' -m 300 -X POST --data-binary @golem-temp/big-$run.json "$H/shem/workspace/$bigk/write")
br=$(curl -s -o golem-temp/big-$run.out -w '%{http_code}' -m 300 -X POST -d '{"path":"big.txt"}' "$H/shem/workspace/$bigk/read")
bl=$(wc -c < golem-temp/big-$run.out | tr -d ' '); rm -f "$D/golem-temp/big-$run.json" "$D/golem-temp/big-$run.out"
if [[ "$bw $br $bl" == "200 200 $((3 * 1024 * 1024 + 2))" ]]; then echo "ok - http-big-result"; else echo "not ok - http-big-result: write $bw, read $br, $bl bytes"; fail=1; fi
# a value holding an object key "$bigint" (a file so named) is the user's, not a bigint tag of the wire codec
# (decision 213): it is uploaded, where it was mangled (a number) or hung the caller (text)
bt=$(perl -e 'alarm 30; exec @ARGV' golem agent invoke -L "ShemCall(\"$run-bigint-text\")" invoke workspace "arg:{\"name\":\"bt$run\"}" upload '{"files":{"$bigint":"hi"}}' 2>&1 | tail -1) || true
bn=$(perl -e 'alarm 30; exec @ARGV' golem agent invoke -L "ShemCall(\"$run-bigint-num\")" invoke workspace "arg:{\"name\":\"bn$run\"}" upload '{"files":{"$bigint":"5"}}' 2>&1 | tail -1) || true
if [[ "$bt" == *'Success'* && "$bn" == *'Success'* ]]; then echo "ok - bigint-key"; else echo "not ok - bigint-key: ${bt:-no answer} / ${bn:-no answer}"; fail=1; fi
# a name no component hosts that differs from a hosted one only in case reaches nothing (decision 202)
nc2=$(st -X POST "$H/shem/Counter/arg%3A%7B%22start%22%3A$run%7D/next")
if [[ "$nc2" == "404" ]]; then echo "ok - unknown-actor-type-case"; else echo "not ok - unknown-actor-type-case: $nc2"; fail=1; fi
# a key holding "/" reaches its actor through Http.provider (it travels as ~base64url; decision 202)
sl=$(checked http-slash-key 2 node scripts/http-slash-key.mjs 2>&1) || true
if [[ "$sl" == *"ok - golem-http-key-plain"*"ok - golem-http-key-slash"* && "$sl" != *"not ok"* ]]; then echo "ok - http-key-slash"; else echo "not ok - http-key-slash: $sl"; fail=1; fi
# an actor whose key is too long for a Golem agent id (512 bytes) is reached (its agent keyed by the key's hash), and
# its caller goes on working: it trapped for good (adversarial pass 83)
# a one-turn method parks its invocation and a later turn ends it; server-side interception runs before and after (decisions 348, 349)
check park "opened" gate "arg:{\"run\":$run}" go ''
check intercept-before-after "\\\"value\\\":30" gate "arg:{\"run\":$run}" quote '{"item":" tea"}'
check intercept-refused "unknown item" gate "arg:{\"run\":$run}" quote '{"item":"secret"}'
check long-key "pong" caller83 "arg:{\"run\":$run}" go '{"len":600}'
check long-key-alive "alive" caller83 "arg:{\"run\":$run}" alive ''
lk=$(node -e 'console.log(encodeURIComponent("arg:"+JSON.stringify({name:"L"+process.argv[1]+"x".repeat(600)})))' "$run")
lw=$(curl -s -m 60 -o /dev/null -w '%{http_code}' -X POST -d '{"path":"a.md","content":"long"}' "$H/shem/workspace/$lk/write")
lr=$(curl -s -m 60 -X POST -d '{"path":"a.md"}' "$H/shem/workspace/$lk/read")
if [[ "$lw $lr" == '200 "long"' ]]; then echo "ok - long-key-http"; else echo "not ok - long-key-http: $lw $lr"; fail=1; fi
# through the router as through Http.handler (tickets 2, 3): the caller's idempotency key reaches the actor, a caller
# that goes away interrupts its invocation, a stream's elements arrive as they are emitted, a method that receives is
# sent elements while it runs
rc=$(checked router-checks 2 node scripts/router-checks.mjs "$run" 2>&1) || fail=1
echo "$rc"
# shem doctor --url (ticket 63): the router answers a GET as Shem, and serves each listed definition, nothing run;
# and (ticket 79) call, create, submit | attach and trigger with --url, every line valid against shem output-schema
du=$(checked doctor-url 2 node scripts/doctor-url.mjs "$run" 2>&1) || fail=1
echo "$du"
# shem mcp --url (ticket 62): an MCP client on the router, no module: the write tools offered, a call of the
# counter's add answers {status, result, idempotencyKey} and runs once, stdout carries JSON-RPC only
mu=$(checked mcp-url 2 node scripts/mcp-url.mjs "$run" 2>&1) || fail=1
echo "$mu"
# shem restart <actor> <key> -L (ticket 72): an idle turnonce restarted with and without --crash answers "cut": false
# with a note; one restarted mid-turn (interrupt, then resume) answers "cut": true, its caller hearing one run's 1
ra=$(checked restart-actor 3 node scripts/restart-actor.mjs "$run" 2>&1) || fail=1
echo "$ra"
# an agent made by the creator, asked by its component's sender: under load, its bound and its mutant, what a call costs
# the senders, and no creator deleted (last of the shared part: the senders' oplogs then hold its creations so far)
checked creator-checks 3 node scripts/creator-checks.mjs "$run" || fail=1
fi
# what a caller holds unread is bounded, as on every provider (shem/internal/bounds.ts): an actor's turn that would
# leave its caller (in a function's worker, or over HTTP) holding more waits until it reads, and a function run waits
# for its caller to read (HB-C1 to HB-C6, HB-CH1); a client paused 90 s, past Golem's 60 s limit on an ephemeral
# agent's wait, still gets every element once (HB-CH2)
if part held-bound; then
hb=$(checked held-bound 5 node scripts/held-bound.mjs "$run" 2>&1) || fail=1
echo "$hb"
fi
# a client that reads continuously gets a stream at Golem's pace, with a measured bound (scripts/throughput.mjs)
if part throughput; then
tp=$(checked throughput 3 node scripts/throughput.mjs "$run" check 2>&1) || fail=1
echo "$tp"
fi
# a caller is let go by one rule with one number, as on every provider: at once when told, else once its 10 s lease
# lapses, when its call is fenced (a running one interrupted, an ended one kept 15 minutes); one stalled 5 s keeps its
# call, over HTTP and in a function's worker alike (LS-1 to LS-5); LS-1, LS-3 and LS-4's bound on how late the fence
# comes is for a server running nothing else (see SLACK in scripts/leases.mjs): a parallel layout runs it alone
if part latency; then
ls=$(checked leases 2 node scripts/leases.mjs "$run" 2>&1) || fail=1
echo "$ls"
fi
# the rest of the client API through the router, as through Http.handler (ticket 15): creation, submission and
# re-attachment (a stream's, a receiving method's, a receipt never submitted), methods that receive, by hand and through
# Http.provider; a re-attached caller that goes away interrupts the invocation
if part shared; then
hr=$(checked http-receipts 2 node scripts/http-receipts.mjs "$run" 2>&1) || fail=1
echo "$hr"
# the router answers Http.openApi's document as Http.handler does (ticket 61): each operation's request built from
# its examples, a status it lists, a body its schema accepts, the same answer as in process
oa=$(checked openapi 2 node scripts/openapi.mjs "$run" 2>&1) || fail=1
echo "$oa"
# the router lists an actor type's live actors behind its inspection gate (ticket 65): GET /counter, paged (a few pages
# from this run's keys: each page is a listing of every counter), 401 without the token, and shem actors --url (the
# core's bin, as every inspection check runs it: scripts/inspection-checks.mjs)
ac=$(checked actors 2 node scripts/actors.mjs "$run" 2>&1) || fail=1
echo "$ac"
# the router shows one actor, read-only, behind its inspection gate (ticket 66): GET /counter/<key>, 404 for a key never
# created (no agent made), 401 without the token, and shem inspect --url
ins=$(checked inspect 2 node scripts/inspect.mjs "$run" 2>&1) || fail=1
echo "$ins"
# the router's GET /?calls (ticket 67) lists kept calls and the calls queued in an agent's Golem queue (read from its
# oplog, decision 502), behind its inspection gate; 401 without the token; shem calls --url
cl=$(checked calls 2 node scripts/calls.mjs "$run" 2>&1) || fail=1
echo "$cl"
# the router's GET /?events (ticket 68) answers 501 behind its inspection gate (no process-wide stream), naming --golem;
# shem events --url exits 5; shem events counter <key> --golem reads one agent's event log lines (golem agent stream)
ev=$(checked events 2 node scripts/events.mjs "$run" 2>&1) || fail=1
echo "$ev"
# an actor's history (ticket 69): the router's GET /<actor>/<key>/history reads the agent's oplog (host API) behind its gate;
# shem history --url prints it; shem history counter <key> --golem maps the same oplog (golem agent oplog)
hi=$(checked history 2 node scripts/history.mjs "$run" 2>&1) || fail=1
echo "$hi"
# shem cancel (ticket 70): the router's POST .../receipts/<handle>/cancel interrupts a submitted call with Shem's own
# interruption (a running one, a stream mid-way), answers an ended one's end and a handle never submitted; shem cancel --url
cn=$(checked cancel 2 node scripts/cancel.mjs "$run" 2>&1) || fail=1
echo "$cn"
# each call's helper agents are deleted once it ends (ticket 10): a waiter, a function's worker and input agents (a
# receiving function's too), an inbox read by a waiter, by the router, and one whose router's caller went away
uuid='[0-9a-f]\{8\}-[0-9a-f]\{4\}-[0-9a-f]\{4\}-[0-9a-f]\{4\}-[0-9a-f]\{12\}'
wk="arg:{\"run\":$run}"; wkp="arg%3A%7B%22run%22%3A$run%7D"
fh=$(golem agent invoke -L "ShemCall(\"$run-whom-fn\")" invoke whom "$wk" fn '' 2>&1 | tail -1 | grep -o "$uuid" | head -1) || true
hh=$(golem agent invoke -L "ShemCall(\"$run-whom-hears\")" invoke whom "$wk" hears '' 2>&1 | tail -1 | grep -o "$uuid" | head -1) || true
mh=$(golem agent invoke -L "ShemCall(\"$run-whom-me\")" stream whom "$wk" me '' 2>&1 | grep -o "ext-$uuid" | head -1) || true
rh=$(curl -s -m 30 -X POST "$H/shem/whom/$wkp/me" | grep -o "[a-z]*-$uuid" | head -1) || true
gh=$(curl -s -m 3 -X POST "$H/shem/whom/$wkp/wait" | grep -o "[a-z]*-$uuid" | head -1) || true
# (each agent found is checked; a handle not found is a failure too)
helpers=("ShemCall(\"$run-whom-fn\")" "ShemCall(\"$run-whom-hears\")" "ShemCall(\"$run-whom-me\")")
for h in "$fh" "$hh"; do if [[ -n "$h" ]]; then helpers+=("ShemFunction(\"$h\")" "ShemFunctionInput(\"$h\")"); fi; done
for h in "$mh" "$rh" "$gh"; do if [[ -n "$h" ]]; then helpers+=("ShemInbox(\"$h\")"); fi; done
missing=""; for v in comp fh hh mh rh gh; do if [[ -z "${!v}" ]]; then missing+=" $v"; fi; done
gone=$(node scripts/helpers-gone.mjs "${comp:-none}" 40 "${helpers[@]}" 2>&1) || true
if [[ -z "$missing" && "$gone" != *left* && "$gone" == *gone* ]]; then echo "ok - helpers-deleted"
else echo "not ok - helpers-deleted:${missing:+ no handle for$missing;} $(echo "$gone" | grep -v '^gone' | tr '\n' ' ')"; fail=1; fi
# a router call to an actor that exists is collected in a pool inbox (made once, kept): its state there is dropped once
# it is over, the one read by the router and the one whose router's caller went away alike (README, Deploy)
if pc=$(node scripts/pool-calls.mjs 40 "$rh" "$gh" 2>&1) && [[ -n "$rh" && -n "$gh" ]]; then echo "ok - pool-calls-dropped"
else echo "not ok - pool-calls-dropped: $(echo "$pc" | tr '\n' ' ')"; fail=1; fi
fi
# a caller still there is not taken for gone while Golem holds its pool inbox, its poll queued behind the watch's
# sweep (README, Deploy)
if part watch-held; then
wh=$(checked watch-held 3 node scripts/watch-held.mjs "$run" 2>&1) || fail=1
echo "$wh"
fi
# a timer ends when it is due, not when Golem's scheduler next looks (every 2 s): a waker brings its wake-up (its
# 500 ms bound is for a server running nothing else, see its header: a parallel layout runs it alone)
part latency && { checked timer-prompt 2 node scripts/timer-prompt.mjs "$run" || fail=1; }
# deploy-check's proof of Golem's pauses on a request's path, on Golem's records kept in evidence/: proven with them,
# not without, and not for a gap Golem's records do not attribute
part shared && { checked golem-pauses-check 2 node scripts/golem-pauses-check.mjs || fail=1; }
# a caller that goes away has its invocation interrupted as soon as Golem ends its router (README, Disconnects)
part latency && { checked interrupt-prompt 2 node scripts/interrupt-prompt.mjs "$run" || fail=1; }
# a function's triggerAt, from a function in a worker agent, is a Golem scheduled invocation (ticket 14): it runs at its
# time after its caller's agent is deleted, once, with its key; a run that crashes is carried on to its end
if part shared; then
ta=$(checked trigger-at 2 node scripts/trigger-at.mjs "$run" "${comp:-none}" 2>&1) || fail=1
echo "$ta"
# through the router, a call with Prefer: respond-async and Trigger-At is kept by Golem until it runs (tickets 21, 25):
# a function's and an actor method's, its caller gone at once; respond-async alone sends it now; the refusals
tr=$(checked http-trigger-at 2 node scripts/http-trigger-at.mjs "$run" 2>&1) || fail=1
echo "$tr"
# a timed trigger through the router is kept by a timer agent of its own (ticket 71): its 202 carries the reference and
# Shem-Timer; POST .../timers/<id>/cancel drops a pending one (it never runs), answers false for one fired, cancelled
# before, never made or another target's, races its firing with exactly one outcome; shem trigger --at / timers cancel --url
tm=$(checked timers 2 node scripts/timers.mjs "$run" "${comp:-none}" 2>&1) || fail=1
echo "$tm"
# a created id never created, looked up or called above (through a waiter, the router, a function's worker, another
# component's actor type), leaves no agent behind (ticket 24): Golem made one to address it, and it stayed
ng=$(node scripts/helpers-gone.mjs "${comp:-none}" 40 "ShemWorkspace(\"create:never-made-$run\")" "ShemWorkspace(\"create:never-http-$run\")" \
  "ShemHrcounter(\"create:never-$run\")" "ShemHrcounter(\"create:never-$((run + 500))\")" "ShemHrcounter(\"create:never-t25-$run\")" 2>&1) || true
ngo=$(node scripts/helpers-gone.mjs "${other:-none}" 40 "ShemOtick(\"create:never-$run\")" 2>&1) || true
if [[ -n "$comp" && -n "$other" && "$ng $ngo" != *left* && "$ng $ngo" == *gone* ]]; then echo "ok - never-created-leaves-nothing"
else echo "not ok - never-created-leaves-nothing: $(echo "$ng $ngo" | grep -v '^gone' | tr '\n' ' ')"; fail=1; fi
fi
# agents made on the earlier revision, moved to the current one by the router before it addresses them: the one hung
# there answers, and a call left by its caller no longer hangs another; a receipt submitted there, re-attached after an
# interrupted attach, ends interrupted (tickets 20 and 26); another component's agent is moved too; concurrent requests
# make one move; a router gone mid-move leaves the agent moved; one that cannot be moved is 503 within 60 s, however
# many requests come, each hearing the move's own outcome; an invocation queued to a hung agent runs after its revert;
# the old router's call ends after its actor was moved; a settler left in complete_promise is deleted; and a REST call
# to an API that never answers ends within its bound
if ! part old; then :
elif echo "$oldmade" | grep -qx "made old agents for $run"; then
  oa=$(checked old-agents-check 3 node scripts/old-agents.mjs check "$run" "${comp:-none}" "${other:-none}" 2>&1) || oafail=1
  [[ "${oafail:-0}" == 1 ]] && fail=1
  echo "$oa"
else echo "not ok - old-agents: $oldmade"; fail=1; fi
# one run heard: a streaming function call (and one that receives, and one an actor forwards) cut off mid-stream, its
# worker or the actor interrupted while it computes and resumed (each cut proven by its oplog), is heard as one run:
# each element once, then its end (Golem recovers an agent by replaying its oplog, so the call goes on and never runs
# again; a simulated crash is not used: it leaves no evidence that it ended anything)
part shared && { checked rerun-once 2 node scripts/rerun-once.mjs "$run" || fail=1; }
# a router's send to an actor goes through its component's sender, awaited and bounded: one never answered holds the
# router at most its request's budget (503 Unavailable, ran true), and one given up on ends its call, its interrupt
# reaching the actor after it, its later elements never sent (README, Behaviour worth knowing; about 3.5 minutes, so in
# the deploy part, before deploy-check, which deploys new revisions)
part deploy && { checked deliver-stall 2 node scripts/deliver-stall.mjs "$run" || fail=1; }
# a turn cut short runs again and its caller hears the run kept, its state applied once (decision 481): an actor's
# turn interrupted while it computes and resumed (the cut proven by its oplog), its bound from an uncut control turn
part shared && { checked rerun-turn 2 node scripts/rerun-turn.mjs "$run" || fail=1; }
# a deploy through `npm run deploy` (scripts/deploy.mjs): every request answered; each request through the router during
# it received within 3 s, or later only as Golem's server log proves Golem's creation of its router agent took that long
# (deploy-router-within-golem-hold), and answered within Shem's own bound from there (deploy-router-shem-strict); every
# changed revision loaded before its deployment became current (deploy-loaded-before-current); none held after it returns (deploy-nothing-held-after);
# invocations of existing agents never held (deploy-existing-unheld); the first requests after it, to each component,
# answered within 60 s (deploy-loads); and a deploy that fails, is signalled, or cannot delete its mover switches
# forward first, within its bounds (last, as it deploys new revisions; see README, Deploy)
part deploy && { checked deploy-check 4 node scripts/deploy-check.mjs || fail=1; }
# `shem deploy golem` (ticket 76): this app deployed with the command (scripts/cli-deploy.mjs: the report, a second
# deploy moving agents with traffic held, --skip-agent-updates, --plan, an agent left behind exiting 1, no server
# exiting 3), and an application of `shem init`'s with no golem.yaml, its component generated
# (scripts/cli-deploy-generated.mjs: golem.yaml written once, called through the router, a method changed and deployed
# again)
part deploy && { checked cli-deploy 4 node scripts/cli-deploy.mjs || fail=1; }
part deploy && { checked cli-deploy-generated 4 node scripts/cli-deploy-generated.mjs || fail=1; }
# `shem ... --provider golem-local --golem-server` (ticket 57; scripts/cli-local-golem.mjs on this run's server):
# call, create, submit and trigger as on memory, keys and receipts kept across commands, and serve answering --url
# commands (its standalone case, a throwaway server of its own, runs only when the script is run alone)
part deploy && { checked cli-local-golem 4 node scripts/cli-local-golem.mjs || fail=1; }
# a router Golem interrupts in the last moments of its watcher's turn, during a deploy, has its call ended as promptly
# as one interrupted mid-turn: a turn ends only once the slot's other watcher has taken over (its own deploy: the
# guard part, on a server of its own in a parallel run, after the deploy part in npm test)
part guard && { checked handover-prompt 3 node scripts/handover-prompt.mjs "$run" || fail=1; }
# a router never moves an actor ahead of its component's current deployment, and only a router of that deployment moves
# one: one made on the newer deployment's revision while the earlier is current, and one of the earlier deployment that
# reads the newer as current, each leave their actor where it is and serve it (the two latest deployments, both loaded:
# handover-prompt's and the one before it, switched between through Golem's REST API; left on the newer)
part guard && { checked move-guard 2 node scripts/move-guard.mjs "$run" || fail=1; }
# ticket 13: deploys with work in flight (scripts/deploys.mjs builds and deploys four versions of its actors in turn,
# each `golem build` and deploy silent for up to a few minutes, then v1 again)
part deploys && { checked deploys 10 node scripts/deploys.mjs "$run" || fail=1; }
# (it must find agents the run is known to have made and left: a counter here, a relay in the other component, made by
# the shared part)
named=(); part shared && named=("shemgolem:effect-main/ShemCounter(\"arg:{\\\"start\\\":$run}\")" "shemgolem:effect-other/ShemRelay(\"arg:{\\\"run\\\":$run}\")")
if sw=$(node scripts/run-agents.mjs sweep "$D/golem-temp/agents-before.json" ${named[@]+"${named[@]}"}); then echo "ok - run-agents-deleted: ${sw#\# }"
else echo "not ok - run-agents-deleted: ${sw#\# }"; fail=1; fi
swept=1
exit $fail
