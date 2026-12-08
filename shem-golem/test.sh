#!/usr/bin/env bash
# End-to-end test of Shem on Golem: build, deploy to the local server, and
# check each mapping (actor state, function workers, actor-to-actor
# triggers, scheduled timers). Needs a running local server:
#   golem server run --clean -Y
set -euo pipefail
cd "$(dirname "$0")"
D=$(pwd -P)
# Shem is copied at install time (install-links): refresh the copy first.
rm -rf "$D/node_modules/shem" && npm install --silent >/dev/null
# Permission cards are generated from the implementations: golem.yaml must carry the current ones.
if ! diff <(npm run cards --silent) <(sed -n '/^agents:/,$p' golem.yaml) >/dev/null; then echo "not ok - cards: run npm run cards and update golem.yaml"; exit 1; fi
echo "ok - cards current"
# golem build bundles without type checking: check both components first
node_modules/.bin/tsc -p . --noEmit && node_modules/.bin/tsc -p other --noEmit
echo "ok - typecheck"
# serve's Golem names, checked outside Golem (the SDK stubbed): names Golem takes for one (kebab-case) or for a helper
# agent's are refused when serve runs, and a long key maps to a hash (adversarial pass 83)
../shem-cloudflare/node_modules/.bin/esbuild scripts/names-check.ts --bundle --platform=node --format=esm --alias:@golemcloud/effect-golem=./scripts/sdk-stub.mjs --outfile=golem-temp/names-check.mjs --log-level=warning
node golem-temp/names-check.mjs
golem build --force-build -Y >/dev/null   # the Shem copy changes without the components' sources changing
golem deploy -Y -L >/dev/null
run=$(date +%s)
fail=0
check() { # name, expected, actor, key, method, argument[, waiter type]
  local name=$1 expected=$2 waiter=${7:-ShemCall}
  local out
  out=$(golem agent invoke -L "$waiter(\"$run-$name\")" invoke "$3" "$4" "$5" "$6" 2>&1 | tail -1) || true   # a failed invoke is reported, not fatal
  if [[ "$out" == *"$expected"* ]]; then echo "ok - $name"; else echo "not ok - $name: $out"; fail=1; fi
}
key="upsert:{\"start\":$run}"
check counter-1 "\\\"value\\\":$((run + 1))" counter "$key" next ''
check counter-2 "\\\"value\\\":$((run + 2))" counter "$key" next ''         # state persists in the agent
# a wire the actor cannot handle is a defect, not the end of the actor: it keeps its state and callers
golem agent invoke -L "ShemCounter(\"${key//\"/\\\"}\")" deliver '"not json"' >/dev/null 2>&1 || true
check bad-wire "\\\"value\\\":$((run + 3))" counter "$key" next ''
check function "tea: 300" desk 'upsert:' quote '{"item":"tea","waitMillis":50}' # a function worker agent
check actor-to-actor "_tag\\\":\\\"Success" front 'upsert:' bump ''        # triggers between agents
check timer "rang" alarm 'upsert:' ring '{"millis":500}'                     # a scheduled delivery
# a timeout lost (its sleep interrupted, no call to cancel) leaves the actor working (decision 235)
check racer-1 "won" racer "upsert:{\"run\":$run}" race ''
check racer-2 "won" racer "upsert:{\"run\":$run}" race ''
# two sleeps of one time end in the order set, each time (decision 235)
for i in 1 2 3; do check "pairtwo-$i" "ab" pairtwo "upsert:{\"run\":$((run * 10 + i))}" order ''; done
# a linked creation removed in its opening turn, or whose opening crashed, sends nothing: the actor keeps working (decision 236)
check maker-go "done" pmaker "upsert:{\"run\":$run}" go ''
check maker-alive "\\\"value\\\":1" pmaker "upsert:{\"run\":$run}" count ''
check crash-go "Interrupt" pcrash "upsert:{\"run\":$run}" go ''
check crash-alive "\\\"value\\\":1" pcrash "upsert:{\"run\":$run}" count ''
# sleeps of 1001, 1000, 1000 ms set in one turn end by due time, then the order set (decision 236)
for i in 1 2; do check "trio-$i" "bcL" ptrio "upsert:{\"run\":$((run * 10 + i))}" order ''; done
# a fractional sleep ends, and its agent goes on; a negative spend is a defect, not over budget (decision 243)
check timer-frac "rang" alarmrun "upsert:{\"run\":$run}" ring '{"millis":500.5}'
check timer-frac-after "rang" alarmrun "upsert:{\"run\":$run}" ring '{"millis":200}'
check budget-negative "interrupted" meter 'upsert:' charge '{"amount":-1}'
# 300 timers tied in one step, due before a timer set in an earlier step, all end first (decision 244)
check xorder "x and 300 ties ended" xorder "upsert:{\"run\":$run}" order '{"n":300,"x":2150,"t":2000}'
# a call to the actor's own method, and a forged timer wire, leave the agent working (decision 245)
check selfcall "\\\"value\\\":7" selfy "upsert:{\"run\":$run}" go ''
k2="upsert:{\"start\":$((run + 50))}"
golem agent invoke -L "ShemCounter(\"${k2//\"/\\\"}\")" deliver '"{\"t\":\"~later\",\"at\":1e300,\"wire\":\"x\"}"' >/dev/null 2>&1 || true
check forged-later "\\\"value\\\":$((run + 51))" counter "$k2" next ''
# an actor driving itself leaves room for other callers: a stop sent meanwhile lands before its cap (decision 246)
sk="upsert:{\"cap\":150000,\"run\":$run}"
check spin-kick "Success" spin "$sk" kick ''
check spin-stop "Success" spin "$sk" stop ''
c=$(golem agent invoke -L "ShemCall(\"$run-spin-count\")" invoke spin "$sk" count '' 2>&1 | tail -1)
if [[ "$c" =~ value\\\":([0-9]+) ]] && (( ${BASH_REMATCH[1]} < 150000 )); then echo "ok - spin-stop-lands"; else echo "not ok - spin-stop-lands: $c"; fail=1; fi
check over-budget "over budget" meter 'upsert:' charge '{"amount":1000}'      # a Golem quota rejects
check budget "charged 1" meter 'upsert:' charge '{"amount":1}'                # within the quota
check cross-component "\\\"value\\\":$((run + 8))" relay "upsert:{\"run\":$run}" bump "{\"start\":$((run + 7))}" ShemOtherCall # actors across components
check receives "HI THERE" shouter 'upsert:' shout '{"words":["hi","there"]}'   # a function receives while it runs
check stream "elements\\\":[1,2,3]" ticker 'upsert:' count '{"to":3}'          # elements to an external caller
# live: the waiter's `stream` method yields each element as it arrives, then the exit
live=$(golem agent invoke -L "ShemCall(\"$run-live\")" stream ticker 'upsert:' count '{"to":3}' 2>&1) || true
if [[ "$live" == *'{\"element\":1}'*'{\"element\":3}'*'\"value\":\"done\"'* ]]; then echo "ok - live-stream"; else echo "not ok - live-stream: $live"; fail=1; fi
# a harness on Golem: its model turns are streaming function calls in worker agents
h=$(golem agent invoke -L "ShemCall(\"$run-harness\")" stream harness "upsert:{\"instructions\":\"Echo $run.\",\"workspace\":null}" prompt '{"text":"hi"}' 2>&1) || true
if [[ "$h" == *'heard: 1'*'\"_tag\":\"Success\"'* ]]; then echo "ok - harness"; else echo "not ok - harness: $h"; fail=1; fi
# a harness with a workspace: Workspace.files keeps the files in the workspace agent's state
ws="upsert:{\"name\":\"w$run\"}"
sk="upsert:{\"instructions\":\"Scribe.\",\"workspace\":{\"actor\":\"workspace\",\"key\":\"upsert:{\\\"name\\\":\\\"w$run\\\"}\"}}"
n=$(golem agent invoke -L "ShemCall(\"$run-scribe\")" stream scribe "$sk" prompt '{"text":"Note it."}' 2>&1) || true
if [[ "$n" == *'noted'* ]]; then echo "ok - scribe"; else echo "not ok - scribe: $n"; fail=1; fi
check workspace "from the scribe" workspace "$ws" read '{"path":"note.md"}'
# Effect code outside Golem, with Shem's client API over the ShemHttp router (Http.provider)
hc=$(node scripts/http-client.mjs $((run + 20)) 2>&1) || true
if [[ "$hc" == *"\"next\":$((run + 21))"*'"ticks":[1,2]'* ]]; then echo "ok - http-client"; else echo "not ok - http-client: $hc"; fail=1; fi
# the router answers as Http.handler does: 405, 404 for Object's names, 400 for an argument where none is taken
st() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
codes="$(st -X GET "http://localhost:9006/shem/counter/upsert%3A%7B%22start%22%3A1%7D/next") $(st -X POST "http://localhost:9006/shem/counter/upsert%3A%7B%22start%22%3A1%7D/constructor") $(st -X POST -d 5 "http://localhost:9006/shem/counter/upsert%3A%7B%22start%22%3A1%7D/next")"
if [[ "$codes" == "405 404 400" ]]; then echo "ok - http-statuses"; else echo "not ok - http-statuses: $codes"; fail=1; fi
# a created id never created does not come into existence: its caller hears interruption (decision 184)
check never-created "Interrupt" workspace "create:never-made-$run" read '{"path":"x.md"}'
nc="$(st -X POST -d '{"path":"a","content":"b"}' "http://localhost:9006/shem/workspace/create%3Anever-http-$run/write") $(st -X POST -d '{"path":"a"}' "http://localhost:9006/shem/workspace/create%3Anever-http-$run/read")"
if [[ "$nc" != *200* ]]; then echo "ok - never-created-http"; else echo "not ok - never-created-http: $nc"; fail=1; fi
# a request to an actor that cannot start (its upsert key does not decode as its constructor argument) ends,
# failed (decision 185); the key is new each run (an agent keeps the revision it was created with)
bad="upsert:{\"instructions\":\"Scribe.\",\"workspace\":{\"actor\":\"workspace\",\"key\":\"upsert:{\\\"nope\\\":$run}\"}}"
g=$(perl -e 'alarm 60; exec @ARGV' golem agent invoke -L "ShemCall(\"$run-scribe-bad\")" stream scribe "$bad" prompt '{"text":"Note it."}' 2>&1) || true
if [[ "$g" == *'"type\":\"result\"'*'\"failed\":true'* ]]; then echo "ok - unstartable-callee"; else echo "not ok - unstartable-callee: $(echo "$g" | tail -2)"; fail=1; fi
# a workspace id spelled otherwise than its Schema spells it (a field it does not declare) reaches the
# actor an outside call reaches with that key: keys are respelled through the definition (decision 191)
sk9="upsert:{\"instructions\":\"Scribe.\",\"workspace\":{\"actor\":\"workspace\",\"key\":\"upsert:{\\\"name\\\":\\\"x$run\\\",\\\"extra\\\":1}\"}}"
golem agent invoke -L "ShemCall(\"$run-scribe9\")" stream scribe "$sk9" prompt '{"text":"Note it."}' >/dev/null 2>&1 || true
check respelled-key "from the scribe" workspace "upsert:{\"name\":\"x$run\",\"extra\":1}" read '{"path":"note.md"}'
# an id passed in an argument from another component (which has not the workspace's definition, so it
# sorts the key's JSON only) reaches the workspace an outside call reaches with that key (decision 192)
check other-component-key "written" poker 'upsert:' poke "{\"target\":{\"actor\":\"workspace\",\"key\":\"upsert:{\\\"name\\\":\\\"p$run\\\",\\\"extra\\\":1}\"}}" ShemOtherCall
check other-component-read "poked" workspace "upsert:{\"name\":\"p$run\",\"extra\":1}" read '{"path":"note.md"}'
# the router streams another component's streaming method as NDJSON, elements and all (decision 201),
# and answers 404 for an actor type no component serves, as Http.handler does
os=$(curl -s -m 60 -X POST -d '{"to":3}' "http://localhost:9006/shem/otick/upsert%3A%7B%22run%22%3A%22r$run%22%7D/count")
if [[ "$os" == *'{"element":1}'*'{"element":3}'*'"result":"done"'* ]]; then echo "ok - other-component-stream"; else echo "not ok - other-component-stream: $os"; fail=1; fi
# an argument whose values include null and void, sent as no body, arrives as undefined, not null (decision 257)
nv=$(curl -s -m 60 -X POST "http://localhost:9006/shem/voidarg/upsert%3A%7B%22run%22%3A$run%7D/nv")
if [[ "$nv" == '"undefined"' ]]; then echo "ok - void-member-no-body"; else echo "not ok - void-member-no-body: $nv"; fail=1; fi
# the same through the other component's waiter, which has not the definition (decision 258)
nvo=$(perl -e 'alarm 60; exec @ARGV' golem agent invoke -L "ShemOtherCall(\"$run-nv-other\")" invoke voidarg "upsert:{\"run\":$((run + 60))}" nv '' 2>&1 | tail -1) || true
if [[ "$nvo" == *'\"value\":\"undefined\"'* ]]; then echo "ok - void-member-other-waiter"; else echo "not ok - void-member-other-waiter: $nvo"; fail=1; fi
ns=$(st -X POST "http://localhost:9006/shem/nosuch$run/upsert%3A/next")
if [[ "$ns" == "404" ]]; then echo "ok - unknown-actor-type"; else echo "not ok - unknown-actor-type: $ns"; fail=1; fi
# a 3 MB result through the router answers 200, in full: one 3 MB response element trapped the router, its host
# fuel for copying to the host exhausted, after the invocation had run (adversarial pass 95)
bigk="upsert%3A%7B%22name%22%3A%22big$run%22%7D"
python3 -c "import json; print(json.dumps({'path':'big.txt','content':'a'*(3*1024*1024)}))" > golem-temp/big-$run.json
bw=$(curl -s -o /dev/null -w '%{http_code}' -m 300 -X POST --data-binary @golem-temp/big-$run.json "http://localhost:9006/shem/workspace/$bigk/write")
br=$(curl -s -o golem-temp/big-$run.out -w '%{http_code}' -m 300 -X POST -d '{"path":"big.txt"}' "http://localhost:9006/shem/workspace/$bigk/read")
bl=$(wc -c < golem-temp/big-$run.out | tr -d ' '); rm -f "$D/golem-temp/big-$run.json" "$D/golem-temp/big-$run.out"
if [[ "$bw $br $bl" == "200 200 $((3 * 1024 * 1024 + 2))" ]]; then echo "ok - http-big-result"; else echo "not ok - http-big-result: write $bw, read $br, $bl bytes"; fail=1; fi
# a value holding an object key "$bigint" (a file so named) is the user's, not a bigint tag of the wire codec
# (decision 213): it is uploaded, where it was mangled (a number) or hung the caller (text)
bt=$(perl -e 'alarm 30; exec @ARGV' golem agent invoke -L "ShemCall(\"$run-bigint-text\")" invoke workspace "upsert:{\"name\":\"bt$run\"}" upload '{"files":{"$bigint":"hi"}}' 2>&1 | tail -1) || true
bn=$(perl -e 'alarm 30; exec @ARGV' golem agent invoke -L "ShemCall(\"$run-bigint-num\")" invoke workspace "upsert:{\"name\":\"bn$run\"}" upload '{"files":{"$bigint":"5"}}' 2>&1 | tail -1) || true
if [[ "$bt" == *'Success'* && "$bn" == *'Success'* ]]; then echo "ok - bigint-key"; else echo "not ok - bigint-key: ${bt:-no answer} / ${bn:-no answer}"; fail=1; fi
# a name no component serves that differs from a served one only in case reaches nothing (decision 202)
nc2=$(st -X POST "http://localhost:9006/shem/Counter/upsert%3A%7B%22start%22%3A$run%7D/next")
if [[ "$nc2" == "404" ]]; then echo "ok - unknown-actor-type-case"; else echo "not ok - unknown-actor-type-case: $nc2"; fail=1; fi
# a key holding "/" reaches its actor through Http.provider (it travels as ~base64url; decision 202)
sl=$(node scripts/http-slash-key.mjs 2>&1) || true
if [[ "$sl" == *"ok - golem-http-key-plain"*"ok - golem-http-key-slash"* && "$sl" != *"not ok"* ]]; then echo "ok - http-key-slash"; else echo "not ok - http-key-slash: $sl"; fail=1; fi
# an actor whose key is too long for a Golem agent id (512 bytes) is reached (its agent keyed by the key's hash), and
# its caller goes on working: it trapped for good (adversarial pass 83)
# a one-turn method parks its invocation and a later turn ends it; server-side interception runs before and after (decisions 348, 349)
check park "opened" gate "upsert:{\"run\":$run}" go ''
check intercept-before-after "\\\"value\\\":30" gate "upsert:{\"run\":$run}" quote '{"item":" tea"}'
check intercept-refused "unknown item" gate "upsert:{\"run\":$run}" quote '{"item":"secret"}'
check long-key "pong" caller83 "upsert:{\"run\":$run}" go '{"len":600}'
check long-key-alive "alive" caller83 "upsert:{\"run\":$run}" alive ''
lk=$(node -e 'console.log(encodeURIComponent("upsert:"+JSON.stringify({name:"L"+process.argv[1]+"x".repeat(600)})))' "$run")
lw=$(curl -s -m 60 -o /dev/null -w '%{http_code}' -X POST -d '{"path":"a.md","content":"long"}' "http://localhost:9006/shem/workspace/$lk/write")
lr=$(curl -s -m 60 -X POST -d '{"path":"a.md"}' "http://localhost:9006/shem/workspace/$lk/read")
if [[ "$lw $lr" == '200 "long"' ]]; then echo "ok - long-key-http"; else echo "not ok - long-key-http: $lw $lr"; fail=1; fi
exit $fail
