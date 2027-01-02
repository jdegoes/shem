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
# shared (the checks that can share a server), held-bound, throughput, latency (leases, timer-prompt, interrupt-prompt,
# watch-new-call, await-watch and mid-call, whose bounds are for a server running nothing else), watch-held, deploy (deploy-check, then
# `shem deploy golem`'s), guard
# (watch-moved: it needs only a deployment of its own, not deploy-check's, so the two parts run on two servers in npm
# run test:parallel), deploys (ticket 13: deploys of other versions of its actors,
# built and deployed in turn, then v1 again), pool (the inbox pool, the worker pool and the timer agents, on a server
# started with --restartable), pool-deleted (a pool inbox deleted by hand under its calls), soak (2000 calls, the
# pools' agents and the server's RSS), poll-bounded (a router's polls bounded and typed), long-turn (an attach
# during a turn over the request budget). Without the old part, the current app is deployed already
# (scripts/golem-server.mjs --prebuilt); with
# SHEM_GOLEM_OLD_APP, the old part deploys the earlier revision from that directory, built there already, and this
# directory holds the current build; with SHEM_GOLEM_SKEW_APP too, the skew build (scripts/old-revision/apply-skew.sh)
# from that one.
set -euo pipefail
ALL=setup,old,shared,held-bound,throughput,latency,watch-held,deploy,guard,deploys,pool,pool-deleted,soak,poll-bounded,long-turn
parts=",${SHEM_GOLEM_PARTS:-$ALL},"
for p in ${parts//,/ }; do [[ ",$ALL," == *",$p,"* ]] || { echo "not ok - SHEM_GOLEM_PARTS: no part $p (the parts: $ALL)"; exit 2; }; done
part() { [[ $parts == *",$1,"* ]]; }
cd "$(dirname "$0")"
D=$(pwd -P)
# Only ever a throwaway server (the coordinator's ruling, 2026-12-17): a part past setup runs only under
# scripts/golem-server.mjs (SHEM_GOLEM_HARNESS=1, every server variable set), never on the main local server's ports
# (9881, 9006, 9007), where a check would make or delete the developer's agents; setup alone needs no server, and its
# Golem CLI calls get no server to fall back to (scripts/env.mjs's NO_SERVER). scripts/own-server-check.mjs checks it.
server_parts=${parts//,setup,/,}
if [[ $server_parts != "," ]]; then
  [[ ${SHEM_GOLEM_HARNESS:-} == 1 ]] || { echo "not ok - test.sh: no throwaway server: run it through scripts/golem-server.mjs (npm test), which starts one and sets its variables"; exit 2; }
  for v in GOLEM_BUILTIN_LOCAL_URL SHEM_GOLEM_API_URL SHEM_GOLEM_AGENT_API_URL SHEM_GOLEM_HTTP; do
    [[ -n ${!v:-} ]] || { echo "not ok - test.sh: $v is not set: run it through scripts/golem-server.mjs (npm test)"; exit 2; }
    [[ ${!v} =~ :(9881|9006|9007)(/|$) ]] && { echo "not ok - test.sh: $v (${!v}) names the main local server's port: a check never talks to it"; exit 2; }
  done
  # (nothing deployed and no old part, which deploys: said at once, not as every check's failure)
  if ! part old && ! golem component get -L shemgolem:effect-main --format json >/dev/null 2>&1; then
    echo "not ok - test.sh: nothing deployed: run it through scripts/golem-server.mjs --prebuilt (or --deploy), or with the old part, which deploys"; exit 2
  fi
else
  [[ ${GOLEM_BUILTIN_LOCAL_URL:-} =~ :(9881|9006|9007)(/|$) ]] && { echo "not ok - test.sh: GOLEM_BUILTIN_LOCAL_URL ($GOLEM_BUILTIN_LOCAL_URL) names the main local server's port"; exit 2; }
  export GOLEM_BUILTIN_LOCAL_URL=${GOLEM_BUILTIN_LOCAL_URL:-http://127.0.0.1:1}
fi
# Each check runs under a progress deadline (scripts/progress.mjs): one that prints no ok, not ok or # line for that
# many minutes, about three times its longest silence in passing runs and two at least (said at the end, "longest
# silences"; measured 2026-12-14: held-bound 96 s, deploy-check 74 s, watch-held 48 s, throughput and old-agents
# check 41 s, the rest 34 s or less), is stopped and fails as hung, with its last lines and the server's;
# scripts/golem-server.mjs keeps one for the whole run.
checked() { local name=$1 minutes=$2; shift 2; node scripts/progress.mjs "$name" "$minutes" -- "$@"; }
# The hang guard (ticket 181), in minutes: the deadline for silence with no wait of its own (a stretch of a check's own
# work, which no derivation bounds). It judges nothing: a step's derived waits are added to it, and when it fires the
# step has hung. The dev runs' offline gates read it from here.
HANG_GUARD=4
# The old phase's builds and deploys, bounded too (scripts/bounded.mjs): a build at ten times one `golem build
# --force-build` measured alone (20.8 s, scripts/parallel.mjs), for a server shared with other builds; a deploy's
# rollback or roll forward at scripts/deploy.mjs's LOAD_BOUND (10 min, over four times the slowest load measured, 138 s)
BUILD_SECONDS=$((10 * 21)) DEPLOY_SECONDS=600
# (a Shem-to-Shem method's two parameters, its envelope, decision 566, into ENV: scripts/envelope.mjs)
envelope_args() { ENV=(); local l; while IFS= read -r l; do ENV+=("$l"); done < <(node "$D/scripts/envelope.mjs" "$1"); }
bounded_for() { local seconds=$1; shift; node "$D/scripts/bounded.mjs" "$seconds" - -- "$@"; }
# The Golem the repository declares (scripts/env.mjs's GOLEM_VERSION), first on PATH as `golem` for every check, setup's
# included (decision 515): a binary that says another version is refused, naming both
pin=$(node scripts/golem-version.mjs --path) || { echo "$pin"; exit 1; }
export PATH="$pin:$PATH"
echo "ok - golem-version: $(golem --version) ($(readlink "$pin/golem"))"
# Permission cards are generated from the implementations: golem.yaml must carry the current ones, whatever parts run.
# (first, before anything is built or deployed: a check that rewrote golem.yaml in place and was killed before it put it
# back left a stripped card there, and every run after it deployed that card; no check writes the tree's golem.yaml now,
# each strips cards in a copy of its own, and this says so loudly if one ever does again)
if ! diff <(npm run cards --silent) <(sed -n '/^agents:/,$p' golem.yaml) >/dev/null; then echo "not ok - cards: golem.yaml's cards are not what npm run cards generates: run it and update golem.yaml (a check that stripped cards in place?)"; exit 1; fi
echo "ok - cards current"
# Invariant Q for movers, static, with its mutants (scripts/q-gate.mjs): one move per ask from its holder, nothing
# scheduled into a mover, its deletion only from its closing work, and every self-deletion behind `deleteHelpers`
# (decision 503); and, over the whole provider, no awaited call to an ephemeral agent (rule 9, which took
# relay-gate.mjs's place when the relays went, Invariant Q's step 2f: a call under way when its durable caller stopped
# is made again on replay, and an ephemeral callee keeps no result, G30); and no closing method (one that can delete
# its own agent) awaited (rule 10, G38)
node scripts/q-gate.mjs --mutants || exit 1
# rules 4 to 9 over the whole provider, with the router exemption (only `reap([router])`) and their mutants
node scripts/q-gate.mjs --provider --mutants || exit 1
if part setup; then
  # Shem is copied at install time (install-links): refresh the copy first, under code/shem's lock (npm run reinstall,
  # code/shem/test/lock.mjs), which fails loudly while code/shem is being built or has no dist/
  if ! npm run --silent reinstall >/dev/null; then echo "not ok - reinstall: Shem not copied (said above)"; exit 1; fi
  # (the dependencies HEAD pins, and no others: package.json and package-lock.json as committed, node_modules at the
  # lockfile's versions; full run 4 deployed an uncommitted SDK bump. The `lock-edited` mutant and others)
  node scripts/deps-gate.mjs --mutants || exit 1
  node scripts/rss-curve.mjs --mutants || exit 1
  # (and its version gate's mutants: golem-server.mjs given a binary of another version, or none, refuses to start)
  node scripts/golem-version.mjs --mutants || exit 1
  # (no file of src/ or scripts/ names a fixed temporary directory: the harness's root is os.tmpdir() or SHEM_GOLEM_TMP,
  # scripts/temp-root.mjs, ticket 436; with its planted lines)
  node scripts/temp-paths.mjs || exit 1
  # (a failed run keeps what its checks wrote to SHEM_GOLEM_EVIDENCE, scripts/evidence.mjs; mutant `evidence-not-kept`)
  node scripts/evidence-check.mjs || exit 1
  # (what a server that stopped answering is doing, captured before it is stopped, ticket 327: its check and mutant)
  node scripts/server-capture.mjs --check || exit 1
  # (the judges that select a call's own run on a pooled worker, decision 598, with their mutants: an earlier call of
  # another handle taken by the old judgement and refused by the fixed, a duplicate caught, an empty lookup named)
  node scripts/tree-copy-check.mjs --mutants || exit 1
  node scripts/call-slice.mjs --mutants || exit 1
  node scripts/call-judges.mjs --mutants || exit 1
  # (handlers are pure: no test app's handler reads a clock, draws a random number or calls the host, which the engine's
  # evaluating a handler more than once for a turn would repeat; ticket 32's clock repro; the lint's own mutants first)
  node scripts/handler-purity.mjs --mutants || exit 1
  node scripts/handler-purity.mjs || exit 1
  # (a wait cut by no progress, not by a total time: bounded.mjs --quiet, which spin-stop waits under, ticket 420;
  # its three cases on a progress file, no server; quiet-moving judged from its feed's own appends, and its mutant
  # quiet-total caught, ticket 618)
  node scripts/bounded-quiet-check.mjs --mutants || exit 1
  # (that lock, checked: a reinstall or an ordering copy's build during a build of Shem, or of a Shem without dist/, fails
  # loudly and copies nothing)
  node scripts/lock-check.mjs
  # (no try/finally or try/catch around a yield* in an Effect generator: an Effect failure skips it, decision 494)
  node ../shem/test/gen-try-gate.mjs src || exit 1
  # golem build bundles without type checking: check both components first
  # (a type error fails the part: it had printed its errors and gone on, `ok - typecheck` after them)
  { node_modules/.bin/tsc -p . --noEmit && node_modules/.bin/tsc -p other --noEmit; } || { echo "not ok - typecheck"; exit 1; }
  echo "ok - typecheck"
  # host's Golem names, checked outside Golem (the SDK stubbed): names Golem takes for one (kebab-case) or for a helper
  # agent's are refused when host runs, and a long key maps to a hash (adversarial pass 83)
  ../shem-cloudflare/node_modules/.bin/esbuild scripts/names-check.ts --bundle --platform=node --format=esm --alias:@golemcloud/effect-golem=./scripts/sdk-stub.mjs --alias:golem:api/context@1.5.0=./scripts/sdk-stub.mjs --alias:golem:api/host@1.5.0=./scripts/sdk-stub.mjs --outfile=golem-temp/names-check.mjs --log-level=warning
  node golem-temp/names-check.mjs
  # every snapshotting agent keeps its state across a snapshot, as the real SDK takes it (scripts/snapshot-check.ts,
  # ticket 32: a function's worker gave no strategy, its snapshots held `{}`), with its mutants and control
  node scripts/snapshot-check-build.mjs --mutants || exit 1
  # the sweep's reader of oplog databases (scripts/oplog-read.mjs), on databases made as Golem leaves them: one just
  # made, with no table yet, holds no agent
  node scripts/oplog-read-check.mjs
  # the actors' cards grant no environment but their id and the test flag: never Golem's REST API (the
  # `card-grants-api` mutant)
  node scripts/cards-check.mjs --mutants || exit 1
  # a traced component's actors may read the test gate's log (ticket 111's IB-G1), an untraced one's, as a deploy's,
  # no test-only method or variable (its `gate-untraced` mutant)
  npm run cards --silent -- --traced-check || exit 1
  # every method of another agent type a carded holder (an actor's agent, the sender, the creator) can reach a call to
  # is granted in its card: one Golem's card refuses is never dispatched, and a trigger's refusal is swallowed (the
  # `card-drops-release`, `call-added` and other mutants)
  node scripts/cards-calls-check.mjs --mutants || exit 1
  # decision 672: each actor's `deliver` carries its name as its tag, which the deploy's move parses back to derive its
  # wakers' keys (the `tag-unparsed` and `description-literal` mutants)
  node scripts/actor-tag-check.mjs --mutants || exit 1
  # an outside retry's invocation key derived from its idempotency key, its inbox fresh (the `key-not-derived` and
  # `inbox-from-key` mutants)
  node scripts/outside-check.mjs --mutants || exit 1
  # rerun-turn-cut-once cuts a turn once its agent's oplog shows the turn's `deliver` running, not on the status alone,
  # which was `Running` while Golem initialized the agent (ticket 495; the `status-only` and other mutants)
  node scripts/turn-running-check.mjs --mutants || exit 1
  # the test scripts name nothing undefined, and no failed request of test.sh's ends its run early (ticket 32's first
  # server run: the `pool-count-kept` and `curl-fatal` mutants)
  node scripts/scripts-check.mjs --mutants || exit 1
  # Golem's oplog pages, read as the helpers read them: an entry whose body a page omits for its size keeps its type
  # and never throws (P4; ticket 32's first server run, `client-api`: the `omitted-entry-thrown` mutant and others),
  # an agent not there reads as gone (G44), and no inbox is let go bare
  node scripts/oplog-page-check.mjs --mutants || exit 1
  # the scripts' one oplog reader reads every page by its cursor, against a stand-in oplog that cuts its pages by
  # budget short of their count; the count-stepping reader, its mutant `count-paged`, misses the last entry (ticket 287)
  node scripts/oplog-cursor-check.mjs --mutants || exit 1
  # SHEM_GOLEM_KEEP_LOG refused unless an absolute file outside the repository, before golem-server.mjs starts a
  # server (ticket 403); its mutant `check-removed`, which starts one, runs in the landing's verdict
  node scripts/keep-log-check.mjs || exit 1
  # a pool claim's Exhausted only once every claim agent was heard holding every slot, no round started that cannot
  # fit before the bound (src/claim-step.ts, decision 666), over every class, with its mutants
  node scripts/claim-step-check.mjs --mutants || exit 1
  # every gone read is src/oplog-page.ts's agentGone, which reads Golem's captured 400 for a deleted agent's oplog
  # (scripts/agent-gone-400.json, G44) as gone; its server half below checks the capture is still what Golem answers
  node scripts/agent-gone.mjs --mutants || exit 1
  node scripts/agent-types.mjs --mutants || exit 1
  # the deploy's move against a fake REST API: a paged listing seen whole, a failed page ending it, every Shem agent
  # (helpers found by the component's reaper) asked a manual update, one mid-invocation named (decision 669;
  # scripts/update-agents-check.mjs)
  node scripts/update-agents-check.mjs --mutants || exit 1
  # (every Shem-to-Shem method's body as scripts/wire-shapes.json records for the protocol, decision 566: a body changed
  # without a bump of PROTOCOL fails here; and no tree with the test-only skew)
  node scripts/wire-shapes.mjs --mutants || exit 1
  # (no script or test.sh calls an enveloped method without the envelope, envelope.mjs: in seconds, not tens of
  # minutes into a run, as receipt-retention.mjs's raw attach was found)
  node scripts/envelope-gate.mjs --mutants || exit 1
  # only ever a throwaway server: every script that runs the Golem CLI imports env.mjs (no fallback to 9881), deploy.mjs
  # takes all its server variables or none (the developer's own localhost:9881), and this file refuses at once without
  # the harness or with nothing deployed (scripts/own-server-check.mjs, decision 557)
  node scripts/own-server-check.mjs --mutants || exit 1
  # every closing gate's ordering, by a model of an owner's fibers and its helper's queue: a release is queued after
  # every owned call of its owner's (src/owned-gate.ts; the `release-in-flight` mutant)
  node scripts/owned-gate-check.mjs --mutants || exit 1
  # a pool inbox's slot rules, by a model of every interleaving of two calls of one handle through one slot: every
  # word reaches only its own call, a slot is freed only by both holders, every refusal is named (src/pool-slot.ts,
  # decision 591; mutants gen-unchecked, release-no-bump, free-on-first-word, stale-silent)
  node scripts/slot-model.mjs --mutants || exit 1
  # the writer's watch backs off: a call watched N minutes gets O(log N + N / cap) looks (src/watch-pace.ts; `no-backoff`),
# and a look armed, due or overdue, is armed (decision 701; `watch-armed-overdue`)
  node scripts/watch-pace-check.mjs --mutants || exit 1
  # a check's streams keep at most their cap of requests out, each an agent Golem keeps while the request is held
  # (scripts/paced.mjs, ticket 610; mutants unbounded, stop-ignored, router-unpaced)
  node scripts/paced-check.mjs --mutants || exit 1
  # a check's bound net of Golem's creation of its own agents only, never of others' (ticket 467, scripts/creations.mjs;
  # mutants count-all, no-net, since-last, sum-not-union, say-any, never-shows-waits); a wait's, from its own agents'
  # last record (ticket 496; progress-count-all, progress-since-start, progress-never-shows-waits, routers-unlearned)
  node scripts/creations-check.mjs --mutants || exit 1
  # a listing through the router has no bound of its own (decision 1412, ticket 602): a slow answer is taken, and a
  # bound put back fails (scripts/listing-bound-check.mjs, mutant bound-back)
  node scripts/listing-bound-check.mjs --mutants || exit 1
  # a router request's own agents named from its URL, its router and its actor's agent (ticket 494, scripts/route-own.mjs;
  # mutants shem-only, key-encoded, fn-as-actor, escape-dropped, router-dropped); a pooled worker's call's, learned from
  # the first record naming its worker (part c; worker-relearned, worker-known-early, worker-unlearned)
  node scripts/route-own-check.mjs --mutants || exit 1
  # the shared part's curls cut at their bound net of their own agents' creations, not by curl's -m (ticket 494 part e,
  # scripts/own-curl.mjs; mutants wall, exit-curls, no-kill)
  node scripts/own-curl-check.mjs --mutants || exit 1
  # the run's look at its agents judged by progress, a line per page answered under the hang guard, never by a bound
  # on a page (ticket 490, scripts/run-agents.mjs; mutants page-bound, silent-pages, heartbeat, cursor-unchecked), and
  # its pages sent through longFetch, not cut by Node's fetch's limit (ticket 637; mutant plain-fetch)
  node scripts/run-agents-check.mjs --mutants || exit 1
  # the deploy's load proxy: each call bounded by its own bound alone, sent through longFetch, not cut by Node's
  # fetch's limit (ticket 637, scripts/load-proxy.mjs; mutants plain-fetch, unbounded)
  node scripts/load-proxy-check.mjs --mutants || exit 1
  # an own await of a promise whose release has begun never starts, a failed completion included (decision 707)
  node scripts/own-release-check.mjs --mutants || exit 1
  # a started function call's inbox takes its writer for lost exactly at the mid-call bound, never unarmed or sooner
  # (decision 719; mutants `mid-call-unbounded`, `lost-early`, `lost-had-ignored`, `lost-drops-elements`)
  node scripts/mid-call-check.mjs --mutants || exit 1
  # a router's wake of a function's worker completes no promise in the router, a host call that holds its instance:
  # the sender completes it (ticket 145; mutant `worker-wake-in-router`)
  node scripts/wake-paths.mjs --static --mutants || exit 1
  # two agent listings compared by name: each agent added, removed or listed twice named (inbox-per-call's diff;
  # mutants diff-by-set, added-only)
  node scripts/listing-diff.mjs --mutants || exit 1
  # why a server stopped under a run, from its log: G32's panic named as G32's, another panic by its place, an exit
  # with no panic as such (golem-server.mjs; decision 702)
  node scripts/server-abort.mjs --check || exit 1
  node scripts/refuse-to-check.mjs --mutants || exit 1
  # every function of this file called where set -e does not stop it answers an explicit status (`implicit-return`)
  node scripts/errexit-gate.mjs --mutants || exit 1
  # every awaited call of one Shem agent's of another says how a refusal it meets is handled (decision 585)
  node scripts/nested-refusal-gate.mjs --mutants || exit 1
  # a crashed turn's answer, its Refused marked, is never a refusal's, nor heard by a caller of another protocol (ticket 489)
  node scripts/refusal-text-gate.mjs --mutants || exit 1
  # every one-way input of another protocol refused is recovered by whoever holds its state (decision 669, R2): the
  # hooks, statically, with their mutants (`record-no-rearm` among them: a deletion-on DG13 waits on G32 and G38)
  node scripts/refusal-hooks-gate.mjs --mutants || exit 1
  # decision 670's deploy gate, offline: its read of the secret (a lease never renewed stops gating) and every source of
  # new work reading it, with mutants (live, DG13's drain in the deploys part)
  node scripts/deploy-gate-check.mjs --mutants || exit 1
  # no script runs Golem's check (golem deploy, or golem build without --skip-check) in this package: every deploy goes
  # through scripts/deploy.mjs, from a scratch copy outside code/ (ticket 318), with mutants
  node scripts/deploy-place-gate.mjs --mutants || exit 1
  # a check's own post through the router settles on every way a request ends, a response cut before its end
  # included (ticket 501: attach-past-budget.mjs exited with its await unsettled), offline, with its mutant
  node scripts/router-post-check.mjs --mutants || exit 1
  # deploy-nothing-held-after's bound, between the unheld requests' spread and the deploy's own load, on s303d's
  # recorded run, with a request held for that load caught in its own words (ticket 318)
  node scripts/held-after-check.mjs || exit 1
  # every script loads: its imports resolved as Node resolves them, through this package's own files, so that one that
  # cannot load fails here by name (17690db8's deploys.mjs imported src/app.ts; mutant app-ts-imported)
  node scripts/script-imports-gate.mjs --mutants || exit 1
  # a failed read of Golem's agent metadata is never absence (decision 586; fake reads: no server path fails it)
  node scripts/metadata-read-check.mjs --mutants || exit 1
  # (a router's poll of its inbox, src/poll-within.ts, each branch with fake polls and reads, decision 709: refused
  # twice, one metadata read names the deletion when the inbox is absent; its mutants)
  node scripts/poll-within-check.mjs --mutants || exit 1
  # interrupt-prompt says each call's own bound, the one compared against (its read-back and mutant allowance-said)
  node scripts/interrupt-prompt.mjs --said-check || exit 1
  # every server mutant of scripts/receipt-retention-mutants.mjs still applies (its line found once in its file): one
  # that no longer does is found here, not when a suite's mutant phase reaches it
  node scripts/receipt-retention-mutants.mjs --check || exit 1
  # (a mutant judged only over a control that passed, ticket 625)
  node scripts/receipt-retention-mutants.mjs --judge-self-test || exit 1
  # and those of scripts/input-bound-mutants.mjs (ticket 111)
  node scripts/input-bound-mutants.mjs --check || exit 1
  # and that of scripts/crash-report-mutants.mjs (ticket 173), in core's build
  node scripts/crash-report-mutants.mjs --check || exit 1
  # every local module the provider imports is in the other component's tsconfig (its build transpiles only those)
  node scripts/other-includes-check.mjs --mutants || exit 1
  # a scope's variables are names a Golem manifest accepts, one suffix per scope (src/scope-suffix.ts, ticket 32)
  node scripts/scope-suffix-check.mjs --mutants || exit 1
  # what a function call's input slot keeps, bounded by what its worker has not acknowledged, every element read once
  # (src/input-trim.ts; mutants `trim-unread`, `keep-everything`)
  node scripts/input-trim-check.mjs --mutants || exit 1
  # what one ring's invocations may be, offline (timer-ring.mjs's model: each wake-up at most its pair, never a wire
  # delivered again; mutants tick-tripled, tick-loop, invoke-twice)
  node scripts/timer-ring.mjs --mutants || exit 1
  node scripts/router-unconfirmed.mjs --mutants || exit 1
  # decision 635's parity judge, offline: a passed-on Exhausted answered 503, an Unavailable without its via, refused
  node scripts/end-parity.mjs --mutants || exit 1
  # an invocation's host calls do not depend on what an earlier one left in memory (ticket 32, fix 1): every cache an
  # instance keeps is turn-scoped, kept in the agent's state, or allowed with its reason, and every handler is a turn
  # (src/turn-scoped.ts; mutants `begin-keeps`, `made-unscoped`, `refused-open-in-memory`, `ended-in-memory`,
  # `fresh-counter`, `turn-not-begun`, `router-not-turned`)
  node scripts/turn-cache-check.mjs --mutants || exit 1
  # an actor turn's every awaited host call comes after its sign of life (decision 776, DR-5's regression;
  # src/turn-beat.ts): every one of src/shem-golem.ts's stepped, its wire methods under the beat (mutants
  # `metadata-raw`, `definition-raw`, `tell-unstepped`, `envelope-unstepped`, `member-unstepped`, `deliver-unturned`,
  # `beat-recursive`)
  node scripts/turn-beat-check.mjs --mutants || exit 1
  # every file a component's entry imports is in its tsconfig, which its build's bundler transpiles alone: one left out
  # (src/turn-beat.ts, from other/tsconfig.json) failed `golem build` in a live chain (mutant `file-dropped`)
  node scripts/tsconfig-files-check.mjs --mutants || exit 1
  # stream-paths' parsers, its liveness rule and its shem call and HTTP paths, against Shem's own Http.handler (no
  # Golem); the `router-buffered` mutant must be refused
  node scripts/stream-paths.mjs --self-test || exit 1
  node scripts/stream-paths.mjs --self-test --mutant router-buffered || exit 1
  # the router answers no inspection route before its gate (decision 496, tickets 65 to 69): read from the source, with
  # a mutant per route class (the gate itself, inspectionGate, is the core's: its test/inspection-gate.ts)
  node scripts/inspection-gate.mjs
  # `shem --provider golem-local`'s checks before anything starts (ticket 57; local.mjs): no golem CLI, a
  # --golem-server not answering, the note that nothing is kept; a build deployed only when the server runs another
  # (ticket 558, CLI-GL6), with its mutants always-deploy and never-deploy
  node scripts/cli-local.mjs
  node scripts/local-deploy-mutants.mjs || exit 1
  # shem-golem's deploy library (`shem-golem/deploy`, deploy.mjs; ticket 76) with a stand-in golem and REST API: its
  # typed result, exit 3 for an application that did not start or a server not reached, and the wrappers over it.
  # Its progress deadline (ticket 181): its longest silence is one run of the script against a copy of the library (the
  # control, then each mutant, each printing its verdict once it ends), so the hang guard plus the timed waits of one
  # run, which `--waits` derives from their sources (the drains' looks and bounds, the moves' looks)
  waits=$(node scripts/deploy-lib.mjs --waits) || exit 1
  checked deploy-lib "$(awk -v g="$HANG_GUARD" -v w="$waits" 'BEGIN { print g + w / 60000 }')" node scripts/deploy-lib.mjs --mutants || exit 1
  # shem-golem as a user installs it: `npm pack`'s tarball in a project's node_modules imports the deploy library, which
  # reads the protocol from the built dist/wire-bodies.js, never src/*.ts (Node strips no types under node_modules), and
  # that build is the source's as it is now, and HEAD's committed dist/ its committed source's built afresh
  # (scripts/pack-check.mjs, with its mutants: pack-mutant-src-edited among them)
  node scripts/pack-check.mjs --mutants || exit 1
  # `shem init --provider golem` (ticket 59): the template installed, built and tested, answering on memory
  node scripts/cli-init.mjs
fi
[[ $parts == ",setup," ]] && exit 0
# (on the throwaway server npm test starts, scripts/golem-server.mjs: its HTTP API's base)
H="${SHEM_GOLEM_HTTP:?run through npm test, which starts a Golem server of its own (scripts/golem-server.mjs)}"
run=$(date +%s)
# agents of an earlier build of this app (the same Shem, only the user code different, scripts/old-revision/apply.sh,
# decision 566): deploy it, make agents on it, then build and deploy the current code; scripts/old-agents.mjs checks
# them at the end
# the agents this run makes are looked at at its end (scripts/run-agents.mjs), never deleted: the server is this run's
# own, thrown away with its data by golem-server.mjs (ticket 322: a sweep of 632 deletes ran silent past the hang guard).
# Each look is judged by its progress, a line per page answered, under the hang guard, not by a bound on a page (ticket
# 490: Golem's page time at a run's size is its own and unexplained)
checked run-agents-snapshot "$HANG_GUARD" node scripts/run-agents.mjs snapshot "$D/golem-temp/agents-before.json"
# (a build of this app, rewritten by `apply` in a copy of its own, or taken from `prebuilt`, built there already by
# scripts/parallel.mjs, deployed with its code loaded; `skip`: the agents there left on their revision)
earlier_deploy() { # prebuilt dir or "", apply script (- for none: the current code), the deploy's output file, deploy flags...
  # (its status the build's and the deploy's, said explicitly: called in a `||` list, where `set -e` does not stop it)
  local prebuilt=$1 apply=$2 out=$3 rc=0; shift 3
  if [[ -n $prebuilt ]]; then
    cp golem-server-ports.yaml "$prebuilt/" && (cd "$prebuilt" && node scripts/deploy.mjs -L "$@" >"$out" 2>&1) || rc=$?
  else
    # (rewritten, built and deployed in a copy of its own, deleted after: this directory's sources are never rewritten,
    # so no stop of this run can leave an earlier build's in them)
    local copy entry
    copy=$(mktemp -d "${TMPDIR:-/tmp}/shem-old-app-XXXXXX")
    mkdir "$copy/shem-golem" && ln -s "$D/../shem" "$copy/shem" && ln -s "$D/../shem-cloudflare" "$copy/shem-cloudflare"
    for entry in "$D"/* "$D"/.[!.]*; do case ${entry##*/} in golem-temp|evidence) ;; *) cp -cRp "$entry" "$copy/shem-golem/" ;; esac; done
    (cd "$copy/shem-golem" && { [[ $apply == - ]] || bash "scripts/old-revision/$apply"; } && bounded_for "$BUILD_SECONDS" golem build --force-build --skip-check -Y >"$out" 2>&1 && node scripts/deploy.mjs -L "$@" >>"$out" 2>&1) || rc=$?
    rm -rf "${copy:?}/shem-golem" "${copy:?}/shem" "${copy:?}/shem-cloudflare" && rmdir "$copy"
  fi
  return $rc
}
old_phase() { # run, create mode: sets oldmade
  # (the earlier build of this app, its agents made; then the skew build, this Shem at the previous protocol, test
  # only, decision 566, its agent made, the earlier build's left on their revision; then the current code)
  local out
  out=$(mktemp "${TMPDIR:-/tmp}/shem-old-deploy-XXXXXX")
  earlier_deploy "${SHEM_GOLEM_OLD_APP:-}" apply.sh "$out" || { sed 's/^/# earlier deploy: /' "$out"; rm -f "$out"; return 1; }
  oldmade=$(node scripts/old-agents.mjs "$2" "$1" 2>&1) || true
  # (the skew deploy, its output kept in this part's log: it makes its pool, each of its senders ready at the skew
  # protocol, or says why not, its own error line, old-skew-deploy-pool; mutant pool-refusal-fatal)
  local skew=0
  earlier_deploy "${SHEM_GOLEM_SKEW_APP:-}" apply-skew.sh "$out" --skip-agent-updates || skew=$?
  sed 's/^/# skew deploy: /' "$out"
  if [[ $skew -eq 0 ]]; then echo "ok - old-skew-deploy-pool: the skew deploy made its pool and deployed"
  else echo "not ok - old-skew-deploy-pool: the skew deploy exited $skew: $(grep -a -E 'pool of agents was not made|[Ee]rror' "$out" | head -1 | cut -c1-400)"; rm -f "$out"; return 1; fi
  rm -f "$out"
  oldmade="$oldmade
$(node scripts/old-agents.mjs create-skew "$1" 2>&1)" || true
  # (each step's failure said and answered: this function is called in a `||` list, where `set -e` does not stop it,
  # scripts/errexit-gate.mjs)
  old=$(node scripts/deployment.mjs) || { echo "not ok - old-current-deploy: the earlier deployment could not be read"; return 1; }
  # the Shem copy changes without the components' sources changing (with SHEM_GOLEM_OLD_APP, this directory's build is
  # the current code's: never rewritten)
  # the current code deployed and loaded (its first load can take minutes, longer than a router's call: see README,
  # Deploy), the old agents left on their revision (--skip-agent-updates: what is checked is that they serve there,
  # or are refused, and then the deploy's move of them). Built in a copy of its own, as the earlier builds are: its
  # build here ran Golem's npm install ("Detected dependency changes") in this package, rewriting package-lock.json and
  # node_modules/.package-lock.json mid-run, and the old part failed tree-unwritten (ticket 487)
  if [[ -z ${SHEM_GOLEM_OLD_APP:-} ]]; then
    out=$(mktemp "${TMPDIR:-/tmp}/shem-current-deploy-XXXXXX")
    earlier_deploy "" - "$out" --skip-agent-updates || { echo "not ok - old-current-deploy: the current code's build or deploy failed: $(grep -a -E '[Ee]rror' "$out" | head -1 | cut -c1-400)"; rm -f "$out"; return 1; }
    rm -f "$out"
  else
    node scripts/deploy.mjs -L --skip-agent-updates >/dev/null || { echo "not ok - old-current-deploy: the current code's deploy failed"; return 1; }
  fi
  return 0
}
part old && { old_phase "$run" create || exit 1; echo "# the earlier revision's phase done (its deploys over)"; }
fail=0
# (the components' ids, for the checks that read agents through Golem's REST API)
comp=$(golem component get -L shemgolem:effect-main --format json 2>/dev/null | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).componentId))') || true
other=$(golem component get -L shemgolem:effect-other --format json 2>/dev/null | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).componentId))') || true
# Each call below is bounded (scripts/bounded.mjs): INVOKE_SECONDS, three times the longest silence measured for the
# shared part's checks (34 s, above), each of which makes one such call or a few. One that does not end by then is
# stopped and reported with the agent's metadata (`golem agent get`) and the server log's tail: before, `check` waited
# for ever, and an actor whose timers had stopped hung the run at `timer` (07771193).
INVOKE_SECONDS=$((3 * 34))
# (an actor's agent id, as Golem's CLI names it: `Shem<Actor>("<key>")`; `-`, none to read, for a hashed key)
agent_of() { node -e 'const [a, k] = process.argv.slice(1); const id = "Shem" + a.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join("") + "(" + JSON.stringify(k) + ")"; console.log(Buffer.byteLength(id) > 512 ? "-" : id)' "$1" "$2"; }
# (with CHECK_QUIET set, for a call that waits behind its actor's own work, the wait is cut only once the actor has
# made no progress, its oplog no entry, for INVOKE_SECONDS, however long the whole takes: bounded.mjs --quiet, ticket
# 420; it reads the main component's oplog)
bounded() { local agent=$1; shift; node scripts/bounded.mjs ${CHECK_QUIET:+--quiet} "$INVOKE_SECONDS" "$agent" -- "$@"; }
export SHEM_GOLEM_MAIN_COMPONENT="${comp:-}"
check() { # name, expected, actor, key, method, argument[, waiter type]
  local name=$1 expected=$2 waiter=${7:-ShemCall}
  local all out
  all=$(bounded "$(agent_of "$3" "$4")" golem agent invoke -L "$waiter(\"$run-$name\")" invoke "$3" "$4" "$5" "$6" 2>&1) || true   # a failed invoke is reported, not fatal
  if [[ "$all" == *"bounded: no answer"* || "$all" == *"bounded: no progress"* ]]; then echo "not ok - $name: $all"; fail=1; return; fi
  out=$(tail -1 <<<"$all")
  if [[ "$out" == *"$expected"* ]]; then echo "ok - $name"; else echo "not ok - $name: $out"; fail=1; fi
}
if part shared; then
key="arg:{\"start\":$run}"
check counter-1 "\\\"value\\\":$((run + 1))" counter "$key" next ''
check counter-2 "\\\"value\\\":$((run + 2))" counter "$key" next ''         # state persists in the agent
# a wire the actor cannot handle is a defect, not the end of the actor: it keeps its state and callers
envelope_args '{"wire":"not json"}'
bounded - golem agent invoke -L "ShemCounter(\"${key//\"/\\\"}\")" deliver "${ENV[@]}" >/dev/null 2>&1 || true
check bad-wire "\\\"value\\\":$((run + 3))" counter "$key" next ''
check function "tea: 300" desk 'arg:' quote '{"item":"tea","waitMillis":10000}' # a function worker agent
check function-timeout "timed out" desk 'arg:' quote '{"item":"tea","waitMillis":1}' # its timeout, when it ends first
check actor-to-actor "_tag\\\":\\\"Success" front 'arg:' bump ''        # triggers between agents
check timer "rang" alarm 'arg:' ring '{"millis":500}'                     # a scheduled delivery
# an actor's own timer fires on its agent, with no more deliver invocations than one ring's wires (the `tick-loop`
# mutant)
tr=$(checked timer-ring 2 node scripts/timer-ring.mjs "$run" "${comp:-none}" 2>&1) || fail=1
echo "$tr"
# an outside retry (the CLI, the same idempotency key) runs its call once: while it runs, after it ends, and timed to
# its first inbox's deletion, with no server abort (scripts/outside-retry.mjs; its mutants `key-not-derived` and
# `inbox-from-key`)
orr=$(checked outside-retry 2 node scripts/outside-retry.mjs "$run" 2>&1) || fail=1
echo "$orr"
# the same key is the same call (decision 714): through the router (Http.provider, a plain Idempotency-Key header)
# and from Effect code in a worker, after its end, during its run, per method, a submission, and past the retention
# (on the other component, whose retention is 5 s); and a trigger or timed call with the key is the same call (ticket 141)
# (scripts/same-key.mjs; its mutants `router-unmarked`, `worker-unmarked`, `submission-unmarked`, `waiter-unmarked`,
# `trigger-unmarked`, `timed-unmarked`, `router-trigger-unmarked`, `sink-delivered`, scripts/outside-check.mjs)
sk=$(checked same-key 3 node scripts/same-key.mjs "$run" 2>&1) || fail=1
echo "$sk"
# an attach issued during its actor's long turn answers within ATTACH_PAST_TURN of the turn's end, as on every provider
# (decision 391; scripts/attach-long-turn.mjs, its mutant `look-behind-queue`)
alt=$(checked attach-long-turn 1 node scripts/attach-long-turn.mjs "$run" 2>&1) || fail=1
echo "$alt"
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
envelope_args '{"wire":"{\"t\":\"~later\",\"at\":1e300,\"wire\":\"x\"}"}'
bounded - golem agent invoke -L "ShemCounter(\"${k2//\"/\\\"}\")" deliver "${ENV[@]}" >/dev/null 2>&1 || true
check forged-later "\\\"value\\\":$((run + 51))" counter "$k2" next ''
# an actor driving itself leaves room for other callers: a stop sent meanwhile lands before its cap (decision 246)
sk="arg:{\"cap\":150000,\"run\":$run}"
check spin-kick "Success" spin "$sk" kick ''
# (the stop waits behind the actor's own turns, which a loaded machine slows: its wait is cut by no progress of the
# actor, not by a total time, ticket 420; the planted stalled actor, SHEM_PLANT_STALL=spin-stop:<ms>, the server
# stopped that long as the stop is sent, is cut so)
[[ "${SHEM_PLANT_STALL:-}" =~ (^|,)spin-stop:([0-9]+) ]] && { pg=$(cat "${SHEM_GOLEM_SERVER_PID_FILE:-/nonexistent}" 2>/dev/null) && [ -n "$pg" ] && echo "# planted stalled actor: the server stopped ${BASH_REMATCH[2]} ms as spin-stop is sent" && kill -STOP -- "-$pg" && (sleep $((BASH_REMATCH[2] / 1000)); kill -CONT -- "-$pg") & }
CHECK_QUIET=1 check spin-stop "Success" spin "$sk" stop ''
c=$(bounded - golem agent invoke -L "ShemCall(\"$run-spin-count\")" invoke spin "$sk" count '' 2>&1 | tail -1)
if [[ "$c" =~ value\\\":([0-9]+) ]] && (( ${BASH_REMATCH[1]} < 150000 )); then echo "ok - spin-stop-lands"; else echo "not ok - spin-stop-lands: $c"; fail=1; fi
check over-budget "over budget" meter 'arg:' charge '{"amount":1000}'      # a Golem quota rejects
check budget "charged 1" meter 'arg:' charge '{"amount":1}'                # within the quota
# (its relay calls `counter` by an argument key, a type its component does not know: sent directly, spelled as its JSON
# sorted; the `creates-known-only` mutant, `deliverTo` sending only known types' argument keys as after step 2f, fails it)
check cross-component "\\\"value\\\":$((run + 8))" relay "arg:{\"run\":$run}" bump "{\"start\":$((run + 7))}" ShemOtherCall # actors across components
check receives "HI THERE" shouter 'arg:' shout '{"words":["hi","there"]}'   # a function receives while it runs
check stream "elements\\\":[1,2,3]" ticker 'arg:' count '{"to":3}'          # elements to an external caller
# live: a streaming method from outside, each element as it arrives, then the end, through Shem's own command line
# aimed at the router (`shem call --url`): Golem's CLI no longer streams through the ephemeral waiter (G39), and
# scripts/stream-paths.mjs checks every path that does, live
live=$(bounded - node ../shem/bin/shem.mjs call ticker null count to:=3 --url "$H/shem" 2>&1) || true
if [[ "$live" == *'{"element":1}'*'{"element":3}'*'{"result":"done"}'* ]]; then echo "ok - live-stream"; else echo "not ok - live-stream: $live"; fail=1; fi
# a harness on Golem: its model steps are streaming function calls in worker agents
# (through the waiter's `invoke`, the whole answer at once: its `stream` is G39's)
h=$(bounded - golem agent invoke -L "ShemCall(\"$run-harness\")" invoke harness "arg:{\"instructions\":\"Echo $run.\",\"workspace\":null}" prompt '{"text":"hi"}' 2>&1) || true
if [[ "$h" == *'heard: 1'* && "$h" == *'\"_tag\":\"Success\"'* ]]; then echo "ok - harness"; else echo "not ok - harness: $h"; fail=1; fi
# a harness with a workspace: Workspace.files keeps the files in the workspace agent's state
ws="arg:{\"name\":\"w$run\"}"
sk="arg:{\"instructions\":\"Scribe.\",\"workspace\":{\"actor\":\"workspace\",\"key\":\"arg:{\\\"name\\\":\\\"w$run\\\"}\"}}"
n=$(bounded - golem agent invoke -L "ShemCall(\"$run-scribe\")" invoke scribe "$sk" prompt '{"text":"Note it."}' 2>&1) || true
if [[ "$n" == *'noted'* ]]; then echo "ok - scribe"; else echo "not ok - scribe: $n"; fail=1; fi
check workspace "from the scribe" workspace "$ws" read '{"path":"note.md"}'
# Effect code outside Golem, with Shem's client API over the ShemHttp router (Http.provider)
hc=$(checked http-client 2 node scripts/http-client.mjs $((run + 20)) 2>&1) || true
if [[ "$hc" == *"\"next\":$((run + 21))"*'"ticks":[1,2]'* ]]; then echo "ok - http-client"; else echo "not ok - http-client: $hc"; fail=1; fi
# the router answers as Http.handler does: 405, 404 for Object's names, 400 for an argument where none is taken
st() { curl -s -m "$INVOKE_SECONDS" -o /dev/null -w '%{http_code}' "$@"; }
codes="$(st -X GET "$H/shem/counter/arg%3A%7B%22start%22%3A1%7D/next") $(st -X POST "$H/shem/counter/arg%3A%7B%22start%22%3A1%7D/constructor") $(st -X POST -d 5 "$H/shem/counter/arg%3A%7B%22start%22%3A1%7D/next")" || true
if [[ "$codes" == "405 404 400" ]]; then echo "ok - http-statuses"; else echo "not ok - http-statuses: $codes"; fail=1; fi
# a created id never created does not come into existence: its caller hears interruption (decision 184)
check never-created "Interrupt" workspace "create:never-made-$run" read '{"path":"x.md"}'
# through the router, as Http.handler answers an id it cannot start: 404, for a call, a submission and a re-attachment
# (ticket 19: it answered 409, a submission 202)
nc="$(st -X POST -d '{"path":"a","content":"b"}' "$H/shem/workspace/create%3Anever-http-$run/write") $(st -X POST -d '{"path":"a"}' "$H/shem/workspace/create%3Anever-http-$run/read") $(st -X POST -d '{"path":"a"}' "$H/shem/workspace/create%3Anever-http-$run/read/receipts") $(st -X POST "$H/shem/workspace/create%3Anever-http-$run/read/receipts/never-$run")" || true
if [[ "$nc" == "404 404 404 404" ]]; then echo "ok - never-created-http"; else echo "not ok - never-created-http: $nc"; fail=1; fi
# another component's actor type (listed in host's remote) answered as Http.handler answers: a method it does not
# declare 404, an argument its Schema refuses 400, a key that is not its constructor's 400, a creation's argument that
# is not 400, an id never created 404 (ticket 19: each answered 409, but the creation 200 and the submission 202)
ok="$H/shem/otick"; okey="arg%3A%7B%22run%22%3A%22s$run%22%7D"
oc="$(st -X POST -d '{"to":3}' "$ok/$okey/nope") $(st -X POST -d '{"to":"x"}' "$ok/$okey/count") $(st -X POST -d '{"to":3}' "$ok/arg%3A%7B%22run%22%3A5%7D/count") $(st -X POST -d '{"run":5}' "$ok") $(st -X POST -d '{"to":3}' "$ok/create%3Anever-$run/count") $(st -X POST -d '{"to":3}' "$ok/create%3Anever-$run/count/receipts")" || true
if [[ "$oc" == "404 400 400 400 404 404" ]]; then echo "ok - http-statuses-other-component"; else echo "not ok - http-statuses-other-component: $oc"; fail=1; fi
# an id created through the router is there: called, it answers (its creation came before the call)
ock=$(node scripts/own-curl.mjs 30 curl -s -X POST -d "{\"run\":\"c$run\"}" "$ok" | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{try{console.log(encodeURIComponent(JSON.parse(s).key))}catch{console.log("none")}})') || true
occ=$(node scripts/own-curl.mjs 60 curl -s -X POST -d '{"to":2}' "$ok/$ock/count") || true
if [[ "$occ" == *'{"element":2}'*'"result":"done"'* ]]; then echo "ok - created-other-component"; else echo "not ok - created-other-component: $ock $occ"; fail=1; fi
# a function's implementation uses the whole client API in its worker agent (ticket 17: only triggerAt was offered, so
# it failed): called by an actor, and through the router's /fn/ route (ticket 18)
api="called=$((run + 1)) created=101 streamed=1,2,3 fed=10,20:3 attached=102 triggered=104 function=true heard=true ghost=true never=true"
check client-api "$api" apiuser "arg:{\"run\":$run}" go "{\"start\":$run}"
fa=$(node scripts/own-curl.mjs 120 curl -s -X POST -d "{\"start\":$((run + 500))}" "$H/shem/fn/clientapi") || true
if [[ "$fa" == "\"called=$((run + 501)) ${api#* }\"" ]]; then echo "ok - client-api-http"; else echo "not ok - client-api-http: $fa"; fail=1; fi
# a request to an actor that cannot start (its argument key does not decode as its constructor argument) ends,
# failed (decision 185); the key is new each run (an agent keeps the revision it was created with)
bad="arg:{\"instructions\":\"Scribe.\",\"workspace\":{\"actor\":\"workspace\",\"key\":\"arg:{\\\"nope\\\":$run}\"}}"
g=$(perl -e 'alarm 60; exec @ARGV' golem agent invoke -L "ShemCall(\"$run-scribe-bad\")" invoke scribe "$bad" prompt '{"text":"Note it."}' 2>&1) || true
if [[ "$g" == *'"type\":\"result\"'*'\"failed\":true'* ]]; then echo "ok - unstartable-callee"; else echo "not ok - unstartable-callee: $(echo "$g" | tail -2)"; fail=1; fi
# a workspace id spelled otherwise than its Schema spells it (a field it does not declare) reaches the
# actor an outside call reaches with that key: keys are respelled through the definition (decision 191)
sk9="arg:{\"instructions\":\"Scribe.\",\"workspace\":{\"actor\":\"workspace\",\"key\":\"arg:{\\\"name\\\":\\\"x$run\\\",\\\"extra\\\":1}\"}}"
bounded - golem agent invoke -L "ShemCall(\"$run-scribe9\")" invoke scribe "$sk9" prompt '{"text":"Note it."}' >/dev/null 2>&1 || true
check respelled-key "from the scribe" workspace "arg:{\"name\":\"x$run\",\"extra\":1}" read '{"path":"note.md"}'
# an id passed in an argument from another component (which has not the workspace's definition, so it
# sorts the key's JSON only) reaches the workspace an outside call reaches with that key (decision 192)
check other-component-key "written" poker 'arg:' poke "{\"target\":{\"actor\":\"workspace\",\"key\":\"arg:{\\\"name\\\":\\\"p$run\\\",\\\"extra\\\":1}\"}}" ShemOtherCall
check other-component-read "poked" workspace "arg:{\"name\":\"p$run\",\"extra\":1}" read '{"path":"note.md"}'
# the router streams another component's streaming method as NDJSON, elements and all (decision 201),
# and answers 404 for an actor type no component hosts, as Http.handler does
os=$(node scripts/own-curl.mjs 60 curl -s -X POST -d '{"to":3}' "$H/shem/otick/arg%3A%7B%22run%22%3A%22r$run%22%7D/count") || true
if [[ "$os" == *'{"element":1}'*'{"element":3}'*'"result":"done"'* ]]; then echo "ok - other-component-stream"; else echo "not ok - other-component-stream: $os"; fail=1; fi
# an argument whose values include null and void, sent as no body, arrives as undefined, not null (decision 257)
nv=$(node scripts/own-curl.mjs 60 curl -s -X POST "$H/shem/voidarg/arg%3A%7B%22run%22%3A$run%7D/nv") || true
if [[ "$nv" == '"undefined"' ]]; then echo "ok - void-member-no-body"; else echo "not ok - void-member-no-body: $nv"; fail=1; fi
# the same through the other component's waiter, which has not the definition (decision 258)
nvo=$(perl -e 'alarm 60; exec @ARGV' golem agent invoke -L "ShemOtherCall(\"$run-nv-other\")" invoke voidarg "arg:{\"run\":$((run + 60))}" nv '' 2>&1 | tail -1) || true
if [[ "$nvo" == *'\"value\":\"undefined\"'* ]]; then echo "ok - void-member-other-waiter"; else echo "not ok - void-member-other-waiter: $nvo"; fail=1; fi
ns=$(st -X POST "$H/shem/nosuch$run/arg%3A/next") || true
if [[ "$ns" == "404" ]]; then echo "ok - unknown-actor-type"; else echo "not ok - unknown-actor-type: $ns"; fail=1; fi
# a 3 MB result through the router answers 200, in full: one 3 MB response element trapped the router, its host
# fuel for copying to the host exhausted, after the invocation had run (adversarial pass 95)
bigk="arg%3A%7B%22name%22%3A%22big$run%22%7D"
python3 -c "import json; print(json.dumps({'path':'big.txt','content':'a'*(3*1024*1024)}))" > golem-temp/big-$run.json
bw=$(node scripts/own-curl.mjs 300 curl -s -o /dev/null -w '%{http_code}' -X POST --data-binary @golem-temp/big-$run.json "$H/shem/workspace/$bigk/write") || true
br=$(node scripts/own-curl.mjs 300 curl -s -o golem-temp/big-$run.out -w '%{http_code}' -X POST -d '{"path":"big.txt"}' "$H/shem/workspace/$bigk/read") || true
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
lw=$(node scripts/own-curl.mjs 60 curl -s -o /dev/null -w '%{http_code}' -X POST -d '{"path":"a.md","content":"long"}' "$H/shem/workspace/$lk/write") || true
lr=$(node scripts/own-curl.mjs 60 curl -s -X POST -d '{"path":"a.md"}' "$H/shem/workspace/$lk/read") || true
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
# Http.provider; a re-attached caller that goes away interrupts the invocation, its router watched by the actor, which
# admitted it to the record (Invariant Q, step 2d; the `no-record-router-watch` mutant, `look` watching no router,
# leaves it running: router-receipt-interrupt)
if part shared; then
hr=$(checked http-receipts 2 node scripts/http-receipts.mjs "$run" 2>&1) || fail=1
echo "$hr"
# a callee holds at most the input bound of a sender's elements, unapplied (ticket 111): over HTTP and from a
# function's worker, to an actor and to a function call (IB-G1 to IB-G4; their mutants, scripts/input-bound-mutants.mjs)
ib=$(checked input-bound 8 node scripts/input-bound.mjs "$run" 2>&1) || fail=1
echo "$ib"
# a handle runs at most once (ticket 32): a submitted invocation's invoke delivered again once ended is not run, by name
# in the actor's log, and its receipt still answers its end (scripts/resend-ended.mjs; the `resend-runs-again` mutant, the host's forgetting
# an ended handle, counts a second add)
re=$(checked resend-ended 2 node scripts/resend-ended.mjs "$run" "${comp:-none}" 2>&1) || fail=1
echo "$re"
# a submitted invocation's record is kept its retention after its end, then deleted, and an attach after fails with
# ReceiptNotFound, 404 over HTTP (ticket 32): through the other component's router, whose retention is 5 s. Invariant
# Q, step 2d: a reader's first look goes through the actor, so an attach after the deadline makes no agent (the
# `direct-first-look` mutant); a waker brings the deadline and deletes itself after (`record-no-expire`,
# `record-waker-kept`); the record waits for its readers to leave (`record-closes-on-expire`, `record-reader-unheld`),
# and a parked reader's looks renew its lease (`lapse-without-lease`); a reader told its record is gone leaves it itself
# (`lapsed-no-leave`), a router so told ends its stream as Http.handler does (`router-lost-interrupted`,
# `router-lost-no-close`), and an empty record a look made is reclaimed after its lookers leave (`empty-record-kept`,
# `empty-delete-on-first-leave`); an agent seen Failed fails its check at once
rr=$(checked receipt-retention 5 node scripts/receipt-retention.mjs "$run" "${other:-none}" 2>&1) || fail=1
echo "$rr"
# what a deletion does to a durable agent Golem replays: a call it completed to an agent deleted since is not made
# again (DR-1); an agent's metadata, read by another agent, makes no agent, of either component's actor types, and an
# init's trigger has made its agent once it returns (DR-2; deploy-check's deploy-init-creates, during a deploy); no
# agent is made for an id never created or a key misspelled, and a wire to an agent not there fails at once, sent to no
# one, through no relay (DR-3, DR-4); a send the presence cache answered replays from a snapshot as it ran (DR-5); a
# function call's worker deletes itself and its input slot is freed after their holders' last word (DR-6, Invariant
# Q); a starter's release of the input slot waits for its calls to it still under way, from any fiber (DR-7, its pool
# inbox held 8 s), and an owner that interrupts a call waits for its end, the call's agents deleted only after its run has
# ended (DR-8); a caller's slot whose reader has gone waits for its writer to let it go (DR-9); a worker stopped with
# a read of its inbox under way, its call fenced and its time up meanwhile, hears interruption, the slot kept for it
# until its close (DR-10, its pool inbox held 8 s); a call's slot is freed only after both its reader's close and its
# writer's letGo, direct releases, and is not held again (DR-12; DR-11 is gone, decision 592)
dr=$(checked deletion-replay 14 node scripts/deletion-replay.mjs "$run" "${other:-none}" 2>&1) || fail=1
echo "$dr"
# the router answers Http.openApi's document as Http.handler does (ticket 61): each operation's request built from
# its examples, a status it lists, a body its schema accepts, the same answer as in process
oa=$(checked openapi 2 node scripts/openapi.mjs "$run" 2>&1) || fail=1
echo "$oa"
# the router lists an actor type's live actors behind its inspection gate (ticket 65): GET /counter, paged (a few pages
# from this run's keys: each page is a listing of every counter), 401 without the token, and shem actors --url (the
# core's bin, as every inspection check runs it: scripts/inspection-checks.mjs)
ac=$(checked actors 2 node scripts/actors.mjs "$run" 2>&1) || fail=1
echo "$ac"
# the router serves an actor type's methods and their JSON Schemas behind its inspection gate (ticket 459): GET
# /counter?methods as Http.handler answers it, 401 without the token, no agent asked, and shem methods --url
me=$(checked methods 2 node scripts/methods.mjs "$run" 2>&1) || fail=1
echo "$me"
# the router serves the modes of the implementation it hosts behind its inspection gate (ticket 511): GET /modey?modes
# as Http.handler answers it, 401 without the token, no agent asked, and shem modes --url
mo=$(checked modes 2 node scripts/modes.mjs "$run" 2>&1) || fail=1
echo "$mo"
# the router serves the static graph of the implementation it hosts behind its inspection gate (ticket 512): GET
# /graphy?permissions as Http.handler answers it, 401 without the token, no agent asked
pe=$(checked permissions 2 node scripts/permissions.mjs "$run" 2>&1) || fail=1
echo "$pe"
# a harness's GET /harness/<key> carries its spend (ticket 513): the declared reader reaches Golem's hosted harness
sp=$(checked spend 2 node scripts/spend.mjs "$run" 2>&1) || fail=1
echo "$sp"
# the router shows one actor, read-only, behind its inspection gate (ticket 66): GET /counter/<key>, 404 for a key never
# created (no agent made), 401 without the token, and shem inspect --url
ins=$(checked inspect 2 node scripts/inspect.mjs "$run" "${comp:-none}" 2>&1) || fail=1
echo "$ins"
# the router's GET /?calls (ticket 67) lists kept calls and the calls queued in an agent's Golem queue (read from its
# oplog, decision 502), behind its inspection gate; 401 without the token; shem calls --url
# (its listings have no bound of their own, decision 1412: a listing that never answers is stopped here as a silence,
# at the hang guard, as the run's agent look is, decision 1085)
cl=$(checked calls "$HANG_GUARD" node scripts/calls.mjs "$run" 2>&1) || fail=1
echo "$cl"
# the router's GET /?events (ticket 68) answers 501 behind its inspection gate (no process-wide stream), naming --golem;
# shem events --url exits 5; shem events counter <key> --golem reads one agent's event log lines (golem agent stream)
ev=$(checked events 2 node scripts/events.mjs "$run" 2>&1) || fail=1
echo "$ev"
# a create over HTTP puts its init where Golem's events come from (ticket 404): the created counter's agent's oplog,
# mapped as shem events --golem maps it, holds one init for the key the create answered, before the call after it
ci=$(checked create-init 2 node scripts/create-init.mjs "$run" 2>&1) || fail=1
echo "$ci"
# an actor's history (ticket 69): the router's GET /<actor>/<key>/history reads the agent's oplog (host API) behind its gate;
# shem history --url prints it; shem history counter <key> --golem maps the same oplog (golem agent oplog)
hi=$(checked history 2 node scripts/history.mjs "$run" 2>&1) || fail=1
echo "$hi"
# shem cancel (ticket 70): the router's POST .../receipts/<handle>/cancel interrupts a submitted call with Shem's own
# interruption (a running one, a stream mid-way), answers an ended one's end and a handle never submitted; shem cancel --url
cn=$(checked cancel 2 node scripts/cancel.mjs "$run" 2>&1) || fail=1
echo "$cn"
# a deleted agent's metadata and oplog are read as gone (agentGone), and Golem's 400 for its oplog is still the one
# captured in scripts/agent-gone-400.json (G44): a wording change fails here, not in a deletion run
ag=$(checked agent-gone 2 node scripts/agent-gone.mjs --server "$run" 2>&1) || fail=1
echo "$ag"
# each call's helpers are let go once it ends (ticket 10): a function's pooled worker, kept and freed of its call
# (decision 598: a worker is reused and never deleted, so "deleted or kept" is: not Failed, and its claim slot no longer
# holds the call); and each call's inbox, a slot of a pool inbox (decision 591), is freed, with deletion on or off: one
# read by a waiter, by the router, one whose router's caller went away (freed once its reader has closed it, or is
# gone, and its writer has let it go: the `writer-never-lets-go` mutant, `letGoInbox` a no-op, leaves the router's two
# held; scripts/slots-freed.mjs), and a receiving function's input slot (A.4). A function call's handle is read from its
# worker's claim slot while the call is held open on a latch (scripts/whom-held.mjs, by construction, not by timing);
# a lookup that comes back empty fails at once, naming what it looked for (its pure mutants, `--mutants`)
uuid='[0-9a-f]\{8\}-[0-9a-f]\{4\}-[0-9a-f]\{4\}-[0-9a-f]\{4\}-[0-9a-f]\{12\}'
wk="arg:{\"run\":$run}"; wkp="arg%3A%7B%22run%22%3A$run%7D"
node scripts/whom-held.mjs --mutants || fail=1
wh=$(node scripts/whom-held.mjs "$run" 2>&1) && whs=0 || whs=1
fw=$(echo "$wh" | awk '$1 == "fn" { print $2 }'); fh=$(echo "$wh" | awk '$1 == "fn" { print $3 }')
hw=$(echo "$wh" | awk '$1 == "hears" { print $2 }'); hh=$(echo "$wh" | awk '$1 == "hears" { print $3 }')
mh=$(bounded - golem agent invoke -L "ShemCall(\"$run-whom-me\")" invoke whom "$wk" me '' 2>&1 | grep -a -o "ext-$uuid" | head -1) || true
rh=$(node scripts/own-curl.mjs 30 curl -s -X POST "$H/shem/whom/$wkp/me" | grep -a -o "[a-z]*-$uuid" | head -1) || true
gh=$(curl -s -m 3 -X POST "$H/shem/whom/$wkp/wait" | grep -a -o "[a-z]*-$uuid" | head -1) || true
# (each agent found is checked; a handle not found is a failure too)
# (the waiters are not among them: ephemeral, Golem ends them, Invariant Q step 2e)
# (a function call's worker and handle; its input slot, `in:<handle>`, only for `fnlatchin`, a function that receives
# (ticket 32's A.4), freed with the calls' inbox slots (decision 591, F2))
if [[ "$whs" != 0 ]]; then echo "$wh" | grep -a '^not ok' || echo "not ok - whom-held: exited $whs: $(echo "$wh" | tail -3 | tr '\n' ' ')"; fi
calls=(); for h in "$mh" "$rh" "$gh"; do if [[ -n "$h" ]]; then calls+=("$h"); fi; done
if [[ -n "$hh" ]]; then calls+=("in:$hh"); fi
missing=""; for v in comp fw fh hw hh mh rh gh; do if [[ -z "${!v}" ]]; then missing+=" $v"; fi; done
# (an empty list is a failure named above, never run on: under `set -u` an empty array expands to nothing here)
if [[ ${#calls[@]} -gt 0 ]]; then freed=$(node scripts/slots-freed.mjs 40 "${calls[@]}" 2>&1) && sf=0 || sf=1; else freed="no slots to look for"; sf=1; fi
if [[ -z "$missing" && "$sf" == 0 && "$freed" == *freed* ]]; then echo "ok - call-slots-freed: ${#calls[@]} slots freed (a waiter's, a router's, a router's whose caller went, and a receiving call's input)"
else echo "not ok - call-slots-freed:${missing:+ no handle for$missing;} $(echo "$freed" | grep -a -v '^freed' | tr '\n' ' ')"; fail=1; fi
# (each worker kept, not Failed, and freed of its call, with deletion on or off: decision 598, a pooled worker is never
# deleted, so a function call's helpers deleted and kept are one check)
if [[ -n "$fw" && -n "$fh" && -n "$hw" && -n "$hh" ]]; then kept=$(node scripts/whom-held.mjs --freed 40 "$fw" "$fh" "$hw" "$hh" 2>&1) && ks=0 || ks=1; else kept="no worker to look at"; ks=1; fi
# (named helpers-deleted with deletion on, helpers-kept with it off: one meaning under decision 598 either way)
hk=helpers-kept; if [[ "${SHEM_GOLEM_DELETE_HELPERS:-}" == 1 ]]; then hk=helpers-deleted; else echo "skip - helpers-deleted: waits on Golem G32 and G38 (ticket 91, decision 503)"; fi
if [[ -z "$missing" && "$ks" == 0 ]]; then echo "ok - $hk: each function call's pooled worker kept, not Failed, and freed of its call"
else echo "not ok - $hk:${missing:+ no handle for$missing;} $(echo "$kept" | grep -a -v '^freed' | tr '\n' ' ')"; fail=1; fi
fi
# a caller still there is not taken for gone while Golem holds its call's inbox, its poll queued behind its writer's
# look at the lease (scripts/watch-held.mjs, the `lease-by-poll-gap` mutant)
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
# a caller that goes away has its invocation interrupted as soon as Golem ends its router, by its writer's look at the
# router (README, Disconnects; the `slow-watch` mutant; `no-writer-watch` gone with decision 509, ticket 101's)
part latency && { checked interrupt-prompt 2 node scripts/interrupt-prompt.mjs "$run" || fail=1; }
# a new call an actor watches starts its watch's gaps again: a look armed for a long call's backed-off gap is pulled
# forward, so a router Golem interrupts early in the new call is found within the new call's own gap (decision 681;
# the `watch-not-pulled` mutant)
part latency && { checked watch-new-call 2 node scripts/watch-new-call.mjs "$run" || fail=1; }
# a router's agent deleted while its call's writer watches it is gone, an answer: the call ends by the writer's look
# (decision 586; the `deleted-router-kept` mutant)
part latency && { checked router-deleted 2 node scripts/router-deleted.mjs "$run" || fail=1; }
# a function call whose run's refusing fence goes unanswered is answered Unavailable Unconfirmed, ran, never NotStarted
# (decision 596); alone on its server, as its hold stalls every call of its pool inbox
part latency && { checked router-unconfirmed 2 node scripts/router-unconfirmed.mjs "$run" || fail=1; }
# a worker whose run is interrupted while it waits in a Golem promise still finishes its invocation: it completes its
# own promises at its end (`awaitOwn`, G52; the `own-promises-kept` mutant); a function's own await, which Shem cannot
# see, leaves its worker Suspended (G52, the guide); each interrupted within the watch's bound; and no call is given to
# that left worker while Golem does not say it is idle (await-watch-reuse, ticket 164; the `closing-ignored` mutant)
part latency && { checked await-watch 2 node scripts/await-watch.mjs "$run" || fail=1; }
# a started function call whose worker freezes (busy in its own code, as one frozen in a host call is) is answered
# Unavailable Unconfirmed at the mid-call bound, as the inbox's own times show; a live call longer than it is never cut
# (ticket 81, decision 719; scripts/mid-call.mjs, live mutant `mid-call-unbounded`); its slack is for a server running
# nothing else, as leases.mjs's is
part latency && { checked mid-call 4 node scripts/mid-call.mjs "$run" || fail=1; }
# a worker whose oplog holds its beater's `Cancelled` (the run's end ends the beat's timer, ticket 146) is interrupted
# and resumed at three points, after the cancel, after the beater's join, and crashed idle before a later invocation, and crashed (Golem's simulated crash) after the cancel: each replays and answers
# its call and its next, never hanging (G69's record, decision 697; scripts/beat-replay.mjs)
part latency && { checked beat-replay 4 node scripts/beat-replay.mjs "$run" || fail=1; }
# a router holding a call waits on nothing but its polls: its wakes of a producer that waited for room forked and sent
# through the sender, a wake that fails offered again until the producer writes, a failure it meets written once the
# call is over (ticket 145; scripts/wake-paths.mjs, live mutants `wake-inline`, `room-offered-once`, `fork-failed-held`)
part latency && { checked wake-paths 9 node scripts/wake-paths.mjs "$run" || fail=1; }
# the writer's watch, event first: a reader's close tells its writer, which lets the inbox go at once; a call that never
# ends is looked at a backed-off number of times, one look armed at a time (src/watch-pace.ts; mutants `no-event`,
# `no-backoff` and `closed-clears-watch`, decision 701)
part latency && { checked watch-events 4 node scripts/watch-events.mjs "$run" || fail=1; }
# a function's triggerAt, from a function in a worker agent, is a Golem scheduled invocation (ticket 14): it runs at its
# time after its caller's agent is deleted, once, with its key; a run that crashes is carried on to its end
if part shared; then
ta=$(checked trigger-at 2 node scripts/trigger-at.mjs "$run" "${comp:-none}" 2>&1) || fail=1
echo "$ta"
# through the router, a call with Prefer: respond-async and Trigger-At is kept by Golem until it runs (tickets 21, 25):
# a function's and an actor method's, its caller gone at once; respond-async alone sends it now; the refusals. Its
# bound: the hang guard plus its derived wait, its calls' lead, the hang guard too (`--waits`, ticket 294)
waits=$(SHEM_GOLEM_HANG_GUARD=$HANG_GUARD node scripts/http-trigger-at.mjs --waits) || exit 1
tr=$(SHEM_GOLEM_HANG_GUARD=$HANG_GUARD checked http-trigger-at "$(awk -v g="$HANG_GUARD" -v w="$waits" 'BEGIN { print g + w / 60000 }')" node scripts/http-trigger-at.mjs "$run" 2>&1) || fail=1
echo "$tr"
# a worker whose history holds a run's cancel await, completed by the run's own end, interrupted inside a later run and
# resumed with no snapshot: its run ends (the replay hang, the bug package's G69), and every such await returned right
# after its completion, no host call between (decision 692's order; scripts/await-dropped.mjs)
ad=$(checked await-dropped 8 node scripts/await-dropped.mjs 8 2>&1) || fail=1
echo "$ad"
# a failed completion of a worker's own promise traps its invocation and never reaches its JavaScript, so an own
# await is never left blocked by one (ticket 138, decision 718; scripts/complete-trap.mjs, mutant `complete-returns`)
ct=$(checked complete-trap 3 node scripts/complete-trap.mjs "$run" --mutants 2>&1) || fail=1
echo "$ct"
# an outside caller's streaming call, short and past an ephemeral agent's 60 s wait (G27), answers as on every provider
# through every path a user has: `shem call` (in process and --url), the router's HTTP stream, Golem's REST API and a
# generated bridge (the waiter's stream and invoke), and Golem's CLI with the waiter's invoke; live where it streams.
# Golem's CLI refuses the ephemeral waiter's stream (G39), the one path lost: probed and said. (scripts/stream-paths.mjs,
# which took long-call's place; the `waiter-awaits-promise` and `router-buffered` mutants)
sp=$(checked stream-paths 5 node scripts/stream-paths.mjs "$run" 2>&1) || fail=1
echo "$sp"
# a helper reads its durable holder's oplog whole, entries Golem's page omits for their size included: each fetched
# by type alone (Golem's per-entry route answers 404, G40), and no helper Failed on one (scripts/oplog-page.mjs, P4;
# scripts/oplog-page-check.mjs's mutants)
op=$(checked oplog-page 3 node scripts/oplog-page.mjs "$run" 2>&1) || fail=1
echo "$op"
# no closing trigger failed in the shared part's checks so far: each failed release, close, leave, letGo, unsent or end
# toward a helper is logged and counted in its component's log "closing-failed" (`closingFailed`; never
# swallowed, oplog-page-check's rule 5 and its `closing-swallowed` mutant)
# (each component's log read from the CLI, shem-other's router serving none, untraced on purpose; a probe's own closing
# failure read first, so the check is shown to catch one; with the old phase run, calls to agents on its revision,
# built from the earlier Shem, excluded by revision and counted: scripts/closing-log.mjs)
cf=""; for lt in ShemLog ShemOtherLog; do
  n=$(node scripts/closing-log.mjs "$lt" "$run" "${old:-}" 2>&1) || cf+=" $lt: $(echo "$n" | grep -a -v '^#' | tr '\n' ' ')"
  echo "$n" | grep -a '^#' || true
done
if [[ -z "$cf" ]]; then echo "ok - closing-none-failed"; else echo "not ok - closing-none-failed:$cf"; fail=1; fi
# a timed trigger is kept where it runs (ticket 71, decision 504: an actor's timers, a function's timed worker): its 202 carries the reference and
# Shem-Timer; POST .../timers/<id>/cancel drops a pending one (it never runs), answers false for one fired, cancelled
# before, never made or another target's, races its firing with exactly one outcome; shem trigger --at / timers cancel --url
tm=$(checked timers 10 node scripts/timers.mjs "$run" "${comp:-none}" 2>&1) || fail=1
echo "$tm"
# a router-made timer is kept in its actor's snapshot with its id (decision 504): recovered from the snapshot, the
# actor cancels one by its id and fires the other once
tss=$(checked timers-snapshot 2 node scripts/timers-snapshot.mjs "$run" 2>&1) || fail=1
echo "$tss"
# a call of a function that does not receive holds no input slot, and its cancel, through the promise its worker awaits,
# interrupts it promptly, its worker suspended or not (ticket 32's A.4)
fc=$(checked fn-cancel 3 node scripts/fn-cancel.mjs "$run" "${comp:-none}" 2>&1) || fail=1
echo "$fc"
# what an actor sends a function call before its worker says its input slot is kept within the bound a caller is
# held to, a turn past it waiting, and every element then sent, in order (decision 593)
ei=$(checked early-input 2 node scripts/early-input.mjs "$run" "${comp:-none}" 2>&1) || fail=1
echo "$ei"
# calls of another Shem protocol no one waits for, each kind refused by name and dropped, the agent serving (decision 570)
pr=$(checked protocol-refusals 3 node scripts/protocol-refusals.mjs "$run" "${comp:-none}" 2>&1) || fail=1
echo "$pr"
# a created id never created, looked up or called above (through a waiter, the router, a function's worker, another
# component's actor type), leaves no agent behind (ticket 24): Golem made one to address it, and it stayed
ng=$(node scripts/helpers-gone.mjs "${comp:-none}" 40 "ShemWorkspace(\"create:never-made-$run\")" "ShemWorkspace(\"create:never-http-$run\")" \
  "ShemHrcounter(\"create:never-$run\")" "ShemHrcounter(\"create:never-$((run + 500))\")" "ShemHrcounter(\"create:never-t25-$run\")" 2>&1) || true
ngo=$(node scripts/helpers-gone.mjs "${other:-none}" 40 "ShemOtick(\"create:never-$run\")" 2>&1) || true
if [[ -n "$comp" && -n "$other" && "$ng $ngo" != *left* && "$ng $ngo" == *gone* ]]; then echo "ok - never-created-leaves-nothing"
else echo "not ok - never-created-leaves-nothing: $(echo "$ng $ngo" | grep -a -v '^gone' | tr '\n' ' ')"; fail=1; fi
fi
# agents made on the earlier revision, left there by a deploy that skips the agents' updates: each answers on its own
# code, its revision left as it was (no request moves it, decision 509); then the deploy's move of them moves both
if ! part old; then :
elif echo "$oldmade" | grep -a -qx "made old agents for $run" && echo "$oldmade" | grep -a -qx "made the skew build's agent for $run"; then
  oa=$(checked old-agents-check 6 node scripts/old-agents.mjs check "$run" "${comp:-none}" "${other:-none}" 2>&1) || oafail=1
  [[ "${oafail:-0}" == 1 ]] && fail=1
  echo "$oa"
else echo "not ok - old-agents: $(echo "$oldmade" | tr '\n' ' ')"; fail=1; fi
# one run heard: a streaming function call (and one that receives, and one an actor forwards) cut off mid-stream, its
# worker or the actor interrupted while it computes and resumed (each cut proven by its oplog), is heard as one run:
# each element once, then its end (Golem recovers an agent by replaying its oplog, so the call goes on and never runs
# again; a simulated crash is not used: it leaves no evidence that it ended anything)
part shared && { checked rerun-once 2 node scripts/rerun-once.mjs "$run" || fail=1; }
# a fresh key a turn draws is drawn again the same when the turn is replayed from its oplog (`freshKey`, from
# crypto.randomUUID, which Golem must record; ticket 32's fix 1; mutant `fresh-unrecorded`)
part shared && { checked fresh-key-replay 2 node scripts/fresh-key-replay.mjs "$run" || fail=1; }
# every end a user's code can end with is answered by the router with the status of decision 635's shared table
# (code/shem/test/end-parity.json): 200, 422, 409, 500, and 500 for each Unavailable passed on (scripts/end-parity.mjs)
part shared && { checked end-parity 1 node scripts/end-parity.mjs "$run" "${comp:-none}" || fail=1; }
# a router's send to an actor goes through its component's sender, awaited and bounded: one never answered holds the
# router at most its request's budget (500 Unavailable, ran true, decision 635), and one given up on ends its call,
# its interrupt reaching the actor after it, its later elements never sent (README, Behaviour worth knowing; about 3.5 minutes, so in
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
# answered within 60 s (deploy-loads); and a deploy that fails, is signalled, or cannot delete its loader switches
# forward first, within its bounds (last, as it deploys new revisions; see README, Deploy)
# (each deploy check builds and patches in a copy of the package, scripts/tree-copy.mjs, ticket 32's R10: every server
# part, not only this one, is judged by code/ as it was before it, scripts/per-part.mjs; its mutants in the setup. The
# deploy parts are snapped here too, for a parallel run's share, which per-part.mjs does not start)
part deploy && node scripts/tree-copy-check.mjs --snap "${TMPDIR:-/tmp}/tree-snap-deploy-$run.json"
# (PLAIN=1, `golem deploy` alone, reports no load, so deploy-nothing-held-after could not make its case; DEPLOY=<script>
# deploys with another script: both are by-hand modes, refused here by name, ticket 318)
if part deploy && { [ -n "${PLAIN:-}" ] || [ -n "${DEPLOY:-}" ]; }; then echo "not ok - deploy-check: PLAIN or DEPLOY is set (${PLAIN:+PLAIN=$PLAIN }${DEPLOY:+DEPLOY=$DEPLOY}): by-hand modes, never in the deploy part (ticket 318)"; fail=1
else part deploy && { checked deploy-check 4 node scripts/deploy-check.mjs || fail=1; }; fi
# `shem deploy golem` (ticket 76): this app deployed with the command (scripts/cli-deploy.mjs: the report, a second
# deploy moving agents with traffic held, --skip-agent-updates, --plan, an agent left behind exiting 1, no server
# exiting 3), and an application of `shem init`'s with no golem.yaml, its component generated
# (scripts/cli-deploy-generated.mjs: golem.yaml written once, called through the router, a method changed and deployed
# again, the deployments listed, a failed start, and `shem rollback golem` across a state Schema change)
part deploy && { checked cli-deploy 4 node scripts/cli-deploy.mjs || fail=1; }
part deploy && { checked cli-deploy-generated 8 node scripts/cli-deploy-generated.mjs || fail=1; }
# `shem ... --provider golem-local --golem-server` (ticket 57; scripts/cli-local-golem.mjs on this run's server):
# call, create, submit and trigger as on memory, keys and receipts kept across commands, and serve answering --url
# commands, and an unchanged app deployed once, a changed one again (ticket 558, CLI-GLS5; its standalone case, a
# throwaway server of its own, runs only when the script is run alone)
part deploy && { checked cli-local-golem 4 node scripts/cli-local-golem.mjs || fail=1; }
part deploy && { node scripts/tree-copy-check.mjs --same "${TMPDIR:-/tmp}/tree-snap-deploy-$run.json" "the deploy part" || fail=1; }
# the tree guard's live mutant deploy-in-package (ticket 318): this app deployed again from the package folder itself
# (the run's scratch folder unset, so scripts/deploy.mjs deploys where it runs) must fail tree-unwritten, Golem's check
# writing its managed files here; they are deleted after, so the part's own snapshot is as it was
deploy_in_package_mutant() {
  local snap="${TMPDIR:-/tmp}/tree-snap-deploy-mutant-$run.json" out said
  node scripts/tree-copy-check.mjs --snap "$snap" >/dev/null || { echo "not ok - tree-unwritten mutant deploy-in-package: no snapshot"; return 1; }
  # (Golem's npm-install marker made current here first, ticket 504: without it, in a package never built in place,
  # Golem's build runs npm install, which writes package-lock.json and node_modules/.package-lock.json again, same bytes
  # and a new mtime, and the part's snapshot fails on them after this mutant's managed files are gone; the marker lives
  # in golem-temp/, which the snapshot leaves out. Golem not taking it is said, not left to fail the part later.)
  node scripts/build-markers.mjs --npm-current . >/dev/null || { echo "not ok - tree-unwritten mutant deploy-in-package: its npm-install marker not written"; return 1; }
  if ! out=$(env -u SHEM_GOLEM_SCRATCH_APP node scripts/deploy.mjs -L --skip-agent-updates 2>&1); then
    echo "not ok - tree-unwritten mutant deploy-in-package: its deploy failed: $(printf '%s' "$out" | tail -3 | tr '\n' ' ' | cut -c1-300)"; return 1
  fi
  if printf '%s' "$out" | sed 's/\x1b\[[0-9;]*m//g' | grep -qE 'Detected (dependency changes|missing node_modules)'; then
    echo "not ok - tree-unwritten mutant deploy-in-package: Golem ran npm install in the package, the npm-install marker of scripts/build-markers.mjs not taken (has Golem's marker scheme changed?)"; node -e 'import("./scripts/scratch-app.mjs").then((m) => m.deleteManaged())'; return 1
  fi
  # (its verdict line alone: --same says its snapshot's size on a line of its own, f318b; caught only by a failing one)
  said=$(node scripts/tree-copy-check.mjs --same "$snap" "the deploy-in-package mutant" | grep -E '^(not )?ok - tree-unwritten')
  case "$said" in
    "not ok - "*) ;;
    *) node -e 'import("./scripts/scratch-app.mjs").then((m) => m.deleteManaged())'
       echo "not ok - tree-unwritten mutant deploy-in-package: not caught (${said:-no verdict})"; return 1 ;;
  esac
  node -e 'import("./scripts/scratch-app.mjs").then((m) => console.log(m.deleteManaged().join(", ")))' >/dev/null || { echo "not ok - tree-unwritten mutant deploy-in-package: its managed files not deleted"; return 1; }
  echo "ok - tree-unwritten mutant deploy-in-package caught: ${said#not ok - }" | cut -c1-400
  return 0
}
part deploy && { deploy_in_package_mutant || fail=1; }
# a call's writer keeps watching its reader across its own move: hang calls under way while a deploy moves their
# actors, their callers gone after, are each interrupted by a look of the moved actor's at their router (its own
# deploy: the guard part, on a server of its own in a parallel run, after the deploy part in npm test; the
# `readers-not-kept` mutant)
part guard && { checked watch-moved 3 node scripts/watch-moved.mjs "$run" || fail=1; }
# an actor whose agent Golem left Failed (an invocation of it failed, made to, traced) is answered its typed end, 503
# Unavailable NotHosted, never the router's 500 (scripts/failed-agent.mjs, ticket 489; the `failed-agent-500` mutant);
# after watch-moved, so that no deploy meets the Failed agent
part guard && { checked failed-agent 3 node scripts/failed-agent.mjs "$run" || fail=1; }
# ticket 13: deploys with work in flight (scripts/deploys.mjs builds and deploys four versions of its actors in turn,
# each `golem build` and deploy silent for up to a few minutes, then v1 again)
part deploys && node scripts/tree-copy-check.mjs --snap "${TMPDIR:-/tmp}/tree-snap-deploys-$run.json"
part deploys && { checked deploys 10 node scripts/deploys.mjs "$run" || fail=1; }
part deploys && { node scripts/tree-copy-check.mjs --same "${TMPDIR:-/tmp}/tree-snap-deploys-$run.json" "the deploys part" || fail=1; }
# the worker pool and the timer agents (decisions 598 and 599), on a server of their own started with --restartable
# (npm test's per-part.mjs, parallel.mjs's S13): every pooled worker held, one deleted by hand mid-run, exhaustion, a
# server restart (scripts/worker-pool.mjs); then 10,000 pending timed calls, one fired and one cancelled among them
# (scripts/timers-pending.mjs)
# (first, the inbox pool, decision 591: calls make no agent once warm, receipt handles never kept make none, a stale
# slot word refused and named, every slot held then a call Exhausted, every slot freed, and a pool inbox's incarnation
# and generations kept through a server restart: scripts/inbox-pool.mjs)
part pool && { checked inbox-pool 10 node scripts/inbox-pool.mjs "$run" || fail=1; }
part pool && { checked worker-pool 5 node scripts/worker-pool.mjs "$run" || fail=1; }
part pool && { checked timers-pending 5 node scripts/timers-pending.mjs "$run" || fail=1; }
# an actor's snapshots hold its state, and its state survives a server restart (scripts/snapshot-restart.mjs, ticket
# 32): on the pool part's restartable server
part pool && { checked snapshot-restart 5 node scripts/snapshot-restart.mjs "$run" || fail=1; }
# a restart is answered only once the restarted server is ready, by its own nonce: two restarts, the second held
# past its ports by SIGSTOP, each with a first call bounded (scripts/restart-check.mjs, ticket 32, window8)
part pool && { checked restart-check 5 node scripts/restart-check.mjs "$run" || fail=1; }
# a pool inbox deleted by hand under three calls (decision 592), on a server of its own: it cuts every call in that
# pool inbox (scripts/pool-inbox-deleted.mjs)
part pool-deleted && { checked pool-inbox-deleted 5 node scripts/pool-inbox-deleted.mjs "$run" || fail=1; }
# a soak of 2000 HTTP calls once the pools are warm: no agent per call, the server's RSS said (scripts/soak.mjs), on a
# server of its own, apart from the pool part's 1000 runs on one worker, so that neither's memory masks the other's
# a router's polls bounded and typed: one that fails, and one its inbox does not answer within POLL_BOUND, each end
# their call Unconfirmed (scripts/router-poll-bounded.mjs), on a server of its own, as it holds a pool inbox
part poll-bounded && { checked router-poll-bounded 5 node scripts/router-poll-bounded.mjs "$run" || fail=1; }
# an attach whose actor is in a call of 5 minutes of turns, each within the mid-call bound, answers still running at
# ATTACH_BOUND, and attached again its end; a turn that never awaits, past the mid-call bound, answers Unavailable
# naming it, never a hang (turn-past-bound, ticket 392's law);
# a stream past two bounds, its actor free, the same, its invocation running on (scripts/attach-past-budget.mjs,
# decision 517), on a server of its own: the turns keep a core busy throughout. Its progress bound is a silence bound
# (scripts/progress.mjs: no ok, not ok or # line for that long), not the part's run time, so added work adds nothing
# to it unless it adds silence. Before decision 517 its longest silence was the one attach through the turn: 302,006
# ms measured (t20, 12-19, its 504 at Golem's 300 s cut), under the 10 min kept. Now each attach says its answer, so the
# longest silence is one attach (at most ATTACH_BOUND + ANSWER_SLACK, 60 s, cut at REQUEST_CUT, 100 s) or a setup step
# (a POST bounded at 120 s): 10 min, unchanged, until golem-server.mjs measures the new longest silence to set it from
part long-turn && { checked attach-past-budget 10 node scripts/attach-past-budget.mjs "$run" || fail=1; }
part soak && { checked soak 5 node scripts/soak.mjs "$run" || fail=1; }
# (it must find agents the run is known to have made and left: a counter here, a relay in the other component, made by
# the shared part)
named=(); part shared && named=("shemgolem:effect-main/ShemCounter(\"arg:{\\\"start\\\":$run}\")" "shemgolem:effect-other/ShemRelay(\"arg:{\\\"run\\\":$run}\")")
# no agent the run made is of a helper type decision 509 removed (scripts/agent-types.mjs), read from the data
# directory; and the look sees the run's agents, those named among them, and no sender leaked (run-agents-seen)
checked run-agents-types "$HANG_GUARD" node scripts/run-agents.mjs types "$D/golem-temp/agents-before.json" || fail=1
if sw=$(checked run-agents-seen "$HANG_GUARD" node scripts/run-agents.mjs seen "$D/golem-temp/agents-before.json" ${named[@]+"${named[@]}"}); then echo "ok - run-agents-seen: ${sw#\# }"
else echo "not ok - run-agents-seen: ${sw#\# }"; fail=1; fi
exit $fail
