# Shem on Golem

The Golem provider for Shem, as a Golem application: Shem actors and
functions run inside a Golem component built with the Golem Effect SDK.

## How Shem maps onto Golem

Golem runs one invocation per agent at a time and recovers agents itself,
so (see `src/shem-golem.ts` and decision 145):

| Shem | Golem |
| --- | --- |
| an actor (definition `D`, id key `k`) | agent `Shem<D>` with id `{ key: k }` |
| one input to an actor | a `deliver(wire)` invocation that never blocks |
| the actor's state and routes | the agent's snapshot (every invocation) |
| a request to another actor | a trigger of its `deliver` |
| a function call | a pooled `ShemFunction` worker, claimed, by trigger |
| a timer (`Timer.Sleep`) | a waker's sleep; a scheduled `deliver` backs it |
| a call from outside | an ephemeral `ShemCall` waiter, polling its inbox |
| a streaming method, from outside | `shem call`, the router, a bridge (G39) |
| a call through the HTTP router | its own `ShemInbox` (`http-…`), polled |
| a submitted call (its receipt) | a `ShemInbox`, kept its retention |
| a function's timed call | an entry in a timer agent; its `run` scheduled |
| an actor method's timed call | the actor's own timers, by id |
| a helper agent whose call ended | deleted through Golem's REST API |
| `Budget` | quota tokens (`budget`: reserve, then commit) |
| an actor in another component | the same agent shape, reached by name |
| recovery, retries | Golem's own |

## Use

```ts
// src/main.ts
import { host } from "./shem-golem.js"
import { counter, desk, price } from "./app.js"

host({ actors: [counter, desk], functions: price })
```

`host`'s types check that `functions` implements every function the
actors call and needs at most Golem's host services (`RetryClient`,
`QuotaClient`, ...; provide others, such as `budget`, first). Actors they
create may live in another component (`src/host-types.ts` holds the
checks), and that a loop harness's tool checks hold (no name used
twice, no tool bound to an actor whose method is not the tool's).

Shem is a dependency (`"shem": "file:../shem"`, copied by `.npmrc`'s
`install-links`); effect is pinned to the Golem Effect SDK's version
(4.0.0), which Shem accepts as a peer.

Shem runs on Golem 1.6.5 with the Golem Effect SDK
(`@golemcloud/effect-golem`) 2.0.5, the one that Golem release ships
(decision 515). Golem 1.6.5's `golem build` checks the project's
dependencies and moves its SDK to that version, installing it, and
`golem deploy` builds the same way. `shem deploy golem` and the deploy
library build first, then read the SDK installed for the application,
and refuse with exit 2 when it is not one this Shem supports
(`SUPPORTED_SDK` in deploy.mjs: this package's own SDK), naming both
versions, before anything is uploaded. Shem does not skip Golem's
check on the user's behalf. The generated component's `package.json`
carries 2.0.5, so a normal deploy's check has nothing to change.

An application module without its provider (`Cli.app(definitions,
implementations)`) needs no entry: `shem deploy golem` generates the
component with `generate` (`shem-golem/generate`, `generate.mjs`) into
the project's `.shem/deploy/golem/`, a Golem application of its own
whose `golem.yaml` includes the project's (written once by
`golemYaml`) and the permission cards made from the module's actors
(`src/cards.ts`). Its entry calls `hostApp(application)`
(`src/app-host.ts`): the actors and functions read from the module's
Layer, with a provider that collects them (as shem-cloudflare's
`hostApp`), hosted by `host` with the router at `/shem`, the helper
agents' cleanup from the environment (`cleanupFromEnv`) and the
inspection routes open to `SHEM_INSPECTION_TOKEN`. The module is
bundled first (rollup, `shem/cli` as its `cli/app.js`, `effect` left to
Golem's embedded copy), since the rest of `shem/cli` is Node's. The
folder's `package.json` pins effect to 4.0.0, so the project keeps its
own (the `shem` command needs 4.1); Golem's build manages that
`package.json`, which is why the application is rooted there. Checked
by `scripts/cli-init.mjs` (CLI-INIT-GL2 and GL3: generated, and built
with `golem build`) and, on a server, `scripts/cli-deploy-generated.mjs`.

`shem --provider golem-local` (`local.mjs`, exported as
`shem-golem/local`) generates the same component standalone into the
project's `.shem/local/golem/` (`generate`'s `into` and `standalone`:
its own `golem.yaml`, the app `<name>-local`, a throwaway server's
ports), deploys it through `deployLocal` (the one seam to the deploy:
the deploy library, called in process) to a local server,
`--golem-server`'s or a throwaway one it starts on free ports and
stops, and sends each request to the router. It deploys only a build
the server does not run (ticket 558, decision 1401): `revisionOf`
hashes the files the build is made from into the deployment's version
label (`version:` in the generated `golem.yaml`), and `deployedLocal`
reads the label of the server's current deployment from Golem's REST
API (`deploymentVersion`, deploy.mjs's `currentVersion`); the same
label deploys nothing, and another, none, one not read or a throwaway
server deploys, the note saying which.
Checked by `scripts/cli-local.mjs` (CLI-GL1 to GL6, with stand-ins for
the server, the generator and the deploy; GL6's mutants always-deploy
and never-deploy are `scripts/local-deploy-mutants.mjs`'s),
`scripts/cli-init.mjs`
(CLI-INIT-GL4: the standalone component built with `golem build`) and,
on a server, `scripts/cli-local-golem.mjs` (CLI-GLS1 to GLS3 and GLS5 with
`--golem-server`, in the deploy part on its run's server; CLI-GLS4, a
throwaway server, when the script is run alone). It says each command
as it starts and ends, with its time, so a run stopped for silence
names the command it was in (ticket 545).

## Permission cards

Each actor agent type runs under a least-privilege card derived from the
whole application (`src/cards.ts`): it may read `GOLEM_AGENT_ID` and its
own metadata (restoring an agent from its snapshot with `Snapshot.ref`
reads both, as the effect-golem README says), read the test flag
`SHEM_GOLEM_TRACE` (Golem filters `process.env` by the card, and Shem
never reads its environment through metadata, which Golem does not
filter), invoke
`deliver` on exactly the actor types it requests, creates or is requested
by (and itself, for timers), invoke the function worker only if it calls
functions, push to inboxes only if it streams, finish any inbox and
call its `lease` and `letGo`, a record's `admit` and `attached` (a
receipt's first look goes through the actor, [Deleting helper
agents](#deleting-helper-agents)), view the agents of the router and function
worker types only (`Shem…Http`, `Shem…Function`: the writer's watch on a
call's reader, [Call inboxes](#call-inboxes)), view the agents of
each type it may deliver to
(their metadata, read before a wire is sent, so that none is made for an
id that holds no actor), invoke the waker (`wake`, which brings a timer's wake-up
when it is due), invoke its component's sender's
`create` (which has the creator make an actor's agent: Each agent's
environment is its own component's, below), and read the variables its
component lists (`env` in `scripts/cards.ts`).
One actor cannot know who will call it, but the application can: its
callers are the
implementations that request or create it. A handler's trigger
(`trigger.<call>(…)`) names a declared call, so it is among the
permissions; a call triggered through the foundation (`Core`'s
`request(id).m(…).trigger()`, with no call to await it) is not: a
component lists the types such calls reach (`reaches` in
`scripts/cards.ts`), or Golem denies them. A component marked `traced`
(tests only) also lets its actors read its own test trace setting
(`traceVariable(scope)`, below), so the provider's test hooks run in
their agents when its environment sets it; without the grant an actor's
agent reads it as unset and its hooks stay inert, while the router and
the function worker, which carry no card, read it. A production
component is not marked, and its cards grant no such read: this app
marks both of its components, and its `golem.yaml` sets the trace for
the main one only. `npm run cards` prints the
cards for `golem.yaml`; `test.sh` fails first if they are stale,
whatever parts it runs.
No check writes the tree's `golem.yaml` or sources: one that strips
cards (the old part's `scripts/old-revision/apply.sh`) builds and deploys from a
copy of the
app of its own, deleted after. A check that stripped a card in place
and was killed before it put it back once left the stripped card in
`golem.yaml`, and every run after it deployed that card. Verified on a
local server: with the cards, every check passes; with the meter's
function grant removed, Golem denies its call to the worker (`Denied` in
the agent's oplog). The creator's card lets it read no variable but its
own id, and invoke `touch` on every actor type and its component's
reaper. A sender's (`ShemSender`) lets it read no variable but its own
id, view its own metadata (a sender is updated by snapshot in a deploy,
and without that every load of its snapshot is denied), invoke
`deliver` on every actor type, and invoke `run` on its component's
function workers (it sends a function call's run, by trigger, for a
router or an actor). Other helper agents keep Golem's default card. That
includes `ShemFunction`, which runs function implementations: model calls
and tools do their I/O there, so restricting it is the application's
call (a card per worker, in `golem.yaml`), not one Shem can derive.

The cards-calls check (`scripts/cards-calls-check.mjs`, in `test.sh`'s
setup part, no server) checks the other way round: every method of
another agent type that a carded holder (an actor's agent, a sender, a
creator) can reach a call to is granted in its card. A call Golem's card
refuses is never dispatched, and a trigger's refusal is swallowed: a
starter's ungranted `settle` on its input agent (before decision 591)
once left that agent Idle for good. With the TypeScript compiler's
parser and binder, it finds each client of an agent type (`X.client.get(`, `inboxOf(…)`,
`agentOf(…)`, a reflective reaper) and follows it to the methods called
on it (`c.m(`, `c.m.trigger(`, `c.method("m")`, through wrappers such as
`inboxCall(f)`, or kept once made, `c ??= yield* client`, as a run's
loops keep theirs, ticket 146), refusing any client it cannot follow. A holder reaches
what its root region (the actor host's `implement`, the sender's or
the creator's definition) references, closed transitively over the
provider's named functions. Two refinements cut that over-approximation,
with no exemption: a parameter that defaults to `false` (`viaSender`)
cuts the branch it guards while every reached call leaves it so, and
capability gates cut the code only an actor that calls functions, or
streams, runs, for an actor without that capability (read from the
application, `npm run cards -- --capabilities`). One exemption, with its
reason and the source text it rests on: the creator's `read` of its own
component's inbox, which `inboxMade` never asks it to make. It checks
1,756 (holder, type, method) pairs, and its mutants (`--mutants`) must
each be refused: ShemDesk's `inRelease` grant on its input slot removed,
a `settle` on a function's worker added where every actor reaches it
(directly, and through a new function), a client handed on as a value,
a kept client's `settle` and the kept client handed on as a value,
the flag set, a gate's anchor lost, a capability an actor lacks, and
the exemption's premise gone.

### Each agent's environment is its own component's

Golem gives an agent that a call makes (a call to an agent that does
not exist yet) the variables its caller may read under its card, less
Golem's own (`GOLEM_AGENT_ID`, `GOLEM_COMPONENT_ID` and the like, which
Golem sets afresh for each agent). It keeps them, ahead of the
variables its own agent type has from its component's `env` in
`golem.yaml`, which fill in only what the caller's lack. This is from
Golem's worker executor source (`wasm_rpc`'s `create` takes the
caller's filtered `get_environment`, `worker_proxy` starts the new
agent with it, and `merge_agent_env_with_default_env` puts it first),
read on 2026-12-15 at commit `020e2b230`. Runs agree
(`router-own-environment`, below). So an actor whose agent another
component's router made read that component's values of the variables
both set. On every other provider an actor reads its own deployment's
environment.

Shem therefore never makes an actor's agent by a call that passes
variables. Before an agent's first wire to an actor's agent, it has that
agent made, if it does not exist, by its component's creator
(`ShemCreator`, `ShemOtherCreator` for `other`: an ephemeral helper
whose card lets it read no variable but its own id). The creator touches
the agent (`touch`, which does nothing) and deletes nothing, itself
included. Nothing awaits it: the caller awaits its component's sender
for the agent (`Sender`'s `create`, `makeInbox` for an inbox), bounded
(`FIRST_START`, or a router's request deadline), and the sender triggers
the creator and looks for the agent in Golem's metadata every 20 ms
until it is there or `CREATE_VISIBLE` has passed. Not there in time, the
caller's call fails `NotStarted` (Unavailable, not sent; a router
answers 503, `ran: false`). An awaited call to the creator would be
G38's and G30's shape: Golem retries an awaited call whose callee is
deleted during it, making it again and running the method from its
start, and a retry that meets the deletion aborts the server (G32); and
a durable agent stopped while it awaits an ephemeral one that then
finishes hangs for good. `scripts/q-gate.mjs` (rule 12) refuses, from
the source, any use of the creator's client but a trigger and any deletion
in the creator (with mutants of each, each caught only by its own
rule's refusal, rule 12, after a control; ticket 114). The sender's card views every
actor type and the other components' inboxes, for that look; an actor's
card grants no such read. A router or another helper first looks the
agent up itself and asks the sender only for one not yet made; an actor
asks the sender. Each agent remembers the 1,024 agents it used last that
it knows exist (`MADE_KNOWN`), so it asks once for each while it
remembers it. One it has forgotten is asked about again, which makes
nothing: the creator's `create` of an agent that exists only touches it
(`creator-again`). The creator is the sender's component's; it passes
nothing, so which component's it is does not matter. An actor's agent
therefore gets no variables from any caller, and reads its own
component's, as an agent an HTTP request or `golem agent new` makes
does. The variables an actor may read are the ones its component lists
(`cards`' `env`, beyond the id Golem gives each), and the values are its
own component's. They are the values when its agent first started. Golem
records an agent's environment read in its oplog and replays it, also
after an automatic update. So a value changed in `golem.yaml` reaches
only agents made after the deploy, and a rotated token belongs in
Golem's typed secrets, not in `env`.

Every sender goes through it: a router (`sendWire`), an actor (a wire
to an actor address), a function's worker (its client's calls), the
CLI's call keeper (`ShemCall`'s `invoke` and `stream`), and a
submitted invocation. The only agents Shem makes across components are
actors' agents and inboxes. Every other helper (worker, reaper,
waker, watcher, call keeper, record) is of the component that
makes it, named by its scope.

An inbox is where an actor answering a call pushes its elements and its
end. When the inbox is another component's, Golem would make it with
that actor's variables if the push came first, or if it came after the
inbox was deleted (its caller gone, its invocation interrupted). So its
reader makes it first (`inboxFirst`, a `read`) before it gives the
inbox as a call's reply-to: a router for a call's own inbox (a pool
inbox it polls first anyway), a function's worker, and `ShemCall`. And
the reply-to says so (`made`). Until the call's end the pusher needs
nothing more. After it sends the call's end (`inboxDone`), a push, such
as a late element, has the inbox made by the pusher's own component's
creator, through its sender (`inboxMade`, the sender's `makeInbox`, the
creator's a `read`), as for an
actor's agent; so does any push to an inbox its reader did not mark
made. A pool inbox and a submitted invocation's record need none: each
is made before its call is sent and never deleted. A call's inbox is a
slot of one of its component's pool inboxes (`pool.inboxes` agents of
`pool.slots` slots, 16 of 64 by default), addressed by (agent,
incarnation, slot, generation, handle) (decisions 591 and 592). A write
or read addressed to an earlier call of its slot, or to another
incarnation of its pool inbox (one deleted by hand and made again), is
refused and never delivered. It is named in ShemLog `inbox-stale`, with
the agent, the slot, the write's incarnation, generation and handle,
the slot's own incarnation and generation, and the reason
(`incarnation` or `generation`). A router's poll (`src/poll-within.ts`,
decision 709) that is refused is asked once more; refused again, the
router reads the inbox's metadata once (never after a poll that
answered), and an inbox no longer there ends the call naming its
deletion. Otherwise, as in the window while Golem deletes the inbox,
which its metadata cannot show (G72), the call ends naming the poll's
failure. Either way it is `Unconfirmed`, `ran: true`; the naming is best
effort. `scripts/poll-within-check.mjs` (setup) checks each branch with
fake polls and reads, and its five mutants, since that window cannot be
held live (a call into an agent being deleted aborts the server, G32);
pool-inbox-deleted accepts exactly the two forms and says how often each
is seen. With every slot held for the
first-call bound, a call ends `Unavailable`
`Exhausted{resource: "inbox", limit}` (503 with `Retry-After` over
HTTP), and is never given an agent of its own. It is `Exhausted` only
once every pool inbox was heard holding every slot, and no round of
claims starts that cannot finish before the bound, the last round's
measured time counted (`src/claim-step.ts`, decision 666,
`scripts/claim-step-check.mjs` in the setup): a claim the bound cuts
before every inbox was heard ends the call `NotStarted`.
`scripts/inbox-pool.mjs`,
first in the pool part (decision 609), checks:

- `inbox-per-call`: 100 calls once the pool is warm make no inbox,
  worker or input agent, and from the first call on, before the warm,
  no call leaves an inbox or input agent of its own, checked after each
  call, so a call that makes one fails at once by count (mutant
  `claim-own-agent`); a count that differs names each agent added,
  removed or listed more than once (`scripts/listing-diff.mjs`, in the
  setup part, mutants `diff-by-set` and `added-only`). Its 64 warming
  latches are released when it fails too, so a failure there does not
  fill the pool for the checks after it. Its note poll asks again
  after a 409 interrupted, the router's budget end, as after a 503
  (ticket 452, decision 1087). Its 60 pairs of
  calls take about 8 min, most of it the agent listing after each call
  (about 3 s), so it says each pair's times as it goes, and only a pair
  that is itself stuck can trip golem-server's progress deadline
  (decision 704);
- `receipt-gets`: 100 re-attaches to receipt handles never kept make
  no agent (mutant `empty-record-back`);
- `slot-stale`: a late word to a slot's earlier call, or to another
  incarnation, is refused and named in `inbox-stale` (mutants
  `slot-gen-unchecked` and `stale-unlogged`);
- `slot-exhausted`: with all 1024 slots claimed by hand, a call ends
  503 `Exhausted` at its bound, then runs once one is freed (mutants
  `inbox-exhausted-at-once` and `inbox-fallback`);
- `slot-leak`: every slot is free within 60 s of the last call
  (mutant `slot-never-freed`);
- `pool-inbox-restart`: a slot held through a server restart; the pool
  inbox keeps its incarnation and the slot its generation, an earlier
  generation's word is refused, and the call's release frees it (mutant
  `incarnation-unsnapshotted`).

`scripts/soak.mjs`, the soak part on a server of its own (decision 612),
makes 2000 HTTP calls, 8 at a time, once the pools are warm: half an
actor's method, half `price`, a function that makes no agent. Every
agent type's count, the app's own included, is unchanged after each
batch of 250, and the server's RSS over the soak is said
(golem-server.mjs's samples, `SHEM_GOLEM_RSS_LOG`; mutant
`claim-own-agent`). `scripts/worker-pool.mjs`'s `pool-worker-replay`
runs 1000 calls of `price` on one worker, says the server's RSS over
them per 1000 runs, then interrupts and resumes the worker, and says
how long its replay took. It reads the worker's oplog a page at a time
and keeps only counts. `pool-worker-replay-bound` holds that to
750 ms only on Golem 1.6.5 or later, and is skipped "waits on G61
(ticket 112)" before.

`scripts/router-poll-bounded.mjs`, the poll-bounded part on a server of
its own (decisions 614 and 615), checks that a router's poll never ends
its call in the router's 500. `router-poll-failed` fails one poll
(traced only: `x-shem-test-poll-fail`), and the call ends `Unconfirmed`
with the failure in its detail (mutant `poll-failure-500`).
`router-poll-bounded` holds the pool inbox past `POLL_BOUND`, 50 s
(provisional), before the first poll (traced only:
`x-shem-test-poll-held`), and the call ends `Unconfirmed` "did not
answer a poll" no sooner than the bound and within 15 s after it
(provisional; mutant `poll-unbounded`, an unanswered poll asked again
for good). A run's end says the slowest
router poll it kept (`golem-server.mjs`, ShemLog `poll-slow-<k>s`, each
poll of 1 s or more, traced), the measure for `POLL_BOUND`. The script
makes those logs after its deploy. A router writes its slow polls only
once its call's end is in, never while it holds the call (ticket 139). Every one
wait of a router stays within Golem's ephemeral wait (`EPHEMERAL_WAIT`,
60 s, G27) less `EPHEMERAL_MARGIN` (10 s): a router is ephemeral, Golem
traps one whose single wait asks for longer at once, so every routed
call would end 502, and it bounds such a poll with its own 60 s
timeout, which a router's timer at 60 s raced by milliseconds. So an
ephemeral agent's one wait is at most `ROUTER_WAIT`, `EPHEMERAL_WAIT -
EPHEMERAL_MARGIN`, 50 s, and `POLL_BOUND` is that (60 s before decision
705). `scripts-check.mjs` holds `ROUTER_WAIT`, `POLL_BOUND`,
`ATTACH_BOUND` (50 s) and `REQUEST_BUDGET` (40 s) within it, and
`FIRST_START` at least a quarter over the longest start measured
(`FIRST_START_MEASURED`, 46.4 s), with a mutant for each constant
(`router-wait-over-margin`, `poll-over-margin`, `attach-over-margin`,
`budget-over-margin`, `margin-gone`, `first-start-thin`; decisions 703,
705 and 706). The checks read these bounds from the source
(`scripts/src-bounds.mjs`).

The bounds, and which agent waits each (decision 706):

| Bound | Value | Waited by |
| --- | --- | --- |
| `EPHEMERAL_WAIT` | 60 s | Golem's limit on one ephemeral wait (G27) |
| `ROUTER_WAIT` | 50 s | the longest one wait of an ephemeral agent |
| `POLL_BOUND` | 50 s | a router's or waiter's poll of its inbox |
| `ATTACH_BOUND` | 50 s | one attach request |
| `REQUEST_BUDGET` | 40 s | a routed request in all |
| `FIRST_START` | 60 s | a first start in all, in one wait or several |

A first start takes its form from its caller (`started*` in
`src/shem-golem.ts`). A durable agent (an actor, a function's worker)
waits `FIRST_START` in one wait (`startedDurable`). An ephemeral agent
waits by its deadline, never more than `ROUTER_WAIT` at once
(`startedWithin`). A first call it may ask again (the creator's `touch`
and inbox `read`, a waiter's claim of its inbox slot) is asked in such
waits until `FIRST_START` in all (`startedStepped`). Every shared path
takes its bound as a required `by`, a deadline or `DURABLE`.
`scripts-check.mjs`'s `first-start-forms` holds that no code an
ephemeral agent runs (the reaper, the creator, the waiter and the
router, and every provider function they call) calls `startedDurable`
or passes `DURABLE`, with five mutants. A routed call is bounded first
by its request's 40 s (`REQUEST_BUDGET`), which is under the longest
start measured (46.4 s). So a routed call can end `NotStarted` on a
slow first start that a durable caller would wait out. That is the
request's budget, not a race, and was so before decision 706. A
waiter's tell of a closed inbox (`~closed`) and an inbox's wake of its
producer (`~room`) wait one `ROUTER_WAIT`; past it they are dropped and
logged, and the watch acts later, or the inbox offers the wake again
(ticket 145). A router waits on neither: it forks the wake. Until then the mutant
`poll-unbounded` was a bound ten times as long: Golem trapped it at once,
so it could never show its own behaviour.

`scripts/pool-inbox-deleted.mjs`, the pool-deleted part on a server of
its own (decision 610), deletes a pool inbox by hand under three calls.
The other 15 pool inboxes are filled by hand, so the calls can only land
in that one. Each request ends within its bound `Unavailable`
`Unconfirmed`, `ran: true`, naming the inbox and its deleted incarnation
(decision 613): never the router's 500, never interrupted. A router's
poll that fails as Golem deletes the inbox is asked once more, and only
the remade inbox's refusal for that incarnation stands for it; any other
answer keeps the failure. Each call is named in `inbox-stale` with the
reason `incarnation`. The inbox Golem makes again has a new incarnation,
and a new call into it answers 200 (mutants `incarnation-unchecked`,
`deleted-pool-call-hangs` and `deleted-inbox-interrupted`). On a
failure the check prints the router's ShemLog.

A call so costs no
creator: 40 function calls to another component's actor took 307 ms at
the median, against 296 ms with no creator at all, 404 ms with an
ephemeral creator for every call's first push, and 317 ms with a
durable one of a pool (a loaded machine, 2026-12-15). One case
is still open, and the provider cannot close it: a push between the
inbox's deletion and the pusher's end, from an invocation not yet
interrupted. That push makes the inbox again with the pushing actor's
variables, because Golem has no call that does not make its target.

The other agents that Shem's own calls make, and what they read:

- A function worker, made for one call by an agent of its own
  component (its actor, its router, or a worker), gets that agent's
  view of the same component's variables, so it reads its component's
  values.
- A router's call keeper (`ShemCall`) and the helpers a router or an
  actor makes for a call (inbox, reaper, waker) run no
  application code. An inbox is made by its reader, of its own
  component, or by a creator (above), and reads only its own
  component's trace (below).
- `GOLEM_AGENT_ID` and `GOLEM_COMPONENT_ID`: Golem sets them for each
  agent.
- The test trace: read by actors (their cards permitting), routers,
  inboxes and function workers. It is named by the component's `scope`
  (`traceVariable`): `SHEM_GOLEM_TRACE` for a host with none,
  `SHEM_GOLEM_TRACE_OTHER` for `other`. The suffix is the scope in
  capitals, each character outside `[A-Z0-9_]` made `_`
  (`src/scope-suffix.ts`), since a Golem manifest accepts only such
  names; two scopes of one suffix are refused by name as the cards are
  made. The creation times' variable (`testTimesVariable`,
  `SHEM_GOLEM_TEST_TIMES_<SCOPE>`, senders only) takes the same suffix.
  The components of an application have different scopes (their helper
  agent types are named by them), so no other component's agent has
  the variable an agent reads, even an inbox made by another
  component's actor.
- `SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN` (`cleanupFromEnv`):
  read only by the reaper, which agents of its own component make, and
  which an actor's card never lets it read, so each reaper reads its
  own component's.

Variables set for one of Shem's agent types (`agents.<Type>.env` in
`golem.yaml`) are not supported: an actor's environment is its
component's, as on the other providers, which have no per-type one.
`router-own-environment` sets `APP_REGION` to `main` in the main
component and to `other` in the other one. The other component's
`region` reads it: called through the main component's router, its
agent is made for a call from that router, which may read every
variable; then, for another key, through its own component's router.
It is then called for a key of its own through each other sender of
the main component: an actor (`regionask`), a function's worker
(`fnregion`), and the CLI's `ShemCall` (`golem agent invoke`). And
`fnregions` streams the region's element through a function's worker's
inbox, for the region its own router made, so only the inbox is new.
The request carries `x-shem-test-push-first` (traced only): the worker
does not make the inbox first, and its first take waits until another
agent has made it (`madeElsewhere`, Golem's metadata read, which makes
nothing), so the region's first push always comes first. Traced, an
inbox fails its reader when it holds variables but not its component's
trace variable: Golem gave them to it from an agent that may not read
that variable, such as another component's actor whose push made it
(`ownMade`). Every read must be `other`. The main component's actors
may read `APP_REGION` too, so `regionask` has a value of its own that
Golem would pass on. Without the creator (`ensureMade` and `inboxMade`
doing nothing), the router's, the actor's, the worker's and `ShemCall`'s
read `main`. Without `inboxMade` alone, only the inbox variant failed:
the worker's call answered `{"interrupted":true}`, and the server log
shows the one worker inbox Golem made holding `APP_REGION` `other`, the
region's (2026-12-15). With the creator's card granting the read of
`APP_REGION` (a mutant), the router's read `main` too: the creator
passed on the router's value.

## Several components

Every Shem actor agent has the same shape (`Shem<Name>`, id `{ key }`,
`deliver`), so a component reaches actors of types hosted elsewhere by
name, and ids stay location transparent. Each component hosting Shem
names its helper agents with a `scope` (`host({ actors, scope: "other" })`
gives `ShemOtherCall`, `ShemOtherFunction`, `ShemOtherInbox`). This app's
`other/` component hosts a `relay` that calls the main component's
`counter`; the `cross-component` check covers it. It also hosts a
`poker`, which writes to a workspace given its id in an argument: a
component without a type's definition spells its keys by sorting their
JSON, so the hosting component respells a key through the definition and
passes the wire to the agent so named (`other-component-key`). A sender
sends an argument key's first wire directly whether or not it has the
type's definition: step 2f had kept that to types it knows, so with the
relay gone the relay's call of `counter` went nowhere and
`cross-component` answered -1 (the `creates-known-only` mutant brings
that back). Its
`otick` streams: the main component's router answers it as NDJSON, as it
does its own (`other-component-stream`), and answers 404 for an actor
type no component hosts (`unknown-actor-type`). A component names the
definitions of actor types other components host in `host`'s `remote`
(`main.ts` lists `relay`, `poker`, `otick` and `region`): its router
serves them
as `Http.handler` serves the definitions it is given, checking
method, argument and key (an actor type a component neither hosts nor lists is
404 there, as one `Http.handler` is not given), and its function
implementations resolve them. It also hosts `ohang`, whose call never
answers, behind a router of its own, `ShemOtherHttp` at `/shem-other`,
and `osamekey`, ticket 126's same-key actor, under a table of calls by
key that keeps 2 calls and ends of at most 256 bytes (`callTableBounds`,
ticket 118): the window, "ran" and the watermark (`scripts/same-key.mjs`'s
GSK4, GSK9 and GSK10).
That router runs without its trace (`SHEM_GOLEM_TRACE_OTHER`), so
`router-cancel-untraced` checks that a router that is not traced
ignores the test headers. Its `region` reads a variable both components
set (`router-own-environment`, Each agent's environment is its own
component's, above). A multi-component Golem app keeps one source
directory and `tsconfig.json` per component and shares the root
`package.json`.

## Functions

Each function call runs on one of its component's pooled `ShemFunction`
workers (decision 598; Effects and streaming functions alike, through Shem's
`executeCall`). There are `pool.workers` of them (64 by default),
`ShemFunction("w-3-<j>-<i>")`, each claimed through slot `i`
of its claim agent `ShemInbox("wpool-3-<j>")` (8 slots each) before its run
is sent: the starter asks the claim agent its call's handle hashes to, then
the others. A pooled worker comes into being with its first run, so a
header can name one not yet made. The run carries its address (claim
agent, incarnation, slot,
generation, the worker's incarnation); the worker refuses one of another
incarnation, or of a generation not past the last it accepted from that
claim agent (ShemLog `worker-stale`), asks its slot before it runs
(`wBegin`), and frees it at its end (`wDone`). That last word comes from
inside the run's invocation, which Golem may not finish: it keeps an
invocation open while a promise await it started is pending (G52), and
a function's own await, left by an interrupt, is one Shem cannot see.
A run sent to that worker would queue behind it and never begin (ticket
164: MC-7's call waited 180 s for its cut, and the 503 `NotStarted` answers
of lm2 and fl9 were routers' calls fenced at 35 s behind such a
worker). So a slot freed by `wDone`, or whose call the watch ended, is
marked `closing`, and a claim reads its worker's metadata (one host
call, 1.4 ms at the median) and takes the slot only if Golem says the
worker is idle or gone; else it passes the slot by. Past `WORKER_CLOSE`
(60 s, as `FIRST_START`; a worker's closing work after its last word is
a few host calls) the worker is left, named in ShemLog `worker-left`,
and the slot moves to a fresh name, as at a retirement. A left worker
is never deleted (decision 503): the bound is one agent for each run
that leaves its invocation open, which only a function that breaks the
guide's rule on its own promises does. `await-watch-reuse`
(`scripts/await-watch.mjs`, the latency part) checks it: after the user
case leaves its worker suspended, as many `fnsleep` calls as the pool
has workers, at once, each answered 200 within the router's
`REQUEST_BUDGET` plus 1 s, and none given to the left worker (its oplog
has no invocation after the user's run); mutant `closing-ignored`.
The claim agent's watch,
every 3 s while a slot is held, ends a begun run whose worker Golem no
longer has `Unconfirmed`, and one not begun within 180 s `NotStarted`. With
every slot held for its bound, the call ends `Unavailable`
`Exhausted{resource: "worker", limit}` (503 with `Retry-After` over HTTP),
by the same rule as the inbox pool's (`src/claim-step.ts`).
A worker is retired after `WORKER_RETIRE` (1000) runs (ticket 32): its
last run's address says so, the worker deletes itself after that run's
closing work (behind `deleteHelpers`, decision 503; off, it is left, ticket
91), and its slot moves to a worker of a fresh name,
`ShemFunction("w-3-<j>-<i>-r<k>")`, in the turn that frees it, so no claim
reaches the retired one. A worker left in an invocation Golem never
finishes (G52, above) moves its slot the same way, after
`WORKER_CLOSE`, but is not retired: it is left, named in ShemLog
`worker-left`, and never deleted. So beside the retired workers the pool
leaves one agent for each run whose Golem invocation stays open.
Why 1000: Golem keeps every oplog entry of a live agent, none trimmed
behind its snapshots (G33). Measured on 1.6.5, a pooled worker keeps
about 3.3 KB a run, compressed (142 chunks of 1024 entries after 1000
runs, 3.3 MB, the first still kept after 33,388 snapshots).
Its replay is being measured again: the first curve was read from
snapshots that saved nothing (G66), so it does not stand. So 1000
runs bound one worker to about 3.3 MB and a full pool of 64 to about
210 MB, and spread the cost of making a worker again over 1000 runs.
`pool-worker-retire-race` (the claim right after a retirement runs on the
fresh worker, and the retired one is deleted; mutant `retire-same-name`)
and `pool-worker-retired-storage` (after twice 1000 runs every worker of
the slot keeps at most 1000 runs' entries; mutant `never-retire`) wait on
G32 and G38 with deletion off. The replay check measures after 900 runs,
below the retirement.
`scripts/worker-pool.mjs` (the pool part, a server of its own started with
`--restartable`) holds all 64 workers with latched calls and checks
`pool-worker-deleted` (a worker deleted by hand mid-run: its caller ends
`Unconfirmed` (500) within 12 s, its slot is freed, and a call waiting for a
worker runs on it made again; mutant `deleted-worker-call-hangs`),
`pool-worker-exhausted` (the 65th call ends `Exhausted{worker, 64}`, `ran:
false`, `Retry-After: 1`, between 35 s and 55 s of its start, never run;
mutant `worker-exhausted-at-once`), `pool-worker-restart-generation` (a
worker restored from its snapshot after a server restart still refuses,
itself, a run at the generation it last accepted; mutant
`worker-generation-unsnapshotted`; it runs only on a server whose
`GET /version` is Golem 1.6.5 or later, and is skipped "waits on G61
(ticket 112)" before: Golem 1.6.4 counts `everyN` only within one
residency of an agent, and a busy server rebuilds every resident
agent's loop once a minute, so a pooled worker or timer agent that takes
fewer than 50 calls a minute never snapshots and its replay grows with
its history; the mutant is not runnable there) and `pool-workers-freed`. Its `functions`
Layer is built per call: keep state in actors or Golem services, not in a
function's Layer. It may need Golem's host services and Shem's provider
(`ShemProvider.remote` over it), and its build may fail, as Cloudflare's and
Cluster's may: a call whose Layer fails runs nothing, and ends interrupted,
the failure logged. Through a helper generic over the whole actor list (`<As
extends ReadonlyArray<AnyActorImpl>>`) `host`'s checks read nothing
(TypeScript reads the list's requirements through its constraint): call
`host` with the list itself (Cloudflare's and Cluster's refuse such a helper
outright). A harness runs here: its model steps are streaming function calls
(the `harness` check). A harness with a workspace uses `Workspace.files`,
whose files are the workspace agent's state (no shell runs in a component):
the `scribe` and `workspace` checks.

What a caller sends a running function (its `receives`) goes to the
call's input slot, a slot of one of its component's pool inboxes
(decision 591, F2; `inPush`, `inRead`; `inClose` and `inRelease`, its
holders' last words, Invariant Q, which free the slot): the worker
polls it every 50 ms for new elements, since an agent cannot be called
while it is busy (the `receives` check). A router claims the slot
before it sends the run and names it in the run's wire; a caller in a
worker likewise; for an actor's call the worker claims it and tells
the actor with its cancel promise (`~cancelBy`), and the actor keeps
what it sends until then, in order. A call of a function that does not
receive has no input slot (ticket 32's A.4, decision 564). What an
actor keeps before the slot is said is held to the bound a caller is
held to (`HELD_ELEMENTS`, `HELD_CHARS`, `shem/internal/bounds.ts`): a
turn past it waits, as one past a caller's room does, and says so in
its log (`early-input-bounded`, `scripts/early-input.mjs`: `infeed`
floods `insink`, its worker saying the slot 15 s late, traced; every
element arrives, in order; mutant `unbounded-early-input`). No per-call
input agent is made (`ShemFunctionInput` is gone: the run's
`agent-types` check and the Q-gate's rule 15 refuse it).

A call is cancelled through a Golem promise its worker makes and awaits
beside the run: the worker tells it to the call's starter with its
first answer (an actor by a `~cancelBy` wire, a router or a caller in a
worker by the call's inbox, `cancelBy`), and the starter's cancel
completes it (an actor's, from its state; the inbox's `cancelCall`). A
cancel that comes before the promise is kept and completes it when it
comes. The completion wakes the worker, suspended or not, and the run is
interrupted at once, with no poll between. The worker's own end
completes the promise too (`releaseOwn`), so its invocation finishes
(G52). Golem has no way to end a running invocation with a result (G56,
a feature request): this promise is Shem's. `scripts/fn-cancel.mjs`
checks it (`fn-cancel-no-input`, `fn-cancel-prompt`,
`fn-cancel-resident`, `fn-cancel-early`; mutants `input-made`,
`cancel-unawaited`, `cancel-wanted-dropped`, `beat-after-cancel`). `fn-cancel-resident`
(ticket 146, decision 958; it was `fn-cancel-suspended`, decision 711)
is an actor's call in one long sleep: its call is watched, so its worker
beats and stays resident, never `Suspended` over 20 s (before 146 Golem
suspended it within 0.8 s), and its cancel interrupts it within the
control's bound. Then it is let go: once the cancel has ended the run
and nothing watches it, the worker is no longer `Running` within
Golem's `suspend_after` (10 s) plus the slack of watching it (one
250 ms poll and the slowest status read), so residency does not leak
past a cancel. Its mutant `beat-after-cancel` (the beater never told
the run is over) keeps the worker Running. Workers
are pooled, so each check follows its call, not its worker: the call's
handle from its claim slot while it runs, and its end from the worker's
oplog (that run's invocation completed) and its claim slot freed. On a
pooled worker an early cancel lands while the run reports its start;
the oplogs show the actor completing that run's own promise and the run
interrupted 20 to 40 ms later.

A function implementation running in a worker uses the whole client API,
as on every other provider (ticket 17), through a provider of the
worker's own. A call sends its invocation with a Golem promise the
worker makes as its reply-to, which the actor (or a called function's
worker) completes at the end; a stream's elements are read from the
call's inbox as they come, and what the caller sends goes to the actor
as wires, or to a function call's input slot; a cancel to the
promise the call's worker awaits. A
creation is an `init` to a new `create:` key, and a created id is
checked with its agent (`exists`), so one never created is refused, as
on memory. A submission's record is an inbox kept, as the router keeps
one, which a re-attachment reads. Another function runs in a worker of
its own. Definitions resolve against what the component hosts, lists in
`remote`, or serves in `functions`; hosting and registering stay
`host`'s. The `client-api` check has an implementation call an actor by
its argument, create one and call it (a stream, a method that receives),
submit and re-attach, trigger, call a function and one that receives,
and be refused an id never created and a receipt never submitted, called
by an actor and through the router (`client-api-http`). Before, each
failed: the worker's provider offered only `triggerAt`.

A function's `triggerAt` (`Fn.client(F).triggerAt`) made there is kept in
one of its component's 16 timer agents, `ShemFunction("timers-<i>")`, by
the hash of the timer's id (decision 599): its pending map records the
call (`arm`) and Golem schedules the agent's `run` at the call's time,
as memory and SQLite keep it in their store (ticket 14). The run removes
the entry first, so a second delivery or a later cancel finds none,
then claims a pooled worker and runs the call there; `cancelTimed`
removes a pending entry. A timer agent is never deleted, and its map has
no cap. `scripts/timers-pending.mjs` (the pool part) keeps 10,000
pending calls, all listed. While it keeps them it prints a progress line
each 1,000, so test.sh's 5-minute watchdog sees a step that is still
working (ticket 419). It prints each agent's state size (its
snapshot's payload; at most 2.1 MB, four times the 507,695 bytes measured
for 662 calls, about 770 bytes a call) and the fullest agent's replay
time (at most 750 ms, four times the 187 ms measured); a
call fired among them is no longer listed (mutant `fired-entry-kept`),
and one cancelled, due an hour ahead, is no longer listed (mutant
`cancel-missed`; that a cancelled call never runs is `timers.mjs`'s
`golem-timers-fn`, decision 1058). The worker that runs it builds the
same Layer and runs the implementation the caller saw (its place among
those built, so one built only inside another implementation's Layer, or
intercepted, runs as the caller saw it), with the caller's idempotency
key; a failure is logged. `scripts/trigger-at.mjs` checks it
(`trigger-at-kept`: it runs once, with its key, at its time, after its
caller's run has ended, judged once both runs are over from their
workers' oplogs by the server's own times: the note's run begins no
earlier than `plan`'s run's start plus the delay, and after that run
finished, so no read has to beat the call's time; and it ran once:
no sleep before the count, but nothing left that could run it again,
no timer agent keeping an entry naming its key and its worker holding
one finished run and nothing queued for it. Golem's CLI lists no
scheduled invocation before it is due (a REST listing is unverified),
so a run scheduled and not yet due is not seen, and finding no entry it
runs nothing (ticket 284; mutants `timed-at-once` and
`timed-run-late`); `trigger-at-crash`, judged once the same way: a run
whose worker is interrupted while it waits inside its invocation, and
then resumed, is carried on to its end, the interruption proven on
that worker by the `Interrupted` entry in its own oplog). Run b's
invocation is found by
`note`'s own key (`tk-<run>-b-2`), and the caller's `plan` by its run
without that key, since a pooled worker may run both and both name the
run (decision 688). When the run does not end, the
check prints the worker's oplog as the resume found it and 30 s on, its
status, and the entries from its last snapshot, each with its host
function and the Start it completes, and writes both oplogs to
`golem-temp` (decision 687). A resumed worker's replay once stopped
there for good (the bug package's G69): Golem could not reproduce the
delivery of a completion to a run's cancel await, which the run's end
had interrupted with its host await open and then completed itself
(`releaseOwn`). `scripts/await-dropped.mjs`, run alone against a fresh
server (`node scripts/golem-server.mjs --prebuilt -- node
scripts/await-dropped.mjs [rounds]`) and in the shared part since
decision 692, resumes workers whose history holds such an await
(`ownAnsweredAwaits` in `scripts/call-judges.mjs`, with its offline
cases). Since decision 698 a pooled worker snapshots at the end of
every invocation, so the resume restores it from the snapshot after its
previous run: a round counts when that snapshot is there, and each run
must end within 30 s. `await-dropped-restore` reads every one of
Golem's recoveries of the worker from the resume to the run's end in the
server log: each must stand at or past the snapshot, and none may
abandon it (decision 699). Golem abandons a snapshot whose replay
diverges and falls back to an earlier one or to the whole oplog, so its
first recovery line alone does not show the restore held; a server log
not read fails the check. Mutant `restore-drops-winc` (the snapshot
drops the worker's incarnation, so the replayed run draws a key the
oplog does not hold there) is caught by the abandoned snapshot. The
fallback redraws the same incarnation from the oplog, so nothing else
of the run shows it. `await-dropped-incarnation` then sends each
resumed worker, by hand, a run addressed to another incarnation: the
worker refuses it by name, and the incarnation it names as its own must
be the one its slot holds. Offline, `scripts/snapshot-check.ts`'s
`worker-snapshot-round-trip` takes a pooled worker's state through its
snapshot in 80 states made from `TimedState`'s fields, not from the
schema (each field absent or in each of its shape classes, every class
counted as seen), so a field the schema drops fails by its name
(mutants `restore-drops-winc` and `worker-generation-unsnapshotted` in
`scripts/snapshot-check-build.mjs`). Each round prints its replay's
length, its snapshot's size and time, and each recovery's index.
Before, the resume was made with no snapshot, so Golem replayed
the worker from its creation. At
fd272c61 it did not reproduce the hang: 8 of 8 rounds ended, 3 to 6 s
after the resume (decision 691). Since decision 692 it also checks the
order that rules the dropped await out (below). Before, that check
crashed the
worker and took a rise in the server-wide restart count as proof, which
another agent's restart could give; a simulated crash leaves nothing on
the agent itself (`evidence/crash/`). Before, it
ran in the caller's agent,
a fiber sleeping there, and was lost with it.

## Policies

Shem's own policies (`Policy.retry`, timeouts) run inside the function
worker, as Effects. A function definition may also name a Golem host
retry policy in its metadata; its calls run under it (`Retry.withPolicy`):

```ts
const Price = Fn.define("price", {
  argument: { item: Schema.String }, result: Schema.Number,
  meta: { golem: { retry: Retry.NamedPolicy.named("price-transient",
    Retry.Policy.exponential(Duration.millis(100), 2).maxRetries(3)) } }
})
```

The policy is a function's only (`Meta.Function`): an actor's methods
run in its agent, so a method's `meta` refuses it.

Timers that tie end in the order set (the `pairtwo` and `ptrio`
checks), and a sleep lost to a race, or a creation removed or crashed
before it began, sends nothing to cancel (the `racer`, `pmaker` and
`pcrash` checks); a fractional sleep ends (`timer-frac`). Golem keeps
no order between deliveries due at one millisecond, so each agent keeps
its timers in its state and fires those due by time, then arrival.
Decision 293 makes no order a guarantee, so `xorder` checks only that
timers set by different senders all end. Golem refuses an
agent's call to itself, so what an agent sends itself (a call to its own
method, say) is delivered in the same invocation (`selfcall`), at most
1000 per invocation, so an actor driving itself still lets callers in
(`spin-stop-lands`). An argument left out (no body) goes as its Schema
writes undefined, so one whose values include null too arrives as
undefined, not null (`void-member-no-body`), through a waiter of another
component too, which sends no argument at all for the hosting agent to
write (`void-member-other-waiter`).

The end-to-end `function` check proves the policy is in force inside the
call. It governs what Golem retries: traps, such as a failure to answer
the caller, which make Golem replay the worker. An implementation's own
failure or crash is the call's outcome (spec §7): an error the caller
handles, or a defect that ends the call as interrupted. To retry those,
use `Policy.retry`.

`budget` provides Shem's `Budget` over Golem quota tokens: give it to
function implementations (`charge.pipe(Layer.provide(budget))`) and declare
the resource in `golem.yaml` (`resourceDefaults`; this app declares
`credits`, capacity 10, `reject`). A rejected reservation is
`BudgetExceeded`; the `over-budget` and `budget` checks cover both.

## Deploy

```sh
npm run deploy -- -L   # deploy, loading the new code before traffic reaches it
```

Upgrading to this version: receipts submitted before it answer
`ReceiptNotFound` after the deploy, even while their invocation still
runs. Shem does not migrate records from earlier versions (decided by
John).

A deploy also moves the component's Shem agents to the new revision
(ticket 13, decisions 409 and 509; the guide's Deploys), as its step 5
(`update-agents.mjs`; `scripts/update-agents.mjs` runs it alone):
Golem keeps each agent on the revision it was made with until it is
updated, so without it an actor would run its
old code for ever. It lists each component's agents through Golem's REST
API (`POST /v1/components/{id}/workers/find`, paged): listing is an
admin and local-development API, fit for deploys, the Shem CLI's
inspection and tests, never for a runtime path (decision 502), and the
scripts use REST rather than the `golem agent list` command. It then
asks for a manual update of every Shem agent below the new revision
(`.../workers/{name}/update`, `mode: "manual"`, `disableWakeup`), which
Golem applies from the agent's snapshot when it is next idle: each
actor agent, each function worker, and each of Shem's helper agents,
found from the component's own types by its reaper (`<prefix>Reaper`,
with `revision`): its inboxes (pool inboxes, records, per-call
inboxes), senders, log and wakers. Its reaper, creator and per-call
agents are ephemeral, so there is nothing of them to move, and its
senders are on the new revision already, moved by step 4's `pool`. An
owner and its wakers move as one unit (decision 672): each waker's owner
is derived from the owner, never by elimination (an actor's wakers are
`sha256([actor, key, i])`, the actor name read from its tag, its
`deliver`'s description as `src/actor-tag.ts` writes and parses it,
held to every actor by `scripts/actor-tag-check.mjs`; a record's is
`rc:<handle>`), and a waker is asked its
update only once its owner is on the revision. A waker stays with an
owner left behind (named, agents-left), is held, named, with an owner
whose update is queued or that the move does not move, and fails the
move by name when no owner accounts for it (so a move onto code built
before the tag fails loudly, agents-left, rather than splitting a
unit). A split unit across a
protocol loses wake-ups, since a waker's refusal of another protocol's
`wake` has no recovery hook; across a protocol the move runs inside the
deploy's gate, where no owner takes a turn, so nothing crosses between
an owner's move and its wakers' (the argument is in update-agents.mjs).
The move never asks for an automatic update (decision 669): Golem's
automatic update replays the agent's history on the new code, every
Shem method refuses an envelope of another protocol before its handler
runs, so across a protocol change the replay diverges and Golem fails
the update (`UPDATE_REPLAY_FAILED`), or, by timing, records it as
successful and the agent Failed (Golem's G67). Either outcome is
evidence, named as which, and moved and healthy fails
`old-agent-skew-automatic-refused`. An agent mid-invocation (a
function worker in its run, a waker asleep until its time, any agent
running) is named in the report (`mid-invocation, each finishing on its
code and moved when it ends (<agent> (Running), <agent> (Suspended))`):
its invocation finishes on the code it began with, and the update is
applied when it ends, before anything queued after it
(`old-agent-queued-after-update`). A suspended one may never finish, if
its await is never completed: that is G52, a Golem bug with its own
TODO (ticket 97), not a deploy failure (decision 568). An agent whose
update to the same revision is pending already, from an earlier move
(a waker asleep through a record's retention), gets a 400 from Golem
("The same update is already in progress"). The move counts it queued
and names it, but only when the agent's metadata shows a `PendingUpdate`
to that same revision. Any other refusal stays a refusal, agents-left
(decision 676; mutants `pending-refused`, `pending-any-target`). The
listing is paged
(`PAGE`, 100 agents a page), and each page
has its own bound, `PAGE_BOUND`, 120 s (ticket 104, G54's TODO): Golem's
enumeration scans the environment's agents for every page, whatever its
size, 69 s for a full scan of 4000 and 25.6 s to 27.7 s for one page of
a small component, past the 30 s every other REST call keeps. Each page
prints a line (component, page, agents so far, seconds). A page past its
bound or that fails, or a cursor that does not advance, ends the move
naming the page and its cursor, and the deploy exits 1, as what was
listed is not all there is (decision 567;
`scripts/update-agents-check.mjs`, mutants `page-bound-unbounded`,
`cursor-dropped`, `page-failure-swallowed`, `fn-automatic`,
`helpers-unmoved`, `waker-unmoved`, `waker-unowned`, `actor-moves-alone`,
`unaccounted-moved`, `gap-stops`, `pending-refused`,
`pending-any-target`; live, `waker-unowned` is caught by
`old-agent-behind-serves` and `actor-moves-alone` by DG13). DG13 also
checks that each agent its move named mid-invocation reaches the new
revision once that invocation ends (mutant `mid-unasked`). A waker
still asleep in a wake due past the check, with its update to the
revision pending, counts as asleep. Both facts are read from its oplog
and metadata, never inferred. An actor's first waker sleeps through a
submitted call's record's retention (24 h by default) and takes its
update when it wakes. No wake-up may be queued behind such a sleep with
an earlier due time (fixture Q13, mutant `timer-behind-sleeper`,
decision 675). There is one exception, read from the oplog: the
schedule copy of a wake-up whose trigger, of the identical `at`,
already finished on that waker before its sleep began. That copy finds
nothing due and fires nothing (decision 678). DG17's rerun exempts an
asleep waker by the same read.
Every failed answer of Golem's CLI or REST API that a deploy script
reads is classified in one place (`answerKind` in
`scripts/update-agents.mjs`, decision 571). A transient answer is tried
again under its step's bound, with a line every 30 s for a revision's
load: a timeout, no answer, a 408, 429, 502, 503 or 504, a failed
connection, or an agent not found yet. Any other answer is permanent and
is not tried again: a validation answer of the CLI ("Wrong number of
parameters"), a refusal, any other 4xx. The revision's load then fails
the deploy at once, naming the answer, and the move's wait names the
agent (check `update-agents-permanent-fails`, mutant
`permanent-retried`). It waits up to 60 s for the agents that are awake,
names every agent whose update Golem refused or recorded as failed, with
the reason, and every one not yet moved. An agent Golem will not move
(its snapshot cannot be loaded on the new code, say) is left on its
revision, said loudly, and the deploy goes on and exits 0 (decision 553,
which reverses "the deploy fails if one was refused or failed"): what
fails this script is what is not about one agent, such as the listing,
the deployment read, or no environment. `shem deploy golem`, which runs
it, reads each such line and exits 1, naming the agents left (decision
508). An agent left behind serves on its old code, its calls, its own
timers and the wires sent it to run later included, until a later deploy
moves it: Shem does not check a target's revision on the request path
(decision 509, ticket 102, which removed the router's newest-code-wins
backstop: the per-request mover, its lease, the component's register of
its deployment and the actors' hold on their timers behind it). Golem
has no way to stop an agent short of deleting it (`golem agent delete`),
and the deploy says so. Golem denies an update's load of an agent's
snapshot (its `get_self_metadata`, permission-denied) for agents made
under a card without self-view, whatever the new card says, and for
agents whose new card drops it; which card it checks during the load is
not established. So before deploying, the deploy warns of each type
whose new card cannot view its own agent, or that narrows the current
one, and of each type with live agents made under a card without
self-view, each with how many live agents it has. A refused update's
agent is read back first: one already at the new revision, moved between
the listing and the update, is counted as moved, not refused (Golem
answered 400 "Worker is already at the target version" so in a
handover-prompt run, 2026-12-16, and the deploy failed). Core's
`test/cli-deploy-golem.ts` (GD5, GD11) checks that `shem deploy golem`
reads the script's left-behind lines and exits 1.

`scripts/phantom-persistence.mjs`, also a slot script, measures whether
Golem keeps a record of each creator phantom and outside caller's
waiter once its invocation has ended, by REST metadata of known ids.

To skip the step, deploy with `npm run deploy -- -L --skip-agent-updates`
(or `SHEM_GOLEM_SKIP_AGENT_UPDATES=1`; `SHEM_GOLEM_KEEP_AGENTS=1`, its
earlier name, still works). The deploy then says "agent updates skipped",
and every Shem agent stays on its revision, serving on its old code,
until a later deploy moves it. `test.sh`'s old part deploys so: its
agents of an earlier revision serve there, and then the deploy's move
moves them (`scripts/old-agents.mjs`), and `scripts/deploys.mjs` checks
that the flag skips the step (DG8). The old part keeps its earlier and
skew deploys' output in its log (`# skew deploy:` lines), and
`old-skew-deploy-pool` checks that the skew deploy made its pool,
saying the deploy's own error line when it did not (mutant
`pool-refusal-fatal`; decision 582). `test.sh` runs under `set -e`,
which bash does not apply inside a function called in an `||` or `&&`
list, a condition, after `!` or in a `$(...)`: `scripts/errexit-gate.mjs`,
in the setup part, fails when such a function does not answer an
explicit status (its body one command, or ending in `return` or `exit`;
exceptions listed with their reasons; mutant `implicit-return`,
decision 583).

Shem's own helpers (an actor's wakers, and a caller's word that room has
come for what an actor holds), and a wire sent to an actor for later
(`~later`, from protocol 2), carry the version of Shem's Golem protocol
that sent them (`PROTOCOL` in `src/shem-golem.ts`). An actor refuses a
helper's wire of another protocol, as the Cluster provider refuses a
runner of another protocol: nothing of it is acted on, and the actor
logs the refusal at error level, naming both protocols and the fix (move
every agent to the current revision, which step 5 does). The actor
itself is not failed for it, since a failed invocation would fail its
agent, which did nothing wrong. Its own timers are armed again from its
own state, by helpers of its own protocol, so no work is lost (DG12).
An agent that refuses an input of another protocol first recovers what
that input was for from its own state (decision 669, `ON_REFUSED`): an
actor its timers, a record its expiry, a worker pool's claim agent its
watch, a timer agent its due calls. DG13 deploys the skew build of
`compatible` (this Shem at the previous protocol), leaves a timer and a
receipt kept across the next deploy, then deploys `compatible` at this
protocol with calls made all through it. No Shem agent of any type is
left behind but those the move names mid-invocation. Each call
succeeds or is refused by name (`Unavailable`, `ProtocolRefused`: a
router whose claim meets a pool inbox of the other protocol answers
503, never its 500), none waits on. The record is there after the move
and gone past its retention (mutant `inbox-moved-empty`), and the
timer fires once after the move, on the new code, its waker named
asleep by the move. Its actor is left alone until past the timer's
time, since any call of it is a turn that arms its timers again from
its state: its old waker's wake-up is refused, and only the refusal's
recovery fires it (mutant `deliver-no-rearm`, the timer lost).
`SHEM_GOLEM_DEPLOYS_ONLY=DG13` runs it alone.

A deploy across a change of Shem's protocol drains before it deploys
(decision 670; the guide's Deploys). Its gate is one environment
secret, `shemDeploy` (`src/deploy-gate.ts`, built into
`dist/deploy-gate.js`, which the deploy imports), declared as config by
each source of new work and read at each: the router at every request
(503 `Deploying` with its `Retry-After`, before anything of it is read
or sent), the waker before each wake-up and record expiry it sends
(asleep until the gate opens, `whileGated`), and a timer agent before a
kept call's run (put off into itself by `rearmTimed`, its entry kept).
An actor's two wake-ups both go through its waker (its `wake`
triggered, and scheduled for the timer's time, which Golem keeps
whatever becomes of the waker's sleep), never into the actor itself,
so the gate holds both. Every other source only follows work in flight
(a claim agent's watch while a slot is held, a sender's relay, a
nested call, an interrupt's own delivery) or deletes (the reaper), so
once drained the system stays drained. The secret is required, as the
Effect SDK refuses an optional one (G68), and Golem fails every
invocation of an agent whose required secret has no value: so
`golem.yaml` gives each environment the default `"{}"` (no gate), which
Golem applies only when the secret has none, and the deploy refuses an
environment without it before anything (`gate-default-missing`, exit
2). The deploy writes the secret before every `golem deploy`, and
cannot read it back through Golem's CLI, so each component's reaper's
`gate` (typed, so that it answers on either protocol) says its
protocol and the secret. A deploy crosses when a reaper has no `gate`,
speaks another protocol, or the secret's `moved` is not this build's.
It then writes `{ since, renewed, lease }` (a lease of 60 s, renewed
every 20 s), lists every agent through the REST API, and waits for two
looks 3 s apart that find no waker counted, whatever its status (asleep
until a timer's time it is Running; DG13 run 7 found two holding the
drain to its bound), none other running, none suspended or with
invocations pending but a timer agent (its kept call put off by the
gate), and no worker claim agent with a slot held or a release to send (its
`workers`), within `--drain-bound` (120 s). A waker past its gate read
when the gate shut, or with wake-ups queued, may send its wire after
the switch: the moved actor or record refuses the old protocol's wire
and arms its timer or expiry again from its own state (`ON_REFUSED`),
so the wake-up fires once, on the new code (DG13's mutant
`deliver-no-rearm`; DL13 the drain's rule). Then it deploys, moves, and
writes `{ moved }`, this protocol. The gate is shut with `moved` one
below the protocol moved to and lifted to it only once the move has
finished (decision 674): a reader of protocol p is admitted only while
p ≤ `moved`, so a deploy whose process dies leaves the new code's
readers refused after its lease lapses, until a deploy finishes the
move. Every write also carries `deployments`, each deployment's
protocol as its own reapers answer it once current, pruned to the
deployments Golem lists; the rollback reads it. The gate's code
(`gateTools`, `crossGate`) is one, the deploy's and the rollback's. A
drain unfinished at its bound names each agent in flight with how long,
lifts the gate and ends
`drain-unfinished` (exit 1). The 3 s is measured, not guaranteed: Golem's
executor keeps an environment's secrets in a cache refreshed on each
read and dropped by the registry's `AgentSecretChanged` event
(`readGate` cites the lines, Golem v1.6.5), and its scheduler looks for
due invocations every 2 s; the probe of 2026-12-21 saw the first read
after the update take it in all 16 trials, at most 400 ms after it
under load. A read costs about 4 ms a request idle and 17 ms under load.
Code of a protocol past `moved` refuses every request 503 `Deploying`
("its move not done") until a `shem deploy` records the move, so a bare
`golem deploy` across a protocol serves nothing on the new code until
then. `scripts/script-imports-gate.mjs`, in the setup part, resolves
every script's imports as Node does when it runs it, through this
package's own files, and fails one that cannot load by name: Node maps
no `.js` import to a `.ts`, so a script cannot load `src/app.ts` (whose
`./app-build.js` only a build resolves), as 17690db8's `deploys.mjs`
did (mutant `app-ts-imported`). `scripts/deploy-gate-check.mjs`, in the
setup part, checks the
read (a lease never renewed stops gating once it ends) and that every
source reads the gate, with mutants; `scripts/deploy-lib.mjs` (DL10 to
DL13) the deploy's writes, refusal and drain against a stand-in golem.
DG13 runs its two deploys under the gate: each says it shut the gate,
drained and lifted it; a call in flight when the gate shuts answers
(mutant `drain-skipped`); calls while it is shut get 503 `Deploying`
with `Retry-After: 30`, and the router answers again once it lifts; a
timer due while it is shut fires once after it lifts, none of its
wake-ups begun during it (mutant `waker-ignores-gate`). DG14 sets the
secret by hand: a 15 s lease never renewed stops gating once it ends,
and a `moved` below this protocol is refused until it is recorded; it
ends with an actor's calls through the open router. DG16 holds an
actor's timer behind a gate shut by hand for 20 s and for 60 s: the
actor's waker has as many invocations after either (a held waker sleeps
in its invocation, so its queue is what was armed before the gate: the
timer's and the watch's wake-ups, 5 invocations at both lengths in the
trace of 2026-12-21), no wake-up begins during the gate, and the timer
adds once. Its mutant `gate-recheck-enqueues` has the held waker
nudge its actor at each recheck with a wake-up the actor refuses, which
arms the waker again: the counts are compared first, and differ. The
direct forms have no live mutant: a waker scheduling itself again is
refused before any part runs by the Q-gate's rule 4 ("a schedule into a
deletable agent"), and one triggering itself by its rule 13 (a client of
its own type in its own implementation), each with mutants of its own;
past rule 13 through an alias, Golem failed the waker's invocation at
the self-trigger, and nothing more ran on it. `SHEM_GOLEM_DEPLOYS_ONLY=DG14` and
`=DG16` run each alone.

Decision 674's rollback goes through the same gate. DL14 checks it
against the stand-in: a rollback at the same protocol, recorded,
drains nothing; one to a deployment with no record, or recorded at
another protocol, shuts the gate fail closed, drains before its switch
and lifts it to the target's protocol once the move has finished, an
agent left named; a drain unfinished switches nothing; a rerun naming
the current deployment finishes a move left unfinished and is a usage
mistake once it has finished; a target from before the gate or the
actor tag is said (mutants `rollback-skips-drain` and
`rollback-rerun-refused` in `deploy-lib.mjs --mutants`). DG15 deploys
the skew build and then this protocol's, and rolls back to the skew
build with a call in flight, in a process of its own stopped
(`SIGSTOP`) once it has switched, for longer than the gate's lease: the
gate shuts and drains before the switch, the call answers, every call
from the switch until the move has finished is refused 503 `Deploying`,
past the lease's end too, and the router answers again after (mutants
`rollback-skips-drain` and `rollback-lease-only`, the latter a rollback
that keeps `moved` as it was). DG17 does it again with the process
killed after its switch: past the lease the target still refuses, and
the rollback run again, naming the deployment now current, finishes the
move and lifts the gate (mutant `rollback-rerun-refused`).
`SHEM_GOLEM_DEPLOYS_ONLY=DG15` runs DG15, DG15K and DG17 alone, `=DG17`
DG17 alone.

The lift also writes `kept`: by component id, the revisions of every
agent the move left off its target, whether queued mid-invocation,
failed or held (`updateAgents`' `behind`). Every reader gives `gateOf`
its own component and revision from Golem's env, and a reader that
`kept` lists is admitted past `moved` once no lease is live. A shut
carries no `kept` (decision 677). So an agent a rollback leaves above
the target finishes its invocation on its own code and then takes its
update. A held reader logs, when it is let go, who it was as the gate
read it, and the reaper's `gate` answer includes the same identity.
`deploy-gate-check` covers the reader rule (mutants `kept-ignored` and
`reader-anonymous`), and DL14 the lift (mutants `kept-unwritten` and
`kept-excludes-queued`). DG15K checks it live. In DG15's rollback, H15's
timer falls due while the gate is shut, so its first waker is held
through the move. Once the gate lifts, that waker finishes its wake on
its own revision (it says so, by its kept list), takes its update to
the target, and the timer fires once. A gate shut by hand then holds
the moved waker, which reports the target's revision (live mutants
`kept-ignored` and `kept-excludes-queued`).

Every call one of Shem's agents makes of another goes in one envelope,
`{ p, body }` (decision 566, `src/wire-bodies.ts`): `p` the caller's
protocol, now 6, and `body` the method's parameters as JSON, which Shem
decodes with the method's own Schema. Golem checks a call's input
against the callee's declared types before any Shem code runs, so
without the envelope a callee whose parameters had changed could not
refuse a call by name: Golem refused it as invalid input, and the call's
error failed its caller's agent. Now the shape Golem checks never
changes. The callee checks `p` first: a call of another protocol is
refused, logged at error level naming both protocols, and answered as
the method's declared error, and the caller's call fails with
`ShemProtocolRefused`, naming the agent, the method and why; no agent
fails for it. A body that does not decode at the same protocol is
refused the same way, as a bug. A router's call of an agent left behind
on the previous protocol answers that refusal: the callee tells the
call's origin, its envelope's `refuseTo`, which every hop, a sender's
relay included, derives from the wire it carries (`src/refuse-to.ts`,
checked one wire kind at a time by `scripts/refuse-to-check.mjs` in the
setup part, decision 581) (`old-agent-skew-refused`; mutant
`protocol-unchecked`), and once the deploy's move reaches the agent it
serves (`old-agent-skew-moved-serves`). A refusal is typed at every
boundary, never an untyped defect and never a trap (decisions 584 and
585): a user's own operation that meets one, such as
`Invocation.cancelTimer` of a timer an agent left behind keeps, fails
`Unavailable` with the reason `ProtocolRefused` and `ran: false`; a
router answers one 503 the same (a call of a created actor, a receipt's
attach, the calls listing, an inspection, a timer's cancel), never 404
"no actor" nor its 500; and an actor whose record refuses its look
answers that refusal by name. The old part checks each against the skew
build's agents (`old-agent-skew-nested-refused`, `-exists-refused`,
`-receipt-refused`, `-listing-refused`, `-inspect-refused`,
`-actor-calls-refused`, `-record-refused`, the last with the actor alone
moved by Golem's per-agent update), each with a mutant. The skew phase
puts every pool of the main component on the skew build's revision first
(every pool inbox made or moved there, by the move restricted to helpers
and to pools, `update-agents.mjs`'s `only`), so that the nested refusal
is deterministic (decision 669; window8 met whichever its call's handle
hashed to): before any move, a function's cancel of the skew agent's
timer is refused at its first pool inbox, naming the pool inbox and both
protocols, with nothing run (`old-agent-skew-nested-refused-pool`); then
the pools alone are moved, none left behind (its precondition, by name),
and the same cancel meets the skew agent's refusal, naming `alarmrun`
(`old-agent-skew-nested-refused`). An automatic update of the skew
agent's sleeping waker is refused, `UPDATE_REPLAY_FAILED`, or recorded
as successful with the agent Failed (G67), as the current code refuses
each replayed input; moved and healthy fails
(`old-agent-skew-automatic-refused`, decision 669's evidence, not a
product path), and a ring queued behind the busy agent's manual update
begins after it (`old-agent-queued-after-update`).
`scripts/nested-refusal-gate.mjs`, in the setup part, lists every
awaited call of one Shem agent's of another in `src/shem-golem.ts` with
how a refusal it meets is handled, and fails on one unlisted (mutants
`new-awaited-call`, `new-client-name`, `helper-client-name`,
`kept-client-name`, a client kept once made under an unlisted name,
`stale-entry`). `scripts/refusal-hooks-gate.mjs`, in the setup part too,
checks that each one-way input refused across a protocol change is
recovered by the agent holding its state (decision 669): an actor's
`deliver` arms its timers again, a timer agent's `run` schedules its due
calls again, a record's `expire` arms its expiry again on a waker of
this protocol, and a claim agent's `wWatch` schedules its watch again
(mutants `record-no-rearm`, `record-rearm-old-waker`, `watch-no-rearm`,
`timed-no-rearm`). A record's re-armed expiry is checked only there:
DG13 runs with helper deletion off, and a deletion-on DG13 waits on
Golem's G32 and G38. A forked fiber that fails is said, never silent: a
run whose input cannot be read (its input slot freed under it, say) ends
at once, interrupted, the failure in the log `fork-failed`
(`input-read-failed`, by the pool inbox's traced test method `drop`;
mutants `input-failure-swallowed`, `input-stale-unread`). A refusal's
`Unavailable` names what its user knows, their actor (with its key and
method) or function; Shem's agent type, its method and both protocols
are in the reason's text (decision 586). And a failed read of Golem's
agent metadata is never read as absence: classified by
`scripts/answer-kind.mjs` (the deploy scripts' classifier too), a
transient failure is read again under its bound and a permanent one
fails by name, so nothing is made for an agent that may be there
(`src/metadata-read.ts`, checked with fake reads in the setup part by
`scripts/metadata-read-check.mjs`, mutant `metadata-failure-as-absent`:
no server path makes that host call fail). A writer's watch on its
reader (`readerEnded`, `readerAway`) reads a failure that says the agent
is gone (`agentGone`) as ended, and any other as not ended, read again
at its next look, a permanent one told once a watch in the log
`fork-failed` (`endedBy`, the same check's fake reads, mutants
`gone-read-as-there` and `permanent-failure-silent`). A router's agent
deleted while its writer watches is ended by the writer's look
(`router-deleted`, mutant `deleted-router-kept`; decision 587). A record
or function worker that a listing meets refusing is named as Shem's own
(`Unavailable` kind `shem`, "Shem's record ShemInbox(...)"), never as an
actor (mutant `helper-named-actor`, decision 590). One actor's calls
listing reads only that actor's own timers, never the functions' timed
workers, which are never in its scope (decision 589). The methods only
tests call (`hold`, `probe` and the like, `TYPED` in that file, each
with its reason) keep typed parameters. `scripts/wire-shapes.mjs`, in
the setup part, keeps each body's shape by protocol in
`scripts/wire-shapes.json` and fails when one changes without a bump of
`PROTOCOL` (mutants `body-field-changed`, `body-field-added`), or when
the test-only skew switch the old part's skew build uses is left on
(`skew-left-on`). It also fails when a source sends or reads a control
wire (a `~` tag such as `~tick` or `~receipts`, Shem's own wake-ups)
that core's oplog reader does not list in `GOLEM_CONTROL_WIRES`, or the
table lists one no source has (`wire-shapes-control-wires`; mutants
`control-wire-unlisted`, `control-wire-new-tag`). `shem history` and
`shem events` show no such wake-up, as on Cluster and Cloudflare
(decision 580). `scripts/envelope-gate.mjs`, in the setup part too,
fails when a script or `test.sh` invokes an enveloped method by name
without going through `scripts/envelope.mjs`. It recognises an
invocation by its form, not its words (ticket 586): the CLI's `invoke`,
Golem's REST invoke-agent (its path, or a body naming `agentTypeName`
and `methodName`), or a script's own helper named for invoke. A modelled
oplog entry that names a method is not a call. In shell text it reads
the method after the agent, quoted or bare (ticket 587). It reads each call's whole
argument list, up to 15 lines, so a method name on a line below the
invoke is caught too. A method name kept in a variable, or built at run
time, is not read. Its exceptions are listed, each with its reason, and
an exception that matches no call fails the gate too. The fake golem CLI
in `scripts/deploy-lib.mjs` answers `inspect` and `revision` asks with
`type: "agent.invoke"` records; those answers are in no invocation's
form, and a raw call added beside them is still caught. So is
`scripts/complete-trap.mjs`'s probe of the test app's CompleteProbe
agent's own `complete`, excepted for that file and that call only, never
for the name: a raw call of the ShemSender's `complete` added beside it
is still caught (mutants `raw-attach`, `raw-attach-split`,
`raw-inspect-beside-fake`, `raw-complete-beside-probe`). An agent of a
Shem from before the envelope is not refused by name (Golem rejects its
call's shape first): there is no compatibility with earlier Shem
versions, so upgrading Shem across a deploy refuses old agents' calls
until the move reaches them.

On the new revision an actor whose snapshot does not decode is not
hosted, its snapshot left as it was: the callers of its open invocations,
and every later call, hear `Unavailable` naming it and why. The router
answers a method the definition no longer has with 404 and
`unavailable` (read back by `Http.provider` as `Unavailable`), and an end
or element that does not decode ends its call `Unavailable`.
`scripts/deploys.mjs` (test.sh's `deploys` part, S12 in a parallel run)
builds and deploys four versions of ticket 13's actors
(`src/deploys-app.ts`, the version in `src/deploys-version.ts`) in turn
with work in flight, and then v1 again. It, `scripts/cli-deploy.mjs` and
`scripts/deploy-check.mjs` and `scripts/watch-moved.mjs` build and patch
in a copy of this package made at their start (`scripts/tree-copy.mjs`:
the copy is `<root>/shem-golem`, every entry cloned, node_modules
too, and every other entry of `code/` linked beside it, so `../shem`
and `../shem-cloudflare` resolve as in the tree), never in the tree under
test, whose write voids a run: `scripts/per-part.mjs` snaps all of
`code/` before every server part (source by digest and mtime, build
output by size and mtime) and fails the part, naming each file, if it is
not as it was after (`scripts/tree-copy-check.mjs`, whose mutants,
`deploy-writes-tree`, `write-through-sibling`, `node-modules-linked`
and `copy-no-siblings` among them, run in the setup; the snapshot takes
about 0.6 s to 1.6 s). node_modules was linked until ticket 504, so
anything that wrote the copy's node_modules, an install or a build's
cache, wrote the tree's; its clone takes 1.8 s to 3.6 s and about 9 MB
of disk.
The snapshot first deletes Golem's managed files (`AGENTS.md`,
`.agents/`, the `.claude` link; git-ignored, and refused if not), so
every part is judged as in a fresh tree (ticket 318). Golem 1.6.5's
`golem deploy`, and `golem build` without `--skip-check`, write them
into the folder they run in, so a part that deployed in this package
failed `tree-unwritten` only in a tree that lacked them: the shared
part, in s303d, wrote `.agents/skills/`. Every deploy of a run
therefore goes from a scratch copy: `scripts/golem-server.mjs` gives
the run a folder for copies (`SHEM_GOLEM_SCRATCH_APP`, in its own
directory), and `scripts/deploy.mjs`, which every part's deploy goes
through, deploys from a fresh copy of this package made there
(`scripts/scratch-app.mjs`, with `scripts/tree-copy.mjs`'s copy and
the build markers rewritten for its path, so it builds nothing again)
whenever it runs in this package, in a git work tree or not. A
mutant's private copy (core's `runOnCopy`) has no `.git`; before
ticket 493 its deploy ran in the copy itself, Golem's check wrote its
managed files there, and every mutated part failed `tree-unwritten`
as well (the gate's D5, with its mutant `copy-deploys-in-place`, now
checks where such a copy deploys). A copy whose `package.json`
or `package-lock.json` the deploy rewrote fails it.
`golem generate-bridge` runs the check too. In a tree without the
files it asks to write them and, non-interactive, fails (f318b,
`stream-paths-bridge-built`), so `scripts/stream-paths.mjs` generates
its bridge from a scratch copy with `-Y` as well. The CLI's agent,
component, secret and oplog commands do not run the check (tried
2026-12-29). `scripts/deploy-place-gate.mjs` (setup) refuses any
script that runs `golem deploy`, `golem generate-bridge`, or
`golem build` without `--skip-check`, other than through
`scripts/deploy.mjs` or in a folder of its own that it names with its
premise. It also refuses a shell `golem build`, `--skip-check` or
not, that does not run in a copy (`cd "$copy/` on its line): Golem's
build runs npm install when it finds the dependencies changed, which
rewrote `package-lock.json` in the package when the old part built the
current code here (ticket 487); that build now runs in a copy, as the
earlier builds do. Golem runs that install when an external build
command of the build is not up to date and `golem-temp/task-results/`
holds no current npm-install marker: one named blake3 of its kind and
id (`NpmInstallDepsMarkerHash`, `npm-install-deps`) whose hash is of
the blake3 of `package.json` and `package-lock.json` (1.6.5's
`ensure_npm_dependencies`). On a tree whose node_modules is the lock's,
it writes both lock files again with the same bytes and a new mtime.
The tree guard's live mutant `deploy-in-package` deploys in this
package, which is never built in place otherwise, so its part failed
`tree-unwritten` on those two files (ticket 504, from ticket 489's
el1). It now makes the marker current first (`scripts/build-markers.mjs
--npm-current`; the marker is in `golem-temp/`, which the snapshot
leaves out), and fails, saying so, if Golem installs anyway.
`scripts/tree-copy-check.mjs`'s `npm-marker` checks that the marker is
the one Golem 1.6.5 wrote, for the Golem the repository declares, with
the mutant `hashes-swapped`. Its mutants: a script that runs `golem deploy`
itself, `test.sh` building without `--skip-check`, `scripts/deploy.mjs`
deploying in its own folder again, `golem-server.mjs` giving no
scratch folder, a named folder's premise gone, `stream-paths.mjs`
generating its bridge in the package again, and the old phase building
the current code in the package again.
`scripts/send-cost.mjs` measures what a send to an actor costs, from a
function and from a turn.

The deploy is a library, `shem-golem/deploy` (`deploy.mjs`, with
`update-agents.mjs`): `deploy(options)` resolves to a typed result
(`code`; `failure`, `{ kind, message }`, its kind `stopped`,
`did-not-start`, `unreachable`, `unauthorized`, `agents-left` or
`failed`; the deployment current; each component's revision; whether
traffic was held, else the switch-back `window`; `agents`, `{ moved,
skipped, failed }`, each agent left on its old code with Golem's reason;
and `forward`, the command that switches forward when the earlier
deployment is still current). It says its steps through `out` and
`err`, gives Golem's own lines to `golemOutput` when given (else they
pass through as they are), and takes an AbortSignal for a signal.
`currentDeployment` reads an environment's current deployment, and
`deployments` its deployments, newest first, each with its version
label and its components' revisions (`shem deployments golem`).
`rollback` makes an earlier deployment current (Golem's switch, which
loads nothing) and then moves Shem's agents to it with the deploy's own
move (`update-agents.mjs`, which updates every agent not on the
component's revision in the deployment, newer or older). It then asks
each moved actor's `inspect` (which wakes it, so its update applies
first) and names each whose state the earlier code cannot read in
`agents.undecodable`, exiting 1 (`shem rollback golem`). `inspect` is
enveloped (decision 566): an actor whose earlier code speaks another
protocol refuses it by name (decision 516), and is named in
`agents.failed` with that refusal (DL8; mutant `rollback-inspect-bare`
in `scripts/deploy-lib.mjs --mutants`, which runs DL1 to DL14 again
against a copy of the library, unmutated first as its control, and
judges each mutant by its exact set of checks failed, ticket 181,
under a progress deadline in `test.sh`). Across
Shem's protocol it goes through the deploy's gate (decision 674, DL14,
DG15, DG17, above): `drainBound` (`--drain-bound` in `shem rollback
golem`), a drain unfinished switching nothing (`drain-unfinished`, exit
1), and `to` naming the current deployment finishing a move a rollback
left when its process died after its switch.
`npm run deploy` (`scripts/deploy.mjs`) is a thin wrapper over it, and
`shem deploy golem` calls it in process; `scripts/deployment.mjs`
(test.sh's) wraps `currentDeployment`. A component whose application
does not start (`hostApp`'s error says `the application did not start`,
which Golem passes on in the error of an agent's creation or
invocation, or of the build) ends the deploy with 3 at once instead of
at the load's bound; if it had switched back, the earlier deployment
stays current and the `golem deploy --revision` that switches forward
is said. Checked without a server by `scripts/deploy-lib.mjs` (setup
part; a stand-in `golem` and REST API; `rollback` in DL8) and on a
server by `scripts/cli-deploy-generated.mjs` (CLI-DG4; CLI-DG5 rolls
back across a state Schema change).

The library loads no TypeScript at runtime, since Node strips no types
in a package under `node_modules`. The protocol its step 4 speaks to the
reapers comes from the package's built JavaScript,
`dist/wire-bodies.js` (`npm run build`, `tsconfig.build.json`, committed
with the source), through `wire-envelope.mjs`.
`npm run build` also type-checks all of `src/` and `other/src/`
(`tsc -p . --noEmit`, then `tsc -p other --noEmit`, about 3 s each), so
a type error anywhere in them fails the build that every landing and
evidence script runs, not only the setup part's typecheck (ticket 506).
`scripts/old-revision/apply-skew.sh` skews that build as it skews the
source. `scripts/pack-check.mjs` (setup part) checks that every file
`tsconfig.build.json` builds into `dist/` is its source's as it is now
(`pack-built-current`) and, as committed at HEAD, its committed
source's built afresh (`pack-built-committed`), so a source committed
without its rebuilt `dist/` fails the setup part. It then unpacks
`npm pack`'s tarball into a project's `node_modules` and imports
`shem-golem/deploy`, `shem-golem/local` and `shem-golem/generate` from
there. The tarball
holds only what the library runs, `package.json`'s `files` (about
340 KB packed); `pack-contents` checks it has no `evidence/` (16 MB of
recorded runs), `golem-temp/` or `node_modules/`. Its mutants are a
build one protocol behind (`pack-mutant-stale-build`), HEAD's source
edited, a protocol ahead, against HEAD's `dist/`
(`pack-mutant-src-edited`), a package
without `files` packing an `evidence/` file
(`pack-mutant-files-dropped`), and the deploy taking its envelope from
`src/*.ts` again (`pack-mutant-ts-import`, caught by Node's refusal to
strip types).

Deploy with `npm run deploy` (`scripts/deploy.mjs`) or `shem deploy
golem`, not with `golem deploy` alone: no
caller's request waits for the new code's load (a request can still
wait while Golem holds agent creation during the deploy, see below).
It runs `golem deploy` (its arguments passed on) through a proxy of its
own in front of Golem's REST API (the CLI's local server URL,
`GOLEM_BUILTIN_LOCAL_URL`). `golem deploy` uploads each component's new
revision to the environment's staging area, and then asks Golem to make
the staged revisions a deployment (`POST /v1/envs/{env}/deployments`),
current at once. The proxy holds that last call while each changed
component's staged revision is loaded: a throwaway agent of the
component's Shem log (`ShemLog("shem-golem-deploy-<t>")`, a durable
agent type each Shem host has, its name its only field), made on the
current revision, is updated to
the staged one (`golem agent update ... automatic <revision>`; Golem
updates an agent to a staged revision not yet deployed), which loads its
code. Then the call goes on, and the deployment becomes current with its
code loaded. The script checks that the deployment made current holds
the revisions it loaded, and otherwise falls back to the steps below.
The CLI's own HTTP bounds (60 s for an answer) are lengthened for the
held call to the script's (`GOLEM_HTTP_TIMEOUT`,
`GOLEM_HTTP_READ_TIMEOUT`).

The proxy (`scripts/load-proxy.mjs`) sends each call on through core's
`longFetch` (`shem/node`), bounded by `LOAD_BOUND` (10 minutes) alone.
Node's own `fetch` ends an answer whose headers take 300 s, and a body
silent for 300 s, so a load answered after 5 minutes was cut under a
bound of 10 (ticket 637). `scripts/load-proxy-check.mjs --mutants`
(setup part) checks it against a stand-in for Golem. Its held cases run
under a global dispatcher that ends headers and silent bodies at
500 ms, in place of Node's 300 s. Each is judged by order: an answer is
held until a probe under the same limit, sent after the held request,
has been cut. Mutants: `plain-fetch` (the proxy sends with `fetch`) and
`unbounded` (no bound on a call).

Otherwise (another server's environment, whose CLI calls do not go
through the proxy, or a staged revision that could not be loaded so),
after `golem deploy`:

1. The moment the environment's current deployment changes, it switches
   it back to the one before, through Golem's REST API
   (`PUT /v1/envs/{env}/current-deployment`, Golem's rollback). That
   loads nothing and takes milliseconds.
2. While the earlier deployment serves traffic, it loads each changed
   component's new revision: it makes a throwaway agent of the
   component's Shem log (as above) on the earlier revision, through the REST
   API (`POST /v1/components/{id}/workers`), updates it to the new one
   (`POST .../workers/{name}/update`, automatic, to that revision),
   which loads the new code, and waits until it is there (at most ten
   minutes).
3. It switches forward to the new deployment, which loads nothing, and
   then deletes the throwaway loaders through the REST API.
4. It invokes `revision` on a new phantom of each component's `ShemReaper` and
   returns once each answers with the deployed revision (an earlier
   provider's reaper, which has no `revision`, is invoked with `reap` of
   no agents, which deletes only itself); and invokes `pool` on another,
   which makes the component's senders and moves them to that revision. Only
   this script makes those phantoms: no runtime
   code does (the Q-gate's rule 5).

With step 1, a request that comes in the window between the deploy's
switch and the switch back waits for the load; the script prints the
time from seeing the switch to switching back (2 to 14 ms over 223
deploys, 3 ms in most); it looks every 5 ms, so the window can be that
much longer. Proven on main (2026-12-12, a test run's deploy check):
router request #32, sent at +0.501 s, 5 ms after Golem created the new
deployment (+0.496 s in its log, "Creating deployment"), before the
script switched back (7 ms after it saw the new one), was served by a
router on the new revision (its trace: "router rev 300", the actor on
299), which Golem made only once that revision had loaded: received at
+20.70 s, as the main revision's 20.9 s load ended; every probe then
answered within 247 ms. An earlier test run's #32 was the same (sent at
+0.50 s, its router on revision 268, received at +20.44 s). Holding the
deployment removes the window: nothing is current before it is loaded.

That is not the only way a request could wait for the load: on the
main local server, `deploy-check.mjs` failed in four of seven runs
(2026-12-12), each time on one to three requests of about 190 that
waited 10 s to 22 s beyond Golem's measured creation hold. Two causes
were proven from the actors' oplogs, which the check keeps
(`golem-temp/deploy-check-<probe>-oplogs.json`), and both were Shem's
router moving an actor to the new revision while that revision was not
yet loaded:

- A router that read the other component's current deployment in the
  window moved that component's actor to the new revision: one actor's
  update began at the switch (+22.2 s) and ended 20.6 s later, when the
  revision had loaded, with the request held behind it.
- After the switch back, Golem still made routers on the new revision
  for about three seconds (on that aged server; not seen on a freshly
  started one), and those routers moved every actor of the main
  component to their own revision 3.5 s to 3.7 s into the deploy; two
  requests sent then waited 21 s.

Both causes went with the router's move itself (decision 509, ticket
102): no request moves an actor now, so none can move one ahead of its
deployment, and the router reads no deployment on a request's path.

Each router request in `deploy-check.mjs` that is still unanswered after
6 s has its trail kept in the same file (the tail of its actor's oplog,
and its call inbox's metadata and oplog, read one request at a time), so
a request that waits can be accounted for. A first version read every
slow request's whole actor oplog every 2 s at once; in the run that had
it, the requests Golem held were released about 3 s more slowly than in
any other, and 26 went over their bound (inferred from that run alone:
the next run, with the lighter reads, passed). Until Golem can stage a
deployment without making it current, a request in the few milliseconds
of the window can still wait for the load.

Each of `deploy-check.mjs`'s streams (router, probe, re-attach) keeps
at most `STREAM_CAP` of its requests out, 157, enough to keep sending
through Golem's longest creation hold (`scripts/paced.mjs`, ticket 610).
Each request is a router agent that Golem keeps while the request is
held. Sent on a clock alone at a load near 250, the streams held 1,395
routers at once, at about ticket 571's 77.6 MiB each, and took the
server from 6.5 GiB to 138 GiB, past its limit.

A component without a Shem log on both revisions (an earlier
provider's), a first
deploy, or no access to the REST API (`SHEM_GOLEM_API_URL` and
`SHEM_GOLEM_API_TOKEN`, by default the local server's) loads at step 4
instead, after traffic has switched to it, as `golem deploy` alone
would.

Every step is bounded: each REST call to 30 s, each `golem` command to
5 minutes, `golem deploy` and each load to ten minutes (the bounds'
measured grounds are next to them in the script). A loader's creation is
part of its load and has the load's bound, not a REST call's, because
Golem holds an agent's creation while it compiles a revision. On
2026-12-13, on the main server after about 150 revisions, Golem held
two loaders' creations past 30 s. Bounded as REST calls, they were given
up, the new revisions were loaded only after the switch, and the deploy
failed (`deploy-signal-when-current` failed on it twice).
`deploy-loader-creation-held` (in `deploy-check.mjs`) holds each loader's
creation 35 s in a proxy before it reaches Golem. Bounded as a REST
call, all three creations were given up and the deploy exited 1. With
the load's bound it loaded every new revision before its deployment and
exited 0 (`evidence/deploy/`). After a signal, the creation is still
awaited, but for at most 30 s. The signal checks hold the script to 3 s
after the signal, or after a loader's creation was answered. They take
off the time Golem's server log shows it creating or deleting one of
the deploy's loaders. Golem once took 9,914 ms to delete a loader whose
creation its compilation was holding, and the script waits for that
delete so that it leaves no loader behind. The script's own part was
14 ms. SIGINT, SIGTERM and
SIGHUP are acted on at once: the `golem` command running then, `golem
deploy` included, gets SIGTERM, a wait is cut short, and the script
exits 130; a signal while the deployment is held leaves the earlier
deployment current (the held call is refused) and deletes the loaders.
A REST call already sent when the signal comes is let finish (each is
bounded), so the script knows its outcome: a loader whose creation was
asked for is deleted once that is answered, and a deployment call
already on its way to Golem is awaited, and the deployment then current
read back. Every exit after a signal or a failure says which deployment
is current and whether its new revisions were loaded before it.
Before, a loader was made with `golem agent new`, which a signal killed
even after its request had reached Golem, leaving the loader made and
unknown to the script; and a signal while the deployment call was on
its way exited saying nothing of which deployment was current.
Once it has switched back, every way out of the script (a
failure, a bound reached, a signal) switches forward first, and only
then deletes the throwaway loaders. It tries the switch three times; if
Golem's REST API still refuses it, it prints the `golem deploy
--revision` command that switches forward and exits non-zero. A loader
it cannot delete is named, and left. SIGKILL cannot be handled, so a
script killed so leaves the earlier deployment current.
`scripts/deploy-check.mjs` checks each way out, and that no loader is
left behind:

- `deploy-loaded-before-current`: its main deploy loaded both new
  revisions before their deployment became current, and switched
  nothing back.
- `deploy-fails-forward`: the REST API, behind a proxy, refuses the
  deployments' agent types, so the revisions cannot be loaded before
  the deployment; the script switches back, fails, switches forward and
  exits 1.
- `deploy-rest-bounded`: that call is never answered; the script exits
  within its bound, the new deployment current.
- `deploy-signal-while-loading`: SIGTERM while a loader loads a staged
  revision: the earlier deployment stays current.
- `deploy-signal-during-deploy`: SIGTERM the moment the script has
  switched back (the load before the deployment refused by a proxy):
  the new deployment current.
- `deploy-signal-when-current`: SIGTERM the moment the deployment,
  loaded, is current: the new deployment current, its loaders deleted.
- `deploy-signal-in-golem-deploy`: SIGTERM while `golem deploy` runs,
  before any deployment is current: the script stops it and exits,
  loading nothing, the earlier deployment still current.
- `deploy-forward-before-delete`: the loaders' deletion is never
  answered; the new deployment is current when the deletion is asked
  for, and the script exits 1 naming the loaders left (the check
  deletes them).
- `deploy-signal-held-call-sent`: SIGTERM after `golem deploy` has
  sent its deployment call, which a proxy holds 1.5 s more before it
  reaches Golem: the script exits 130 naming the deployment that is
  current then.
- `deploy-signal-loader-made`: SIGTERM after a loader's creation was
  asked for, which a proxy holds 3 s more before it reaches Golem: the
  loader is made, and then deleted; none is left.

Each signalled run exits within 3 s of the signal, or of the answer to
a REST call already sent when it came. Measured on 2026-12-12, in one
test run on the main server and five check runs on the second: 11 ms
to 34 ms after the signal in the 24 signalled exits that waited on no
call (15 ms to 34 ms on the main server); 19 ms (main) and 32 ms to
39 ms (second) after the answer to a loader's creation; and 1,554 ms
after the signal when the proxy held the deployment call 1.5 s.
Before, a failure or a signal deleted the loader before it
switched forward, and a signal during `golem deploy` waited for the
deploy to end.

### Golem's hold on agent creation

Golem holds the creation of agents while its server compiles an
uploaded revision or loads one into its executor, once the executor's
component cache is full. Every request through Shem's router creates an
agent (the router itself is an ephemeral agent, made per request), so
every request in that time can wait, to either component, though the
earlier deployment serves it; a request that creates its actor waits
for that creation too. Each call also makes an inbox of its own, and
can wait a second time for that ([Call inboxes](#call-inboxes)). Invocations
of agents that exist are not held. Measured on Golem 1.6.1 on
2026-12-12, not re-measured on 1.6.4 (where the deploy checks, which
hold every request to Shem's part of its time, pass); what is proven
and what is inferred is marked.

On the main local server, which had run for about five hours (68 to 76
revisions of each component), in nine deploys of about 200 requests
each:

- the server's log shows only `create_worker` slow (up to 16 s; agent
  invocations, metadata reads and deletions all under 3 s), and the slow
  calls ended together, within 0.1 s after the other component's compile
  ended, or in the second before the script saw a loader's load done (it
  looks once a second);
- the longest request took 3.2 s to 11.9 s in six deploys, and 18.7 s,
  31.1 s (held through a compile and a load) and 22.4 s in the other
  three; all 1,811 requests answered 200, the last of each deploy 1.3 s
  to 3.1 s after the script returned;
- four loops of `golem agent invoke ... exists` on existing actors, in
  four more deploys, answered all 3,056 invocations within 0.44 s,
  including the 903 made while a router request was held for 5 s to
  25.7 s.

On a second local server, started for these measurements with its own
data directory and ports (proven, each a run of a request every 200 ms
through the router during one deploy; runs in the evidence folder):

| Server | Router requests during the deploy | Longest |
| --- | --- | --- |
| Fresh, its first revisions | 36 | 2.7 s |
| After 32 revisions of each component | 194 (82 over 5 s) | 21.8 s |
| The same data, its process restarted | 35 | 3.4 s |
| 25 revisions after that restart | 213 (89 over 5 s) | 23.2 s |
| Cache of 1,024, after 32 revisions | 104 (none over 5 s) | 3.0 s |

- The hold is the running process's state, not the data: restarting
  the server on the same data removed it, and it came back once the
  cache had filled again.
- It comes with a full cache (inferred from when it starts: the default
  `max_capacity` is 32, and each deploy of this app adds a revision of
  each of its two components). The other component's compile took 1.0 s
  to 2.8 s up to revision 14 (3.7 s once, at 10), 5.7 s at revision 15,
  6.2 s at 16, and 15.8 s to 16.1 s from 17 on; with the cache at 1,024
  it grew steadily instead (0.8 s to 1.8 s to revision 7, 5.2 s to 8.5 s
  from 14 to 22), and nothing was held at revision 32. That
  larger cache cost memory: the server's resident memory was 9.4 GB at
  revision 32, where the cache keeps every revision until it has been
  idle for 12 hours.
- Agent creation, not the HTTP gateway, is held: in the run 25
  revisions after the restart, requests to an ephemeral agent with no
  Shem code (a new agent per request) waited up to 18.9 s, like the
  router's, while requests through the same gateway to eight existing
  durable agents (`/probe/{slot}`, a slot in the path) all answered
  within 0.41 s.
- In that run's stack samples (macOS's `sample`, taken during it):
  while requests were held, the executor was dropping a revision its
  cache had evicted (`CodeMemory` dropped in `ComponentService::get`,
  under `RunningWorker::create_instance`) and the compile service was
  dropping and publishing compiled code, in libunwind's
  `__deregister_frame` or waiting for its lock (`__psynch_rw_wrlock`);
  samples after the deploy showed none of it. Over the main server's 24
  earlier samples, threads were in `__deregister_frame` in 5,600 samples
  and in `__register_frame` in 404. Inferred, not proven: creation waits
  for the eviction that a load's cache lookup makes (Golem 1.6.1, read
  in its source, drops the evicted revision inside that lookup), which
  on macOS unregisters
  each of its compiled functions one call at a time under one
  process-wide lock. Which lock or queue a stalled `create_worker` waits
  in is not visible: a task that awaits has no stack to sample.

Nothing in a deploy avoids it: waiting for the compile to end before
loading did not (in one of four deploys the upload's compile alone held
requests for 22 s), throttling cannot split one compile or load, and
the upload's compile is `golem deploy`'s own. A server operator can: a
restart empties the cache, and a larger cache (the executor's
`component_cache.max_capacity`, `GOLEM__WORKER_EXECUTOR__COMPONENT_CACHE__MAX_CAPACITY`
for the local server) delays the hold for as many revisions as it
holds, at the memory above.

A pool of durable routers was built as an experiment (on Golem 1.6.1)
and cannot be the design; Golem 1.6.4 has the same check
(`validate_router`'s message is in its binary):

- Golem refuses it. An HTTP router agent (`HttpRouter`, which Shem's
  router is: it answers any path, with any status and body, streaming)
  must be ephemeral: a deploy of the router made durable failed with
  "HTTP router agents must be ephemeral" (Golem's
  `validate_router`).
- An ordinary durable agent reached through the gateway (the measured
  pool above) has fixed response mappings: a JSON body with 200, 204,
  404 or 500, or one text or binary body. Shem's router answers 503 when
  a call cannot be served in time and streams a call's elements as
  NDJSON, which those mappings cannot express; and its URL would carry a
  slot the client chooses.
- A durable agent runs one invocation at a time, so a pool slot would
  queue a second request behind the first.

So the router stays ephemeral, and the hold on its creation stays
Golem's.

### Call inboxes

Every call through the router has an inbox of its own, a durable
`ShemInbox("http-<uuid>")` that its actor sends its elements and end to
and the router polls, as a caller's in a function's worker has one
(`wk-`, `wf-`) and the waiter has one (`ext-`). A function call and a
submitted call (its receipt's record is its own inbox, kept) get one
the same way.

That is the current trade-off: a new inbox agent per router call,
whose creation Golem's hold during a deploy (above) can delay. Traced
on the main server (`SHEM_GOLEM_TRACE=1`, below), request #44 of a
deploy check: its actor had its answer 4.72 s into the deploy, but the
router's first poll of the call's new inbox, asked at +3.27 s, was
answered at +20.59 s, when Golem released the creations it held (a
probe sent at +3.19 s answered in 49 ms; the ones sent from +3.40 s were
answered at +20.43 s to +20.58 s). The call waited 17.3 s for an agent
it had made for itself.

That wait is why a fixed pool of durable inboxes answered router calls
for a time: 16 per component (`ShemInbox("pool-2-<n>")`), made and
updated by `npm run deploy` (the reaper's `pool`), each watched by two
`ShemWatcher` agents that took turns and handed over to each other.
Invariant Q forbids it: shared inboxes that are never deleted and that
other agents schedule into. So the pool inboxes, their watchers,
`poolWatch` and `hold`, and a call inbox's scheduled `check` are gone.
The reaper's `pool` now makes and moves only each component's 16
senders (`ShemSender("pool-2-<n>")`, Behaviour worth knowing), which a
test's sweep keeps, and fails if a component has more. The figures
below that name the pool were measured with it. Among them: a pool
inbox once waited 16.1 s for Golem's status
checkpoint after a snapshot, and the requests of its slot waited with it
(`evidence/snapshot-g2/`); and while each sweep was a scheduled
invocation, a gone caller's invocation was interrupted a median 5.9 s
after it went, since Golem's scheduler looks for due invocations every
2 s (`evidence/watch/`).

A call's inbox has two holders (Invariant Q):

- Its reader is the router, an outside caller's waiter (`ext-`), or a
  caller in a function's worker. Its writer is the actor or the
  function's worker that answers the call. Each names itself
  (`holder`) in each of its calls to the inbox, and is registered at
  its first one. No agent but a holder calls the inbox, and nothing is
  scheduled into it, so no invocation reaches it while Golem deletes it
  (G32).
- The reader's release is `close`: it has the end, or is done with the
  call. The writer's is `letGo`: its reader has closed the inbox, or is
  gone. Both are direct triggers, each made uninterruptibly (`owned`).
  No reaper relays them.
- The later of the two is the inbox's closing invocation: the inbox
  deletes itself there (`selfDelete`), where `deleteHelpers` is on
  ([Deleting helper agents](#deleting-helper-agents)).

The writer watches its reader:

- A reader that closes the call's inbox tells its writer at once
  (`~closed`, through its component's sender, by the reader, as an inbox
  calls no other agent): the actor looks then, reads the lease and lets
  the inbox go (`scripts/watch-events.mjs`'s watch-event-prompt, mutant
  `no-event`). It tells with `deleteHelpers` on or off: a call's inbox
  is a slot of a pool inbox, freed by its writer's `letGo` (decision
  591). A caller that
  leaves mid-call is no case for the tell either way: Golem interrupts
  its router without running its finalizers (G53), so the router can
  send nothing, and the watch's look ends the run, within Golem's 2 s
  cleanup, the gap in force and 1 s (`watch-events.mjs`'s
  watch-cancel-prompt; its mutant `no-writer-watch` is gone with
  decision 509's second point, ticket 101's to change); a closed lease alone
  never interrupts. It tells only a
  call that lasted `TELL_AFTER`, the start of the watch's first gap
  over `WATCH_PACE`: the sum of the gaps
  `ROUTER_SWEEP`, doubled each look, while they are at most
  `WATCH_PACE` (500 + 1,000 + 2,000 = 3,500 ms; `tellAfter` in
  `src/watch-pace.ts`, checked by `watch-pace-check.mjs`, mutant
  `tell-fixed`). Before then the watch's next look comes within
  `WATCH_PACE` anyway, and the tell would cost the sender an invocation
  (its oplog grows for good, G33) for less. So a short call, nearly
  every call, costs its sender what it did before
  (`sender-invocations-per-call`, 2 and 1), and `watch-events.mjs`'s
  watch-short-untold checks a short call sends none (mutant
  `always-tell`). The watch below is only the fallback, for a reader that
  ends without a word (an ephemeral router Golem interrupts and never
  resumes).
- An actor that writes to a call whose reply-to names a reader (a
  router, or a caller in a function's worker) watches that reader from
  its own timers: a `~watch` timer wire, one armed at a time, its first
  look `ROUTER_SWEEP` (500 ms) after the call starts, then at gaps that
  double up to `WATCH_CAP` (8 s, `src/watch-pace.ts`; the coordinator's
  ruling, 2026-12-17: 60 s left a dropped call running up to a minute,
  too far from the other providers' prompt cancel, decision 391),
  starting again at each new call watched. A call watched N minutes gets
  O(log N + 7.5 N) looks, not 120 N (`scripts/watch-pace-check.mjs`, mutant
  `no-backoff`; `watch-events.mjs`'s watch-backoff on a server). The
  run on 86703d00 had a never-ending call's actor look every 0.6 s for
  good, 85,000 oplog entries. What is left, one look per 8 s for a call
  that never ends with a reader gone without a word, is growth Golem
  forces: it has no event when an agent ends (G51), and it runs no
  finalizer of the agent it interrupts (G53). Ticket 95 removes the
  polling once Golem offers either. `scripts/watch-pace-check.mjs`
  checks the cap is at most 8 s and the in-run cap the same (mutant
  `cap-60s`). One look is armed at a time (decision 701): a `~watch`
  timer among the actor's timers is the armed look, due or overdue
  (`watchArmed` in `src/watch-pace.ts`), and arming moves it, never
  adds one beside it. A look out of turn (`~closed`) keeps the armed
  look and its `watchAt`. Before, two paths armed a second look that ran
  for good beside the first: the `~closed` path, and an arming after
  the armed look's time but before its wake-up (wider under load). With
  two looks armed, head-latency-2's watch-backoff counted 34 looks
  against a bound of 21. `watch-events.mjs`'s watch-armed-once reads
  every snapshot of an actor (each holds its whole state) across a
  `~closed` out of turn: at most one `~watch` timer, `watchAt` its time
  (mutant `closed-clears-watch`). watch-backoff reads its actor's
  snapshots the same way. The overdue path is checked offline by
  `watch-pace-check.mjs` (mutant `watch-armed-overdue`, the old
  "`watchAt` still ahead" guard).
- Each look reads the reader's agent metadata, a host call that makes no
  agent. An actor's card grants `view` of the router (`Shem…Http`) and
  function worker (`Shem…Function`) types only, and `lease` and `letGo`
  on inboxes; it no longer invokes the reaper's `inbox`.
- A reader Golem has ended (a router whose caller went away) has its
  call interrupted by the actor itself, as its caller's end would, and
  the inbox let go with `gone`.
- Every third look (`LEASE_EVERY`) while the gaps are under
  `WATCH_PACE / 2`, every look after, every look once its call has
  ended, and the look its reader's `~closed` brings, the actor reads the
  reader's lease from the inbox (`lease`),
  which fences a lapsed one ([Leases](#leases); `CALLER_LEASE` and
  `END_KEPT` are unchanged). A call fenced while it runs is
  interrupted.
- Once the call has ended, the actor lets the inbox go when the reader
  has closed it, or is gone, or the fenced call's kept time is up.
- A function's worker does the same from its run: a watch fiber while
  the call runs, then `releaseWhenRead` after its end, its gaps doubled
  from 500 ms up to `IN_RUN_CAP`, which is `WATCH_CAP` (8 s). One bound
  serves both watches, for how soon a dropped call is cancelled. Their
  sleeps end on time beside a pending await, longer ones across Golem's
  suspensions (G52's probe: three 12 s sleeps did).
- Golem 1.6.4 does not finish an invocation while a promise await it
  started is pending, even once its code has returned (G52). A run
  interrupted while it waits for its caller's room, or a call whose end
  came by its fence and not its promise, would leave its worker
  suspended for good. In run 44cf7103, four workers whose runs awaited a
  promise were suspended so at 15:23:26 and never resumed, their callers
  gone and their inboxes held (DG9 found them). So the provider awaits
  its own promises only through `awaitOwn`, and each `run` ends by
  completing every one still awaited, itself (`releaseOwn`). Replay
  rebuilds that set as the code runs again, from the host calls Golem
  replays, so a replayed end completes the same promises.
  `scripts/await-watch.mjs` checks a run that waits for room, one
  interrupted and resumed by Golem while it waits (replayed), and
  `leases.mjs`'s LS-6 a fenced call: in each, the worker's invocation
  finishes (mutant `own-promises-kept`, LS-6). `scripts-check.mjs` checks
  that no provider code awaits a Golem promise any other way (mutant
  `await-raw`). A function that awaits a Golem promise itself must
  complete it before it returns: await-watch's user case shows its worker
  left `Suspended` otherwise. Ticket 97 drops the completion once Golem
  finishes such an invocation itself.
- No promise await is ever dropped by an interrupt (decision 692). Each
  run's cancel await used to be interrupted at the run's end with its
  host call open, then completed by `releaseOwn`. Golem delivered that
  completion to the dropped awaiter later, live, and how soon a replay
  dropped it depended on scheduling. So a later replay of the worker
  from its creation could stop for good where its oplog has the
  delivery (the bug package's G69, run c: Start 2344). Now `awaitOwn`'s
  host await is uninterruptible, and whatever would stop an awaiter
  completes its promise instead:
  - the run's end completes its cancel promise and joins the cancel
    await's fiber;
  - `stopRun`, the only way the run is interrupted (a cancel, a fence,
    its reader or starter gone, a failed read), completes the run's room
    await first;
  - `releaseOwn` completes every await still open and waits until each
    has returned.

  An uninterruptible await nothing completes would be a new hang, and
  none is left so on a successful release. Each await is registered in
  the run's set before its host call is asked for, and `releaseOwn` is
  the run's `Effect.ensuring`, so every exit passes through it
  (`awaitOwn`'s comment gives the argument). No await of a promise
  registers once that promise's release has begun (`releaseOne`) or
  every release has (`releaseOwn`), decision 707. `releaseOne` marks
  the promise released first, before it tries the completion, and the
  mark is never cleared. `awaitOwn` reads the
  mark in the same synchronous step as it registers, and an await of a
  released promise ends at once, interrupted, with no host call. The
  case it closes: the run's cancel await is forked, and after a fast
  run its fiber first runs once the run's end has released its promise.
  It used to start then and return at once, as the promise was
  completed. Had that completion failed (G52), it would have awaited an
  open promise uninterruptibly, and the run's end, joining it, would
  have hung. The mark does not reach the host call itself (decision
  713): an async import's future is queued and first polled later by
  wasm-rquickjs's spawner, while `complete_promise` is synchronous, so an
  await registered before the mark can start its `get_promise_result`
  after the completion. A successful completion answers it at once, so
  it never blocks. A failed one would leave it blocked on a promise
  nothing completes, but on Golem 1.6.5 no failure reaches the code
  (decision 718, ticket 138). `complete_promise` on an agent's own
  promise either returns whether it completed it, or traps the
  invocation (`handle.trap`, `durable_host/golem/v1x/mod.rs:241-252`).
  Golem then retries the invocation from its oplog, under its retry
  policy, until it ends or the agent fails. Nothing is left waiting.
  `scripts/complete-trap.mjs` (shared part) pins this live. Its probe,
  `CompleteProbe` (`src/complete-probe.ts`, no Shem code), completes an
  own promise id that was never created. The invocation fails with
  Golem's "Promise not found", and its JavaScript never answers. Mutant
  `complete-returns` completes the created id instead, a completion
  that returns, and the same judge fails it. Ticket 127 keeps the
  import abort (decision 716) for a Golem that would hand such a
  failure to JavaScript.
  `scripts/own-release-check.mjs` (setup part) runs that code offline,
  its host stubbed: an await begun after a release whose completion
  failed ends at once and asks the host nothing, with mutant
  `released-unchecked`, offline only (live, a late registration looks
  like a lawful early await). Its lazy host starts the host call on a
  later macrotask: an await begun before a successful release answers
  the marker after the completion, and one before a failed completion
  blocks, asserted as the model of what a failure handed to the code
  would do (unreachable on Golem 1.6.5, decision 718). `scripts-check.mjs`'s
  own-release rule checks each of those points in the source, with
  eight mutants. Two live
  mutants break the guard: `own-release-skipped` (a stopped run skips
  completing its cancel await) and `stop-unreleased` (`stopRun` skips
  the room await). Each
  leaves an await nothing completes, and await-watch catches it by the
  run not ending within its bound (the control and room cases). The
  order is checked too: `scripts/await-dropped.mjs` (shared part) finds
  every await of a worker's own that its run's end completed
  (`ownAnsweredAwaits`). No other host call may come between the
  completion and the await's return. An await's `Start` names no
  promise, so the worker completes its own with a marker that names the
  promise by its oplog index (`ownReleased`, read only by
  `isOwnReleased`, scripts-check.mjs's own-marker rule), and the judge
  pairs each await with the completion of that promise, never with
  another await's; a marker no completion matches fails by name
  (decision 695). An await that started after its promise's completion
  is lawful and counted, not failed (decision 713, replacing 707's
  strict judge). The hazard fails by name (`blockedOwnAwaits`): an await
  with no End in a finished invocation, or in one whose own completion
  failed. In run c's oplog, all 7 such awaits
  had 6 to 10 host calls between, so the delivery was left to
  scheduling. A run's own loops, its input poll and its caller watch,
  are never interrupted either (decision 697): each sleeps in steps of
  `RUN_STEP` (250 ms), a longer gap counted in steps, and ends at its
  next step once its run has ended (`loopsDone`), and the run's end
  joins them. So no sleep or read of theirs is cut, which in DR-10's
  hung worker left a sleep with two `Cancelled` entries before the
  point its replay stopped (G69's fourth sighting). The run's end
  waits at most one step for them, after the answer. scripts-check.mjs's
  run-loops rule holds it, with mutants `poller-interrupted`,
  `watcher-interrupted`, `poll-sleeps-raw` and `watch-sleeps-raw`. The
  live mutant `await-dropped-old` restores the code
  before decision 692 (the cancel await interruptible and interrupted
  at the run's end), and the order check must catch it. The test app's
  promise awaits are uninterruptible too, except `fnawaithang`'s, the
  deliberate example of the hazard.

So a reader that leaves with a word is acted on at once, and one gone
without a word (any router whose caller left, streamed or not: G53)
within the gap in force when Golem ended it (at most 8 s), plus
one metadata read, plus a wake-up's lateness: `interrupt-prompt`'s
bound is that gap plus 1 s (`PROMPT`), counted from the call's start.
Before the backoff, the bound was 500 ms plus the same. The actor has
one watch timer for all its calls, so a new call watched pulls a look
armed further off forward to its own first gap (decision 681): before,
it only reset the gap after that look, and on an actor already watching
a long call a new call's router was first looked at up to 8 s later.
`watch-new-call` (`scripts/watch-new-call.mjs`, the latency part) holds
a long call until its actor's looks are 8 s apart, sends a new call
just after one whose caller leaves at once, and requires the new
call's first look within 500 ms plus 1 s of its wire and its end within
its own gap in force at Golem's interrupt plus 1 s (the
`watch-not-pulled` mutant, the armed look left where it was). The
pace is the one the pool's sweep had. At 1.5 s between sweeps, a call
that came just after a sweep had its router ended by Golem 1,642 ms
before its invocation was interrupted (`deploy-check-1797186833680`).
At 500 ms the end wire came 15 ms to 143 ms after Golem's interrupt on
servers running only `test.sh` (`scripts/interrupt-prompt.mjs`, its
header). A metadata read took 1.4 ms at the median and 306 ms at most
during a deploy (3,210 reads, 2026-12-15).

A receipt's record (`rc-`) keeps Invariant Q the same way since step 2d
([Deleting helper agents](#deleting-helper-agents)): its actor holds it
and admits its readers, and a waker of its own brings its deadline.
Since step 2f no relay is left: a wire to an agent not there is sent to
no one ([Deleting helper agents](#deleting-helper-agents)). A router's
own agent is still deleted through a reaper when its request ends.

Two risks remain:

- A router Golem stops with no finalizer (its caller gone) leaves its
  own agent record. Nothing else may delete it now; a pool's watcher
  used to.
- Whether Golem grants an actor `view` of a router through the card
  pattern `Shem…Http(*)`, on a phantom-named ephemeral agent, is not
  yet verified on a server. If it is denied, a gone router is found only
  by its lease, 10 s after its last poll.

The pool's runtime checks (`pool-calls-dropped`, `watch-held`,
`handover-prompt`, `deploy-router-pooled`, `deploy-pool-current`,
`deploy-pool-history-bounded`, `deploy-pool-calls-nothing`) checked
what is gone. Their replacements, for the writer's watch and the
inbox's release, are pending a server run.

A router request is traced for tests only: with the component's trace
setting `"1"` in its environment (`SHEM_GOLEM_TRACE` for a host with no
scope, `SHEM_GOLEM_TRACE_<SCOPE>` for one with a scope: this app's
`golem.yaml` sets it for the main component only), the router answers
with an `x-shem-trace` header, its steps and their times from its
receipt of the request (the actor's metadata, the deployment read, the
move, the invocation, each slow poll with the inbox's own times, the
promise, the response), and
`x-shem-trace-t0`, that receipt's time, and `x-shem-trace-agent`, the
router agent's own id, as Golem's server log names it. Without it
nothing is recorded or sent, and the router behaves the same either
way.

`deploy-check.mjs` now checks each router request to an existing actor
on its own: Shem's part, from its router's receipt of it to the end of
its answer (its actor's move, if any, apart), within 5 s. The kept
checks are in `evidence/`, whose README says how to recompute each
figure here. With an inbox made per call, in the two traced deploys
before the pool inboxes, that part took up to 17.7 s (8 and 2 requests
over 5 s). With the pool, over the 19 kept checks of 2026-12-12
(4,119 such requests), it
took at most 3.28 s in 18 of them; in the nineteenth, seven requests
took 9.8 s to 15.3 s, all for the pause below. So in those 19 checks
Shem's part is at most 3.28 s, but for that pause, which the check
fails on. A later check reached 6.1 s, for the method's timer, before
the waker that now brings a timer's wake-up (below).

In that check (a test run, `deploy-check-1797066607729`), all seven
requests were to one actor and waited on one invocation of it: it
pushed its first element to its pool inbox at +21.4 s (the router
streamed it at once), made the client for its next call (the call's
end, a trigger to the same inbox, which exists), and then its oplog has
no entry of its own from +21.51 s to +35.75 s (only the requests queued
behind it), when that call's `activate` and its end came. The other
component's revision, the actor's, was loading until then, and Golem
released the creations it held at +35.8 s. Proven, from the oplog and
the server log kept in `evidence/`: the pause, its times, that it fell
between two host calls of one agent-to-agent call, where Shem runs a
few lines of JavaScript, and that no agent was made there. Not shown:
where in Golem the invocation waited. Inferred: Golem's `wasm-rpc` call
waited behind the load. Over the 31 checks whose actors' oplogs were
kept (79,939 gaps between two host calls of an invocation), it is the
only gap over 141 ms. Shem cannot leave that call out: the call's end
has to reach its inbox. So `deploy-check.mjs` can still fail when Golem
pauses an invocation so (once in those 31 checks); it fails on it, as
it should, since the bound is Shem's and this time is not.

Most of Shem's part used to be the method's own timer. Each request
calls `alarmrun.ring` with `{ millis: 100 }`, a `Timer.Sleep` of
100 ms. Shem ran a timer on Golem only as a scheduled `deliver` to the
actor, and Golem's scheduler looks for due invocations every 2 s
(`worker_executor.scheduler.refresh_interval`, default `"2s"`). Over
2,440 requests in 23 kept checks (`evidence/scripts/timer-lateness.cjs`,
from the schedule call to the first tick after it in the actor's
queue, which may be another timer's, so a few read as early, down to
97 ms), the timer came a median 1.1 s late and over 2 s late for 109
requests; at most 2.7 s in 21 checks, 4.2 s in
`deploy-check-1797061520159` and 4.1 s in
`deploy-check-1797090084508`, a test run on 2026-12-12 with this code.
That run failed `deploy-router-shem-strict` on it: Shem's part was
6.1 s and 5.0 s for two requests, whose ticks came 4.1 s and 3.3 s late
(scheduled at 15:42:15.26 and 15:42:16.08, both arrived at
15:42:19.43, after the deploy). On the other providers a 100 ms timer
ends about 100 ms later.

Now each wake-up is also brought by a waker (`ShemWaker`, a durable
helper): the actor triggers it, it sleeps in its own invocation until
the time (never early by the host's clock, which the actor reads too),
and sends the actor the wake-up. The wakers are the actor's own, kept
(their ids the hash of the actor's agent and an index; the actor keeps
until when each sleeps, and takes the first free one, or a new index
when all are asleep): a waker made for each wake-up was made on the
actor's path, and in a deploy Golem held each such creation (its
`activate`) 300 ms to 720 ms, so the actor's queued requests waited one
behind another; that was the 4,552 ms below (the oplog of
`ShemAlarmrun(...002)` in `deploy-check-1797182399635`, kept in
`evidence/runs/`). A new waker is still made the first time an actor
needs one more than it has (its first timer, or more timers at once
than ever before).
The scheduled wake-up stays, so a deploy that ends the waker's sleep
loses nothing; whichever comes second finds nothing due and fires
nothing (an actor cannot call itself, so the waker is a separate
agent). `scripts/timer-prompt.mjs` (in `npm test`) sends 24 requests
with a 100 ms timer to new actors and holds each wake-up to 500 ms late,
read from the actor's oplog from the due time each wake-up carries; its
`timer-early` checks that none comes before that time (server mutant
`waker-skips-sleep`, a waker that does not sleep). Until 2026-12-22 the
lateness was read from the actor's first `schedule_invocation`; since
decision 671 (the actor calls its waker before it schedules a wake-up)
that falls after the due time, so on-time wake-ups read 10 ms to 27 ms
under 0 (the latency part of 2026-12-22). The figures below predate
decision 671, when that anchor sat within a few ms of the due time. Even
an early wake-up fires nothing: the actor's `~tick` fires only what is
due. With the wake-up only scheduled, all 24
came 1,535 ms to 1,825 ms late; with the waker, 2 ms to 76 ms
(`evidence/timer/`). The 500 ms is a bound for a server running
nothing else (`npm test` runs its checks one at a time; a parallel
layout must run this one alone on its server): what it shows is that
no wake-up waits for the scheduler. Under load it is no bound, and no
wait of Shem's is behind that: the time is Golem running the actor's
turn, creating its first waker and running the waker's trigger back.
Sharing a server with nine other checks (2026-12-14, Golem 1.6.4), four
wake-ups of one group of requests came 872 ms to 887 ms late; for one,
Golem's DEBUG log has the actor's `schedule_invocation` at 21.024, then
almost nothing from the whole server for 450 ms, the actor's call to
its waker at 21.556, Golem's creation of the waker until 21.946, and
the wake-up sent at 22.004. With five servers' checks on the machine,
16 of 24 came over 500 ms late, up to 3.5 s (median 1.9 s); in a full
`npm test` beside four busy servers, at most 445 ms. In
`deploy-check-1797180431634`, with a deploy under way, the 35 timers
read came a median 2 ms and at most 253 ms late, and Shem's part was
at most 853 ms. In the two final test runs of 2026-12-13
(`deploy-check-1797182399635` and `-1797183494409`, 265 timers read) the
median was 4 ms; one came 2,540 ms late, scheduled 30.6 s into a deploy
just before Golem's server logged almost nothing for 2 s (17:20:36.7 to
17:20:38.8), which held every request then. In that run Shem's part
reached 4,552 ms for requests whose pool inbox answered polls 300 ms to
550 ms late in that deploy, under the check's 5 s bound: the polls were
not late in the inbox but asked late, the actor's invocations having
waited for the creation of their wakers (above). The test's `function`
check had passed only because the timer came late: its actor (`desk`)
raced the price function against a fixed 50 ms timer, which now ends
before the function's worker agent is made and answers. Its timeout is
now its argument's `waitMillis` (10 s there), and `function-timeout`
checks the other side (1 ms).

With the kept wakers and the pool watchers, over the nine deploy checks
of 2026-12-13 kept in `evidence/runs/` (`deploy-check-1797191520855`
to `-1797205646371`, 4,160 requests to existing actors, all through a
pool inbox), Shem's part as measured, Golem's pauses included, was:

- at most 550 ms to 943 ms in three checks;
- 3,523 ms to 5,519 ms in four checks;
- 6,489 ms in one check;
- 31,023 ms in the check in which Golem failed router invocations with
  `RecoveryRequired` (`-1797195895497`).

The largest single part of the 3.5 s to 5.5 s requests was the
router's REST read of the deployment in the switch window, 2.3 s in
`-1797191520855`. The other large part was Golem's HTTP gateway, 1.7 s
between the router's returned response and the caller's receipt of its
end.

Each check in which a request went over 5 s passed
`deploy-router-shem-strict` only on Golem's proven pauses. In the
checks whose output was kept, at most 673 ms was left. These figures
come from a server that had about 220 revisions by the end of the day,
whose loads took 50 s to 66 s and whose deploys took 35 s to 156 s.
Recompute them with `evidence/scripts/shem-part.cjs`.

`deploy-check.mjs` holds Shem to Golem's own hold. Three streams run,
each a request every 200 ms, from before the deploy until 4 s after it
returns: calls through the router to one of eight actors of either
component made before the deploy (so moved to the new revision after
it, as a user's agents are); requests to `DeployProbe`
(`src/deploy-probe.ts`), an ephemeral agent whose method runs no Shem
code, which show Golem's creation hold as it happens; and `golem agent
invoke ... exists` on two actors of their own (on a pool actor it would
wait behind the router requests a hold releases to it at once: an actor
runs one invocation at a time; once, on the main server, 1.8 s). Beside
each router request and each probe, at the same moment, a request goes
to `DeployTwin` (`src/deploy-twin.ts`), a durable agent made before the
deploy: it measures the lag beside the request without creating an
agent (`deploy-nothing-held-after`, below). The probe is in the main
component, so Golem makes its agent from the same module as a
router's, whose loading runs Shem's `host(...)`: its creation costs
what a router's does, Shem's module included. It shows when Golem
holds creations; it is not a measure free of Shem, and the check does
not hold the routers to it but to Golem's own server log (below).

- `deploy-router-within-golem-hold`: every request answered, and each
  router request, those sent just before the deploy began included (one
  sent then can be received during it; before, only those sent during
  it were checked), received by its router agent
  (its creation, Golem's) within 3 s of its send, or else proven Golem's
  wait from Golem's own server log. Golem releases held creations in
  batches, not in the order asked, and not always with the requests held
  beside it: one router request, sent at +11.93 s, was received at
  +27.06 s, while the probe sent with it, and 87 others, were answered
  from +19.9 s to +21.0 s; Golem logged its router agent's `create_worker` as taking
  15,067 ms, from 3.9 ms after the send to 59.1 ms before the receipt.
  So the router's trace carries its own agent id (`x-shem-trace-agent`),
  and the check reads the server log (`SHEM_GOLEM_SERVER_LOG`, or else
  the file the process on the REST API's port writes its output to,
  found with `lsof`) from where it was before the deploy. A request
  received later than 3 s passes only if Golem's DEBUG log shows, in
  order, Golem's receipt of the request ("Begin http request handling"
  for its path, at or after the send), the creation of its router agent
  (`create_worker`), and Golem's pickup of the request's invocation on
  that agent (`invocation_queue_pickup`, before the router's receipt),
  its router on the revision current when Golem began the creation; the
  time from Golem's receipt to its pickup is Golem's, and what is left
  must be under 3 s. In the first test run on a fresh server, 159 of 159
  routers matched so: 1.0 ms to 20.2 ms from the send to Golem's receipt,
  and 3.1 ms to 29.4 ms left in all. Before, the check held the
  creation's start to within 60 ms of the send and its end to 1.25 s
  before the receipt, and failed once at 73 ms
  (`deploy-check-1797205646371`): that margin measured the network and
  Golem's own queueing, which the DEBUG log now shows; the rest of this
  paragraph is that earlier check's account. Golem's start of the request's
  invocation on the agent it made (`invoke_agent_session`, logged with
  its duration) counts with the creation when it began after the
  creation's end and ended before the receipt, so before the router
  runs a line of the request. Between the two, 0 ms to 72 ms
  (`deploy-check-1797200306814`), Golem's worker service runs, and
  nothing of the router runs, because that session starts its
  invocation. In `deploy-check-1797189110404`, 13
  routers whose creations Golem released 20.4 s to 25.0 s into the
  deploy waited 970 ms to 1,056 ms more for that start (2 ms to 150 ms
  outside a deploy), and received the request 250 ms to 315 ms after it.
  On the creation alone they were not proven, and the check failed.
  That start includes the agent's instantiation, which evaluates the
  component's JavaScript, Shem's included. Outside a deploy all of it
  takes at most 150 ms, so the rest of that second is Golem's. It
  fails without the log, without a match, when the logged duration
  does not account for the wait, or when its router was on another
  revision, as a router made in the switch window is (above). Measured
  over the 7 kept checks that matched router agents in the log by id
  (`evidence/`, 1,268 requests,
  135 of them received over 3 s after their send): Golem began each
  creation 1.1 ms to 32.2 ms after the send, and the router received
  the request 9.6 ms to 684.7 ms after the creation's logged end (a
  released batch starts together). The margins were first set from the
  10 kept checks before the traces carried the id, matched by time
  alone (874 late requests): 1.5 ms to 40.1 ms, and 59.1 ms to 828 ms,
  but for one received 9.0 s after its match, router #49 of a deploy
  just before the pool inboxes; such a request fails. Over the 22 kept
  checks with traced routers (4,934 requests, 584 sent before the
  deploy began, none of those received late), receipts within 3 s came
  at most 2,977 ms after their send.
- `deploy-router-shem-strict`: each router request to an existing actor,
  during the deploy and after, answered within 5 s of its router's
  receipt of it, its actor's move apart. This is the bound a request
  that creates nothing is held to; a request that creates its actor
  stays under Golem's hold for that creation, as its router does. A
  request over 5 s passes only on Golem's own record of the rest
  (`scripts/golem-pauses.mjs`): from the oplogs of its actor's agent
  and its call's inbox, each time one of them had an invocation queued,
  ran none, and Golem had not started the next (Golem's own steps
  between two invocations, such as the 16.1 s snapshot checkpoint
  above). Golem's DEBUG server log (the test's server runs at DEBUG)
  adds, while one of those agents had work (an invocation queued or
  under way, from its oplog), each time Golem logged it not running its
  code: waiting for room to run ("Re-acquiring concurrent-agent permit"
  to the agent's next record) and making its instance ("Creating the
  worker instance" to "Starting prepare_instance", its component
  compiled for an update included: 5.0 s once in a test run). Its
  oplog's replay is not taken off: it runs the agent's code, and a
  resumed invocation goes on live with no record of the switch
  (`scripts/golem-log.mjs`, `pauseReader`). That time is taken off, and
  what is left is held to 5 s. A gap between two host calls inside an
  invocation, in which Golem logged none of these, is not taken off
  (the 14.2 s pause of run `1797066607729` was on the main server, whose
  log, at Golem's default level, has none of these records; no such gap
  has been seen on the test's fresh servers), so a request behind one
  fails. `shem-part-proof` (in `npm test`,
  `scripts/golem-pauses-check.mjs`) runs the proof on kept records: a
  request through the inbox held 16.1 s is proven with that inbox's
  oplog and fails without it; the seven requests behind the 14.2 s gap
  are not proven; and a mover's instance re-made for Golem's update, its
  component compiled 5.0 s (`evidence/logged/`), is proven from the log
  for an invocation under way across it, not without the log nor with
  no work under way.
- `deploy-disconnect-interrupted`: once a second, a router request to
  a method that never answers, its caller gone 1.5 s later (a fourth
  stream): each such invocation is interrupted. With the pool,
  `deploy-disconnect-slot-unheld` also held each router request whose
  call shared a pool inbox with a gone caller to 5 s of Shem's part,
  and `deploy-router-pooled` checked that each request to an existing
  actor answered through a pool inbox. No call shares an inbox now
  ([Call inboxes](#call-inboxes)); their replacements are pending a
  server run.
- `deploy-disconnect-prompt`: each of those invocations' end wire within
  the watch's gap in force at the interrupt (500 ms doubling to 8 s,
  from the call's start, decision 681) plus 1 s, plus twice the
  machine's lag measured beside it in the same run
  (how far the overlapping `existing` invocations ran over their
  median), of the begin of Golem's logged interrupt of its router (its
  end less its duration, read from Golem's server log after the last
  one ended; see [Disconnects](#disconnects)). Whether the call was
  ended by its look is read from the actor's oplog alone: the first look
  whose answer says the router ended must be followed, in the same turn,
  by the call's end (ticket 32: in window8 a look came 2 ms before the
  logged interrupt's end, inside the interrupt). One later than that
  passed only on Golem's own record of the rest, from the oplogs of its slot's watcher
  and pool inbox: the time the watcher waited inside Golem's host call
  that reads a router's status, the time it had an invocation queued
  and ran none, and the time the inbox did so while the watcher waited
  on it, with the times Golem's DEBUG log shows either not running its
  code while it had work (as for `deploy-router-shem-strict`). What was
  left was held to 1 s. The watch is now the actor's own (its `~watch`
  timer), and the proof from its oplog is pending a server run. In
  `deploy-check-1797195895497`, during a deploy in which Golem took up
  to 1,620 ms to answer one status read, three end wires came 1,172 ms
  to 2,842 ms after Golem's interrupt. That run's check, without this
  proof, failed on them. Replayed with it, 989 ms to 2,563 ms of each
  is Golem's and 168 ms to 279 ms is left
  (`evidence/watch/disconnect-prompt-proof.txt`). When the check fails,
  it prints each late call's split, as decision 680 requires, and for
  any end past 1 s plus the lag even when it passes (decision 682). That
  covers the handle and router, Golem's interrupt of the router, each
  look at it with the status it read and when, each turn of the actor's
  with its `~watch` or `~tick`, and each wake-up the actor armed with
  its due time, all timed from the interrupt's begin. It keeps the
  actor's oplog with payloads as `deploy-check-<probe>-disconnect.json`
  beside the failed run.
- `deploy-nothing-held-after`: each request sent after the deploy
  returned answered within the bound plus twice its own lag. Held
  means Golem held the request for a revision's load, so a held
  request waits at least the deploy's own least load, which the deploy
  reports (`revision 1 loaded in 3330 ms, before its deployment`). An
  unheld one takes what the unheld router requests during the deploy
  took (the reference, below). The bound is the midpoint of the two
  (ticket 318, `scripts/held-after.mjs`). A deploy that reports no
  load, or one no longer than the reference, does not make the case.
  Before, the bound was the reference itself, the most of about 20
  samples: in s303d (2026-12-29) 10 of 40 unheld requests after the
  deploy, the most 547 ms, were over bounds of 454 ms to 472 ms, the
  loads 3,330 ms and 4,501 ms. `scripts/held-after-check.mjs` (setup)
  judges s303d's recorded run with the check's own function
  (`scripts/held-after-s303d.json`): it passes, with bounds of 1,892 ms
  to 1,910 ms. Its mutants: one request after the deploy held for the
  load, caught as held; and a deploy reporting no load, or a load no
  longer than the reference. Its
  lag comes from its twin: beside each router request and each probe,
  at the same moment, a request goes through the same gateway to
  `DeployTwin` (`src/deploy-twin.ts`), a durable agent made before the
  deploy whose method runs no Shem code. It creates no agent, so
  Golem's hold of creations does not hold it, and its time over the
  twins' median before the deploy is the lag the request beside it
  suffered. The reference is the most a router request during the
  deploy that Golem did not hold took, less twice its lag. Not held
  means its router received it within the longest receipt before the
  deploy (its quiet send) plus twice its lag. Each miss says its time,
  its twin's, its lag, the reference and when it was sent. A fixed 5 s
  failed a request of 5,274 ms under test-all's load (2026-12-16) that
  took 590 ms alone. The lag of the `existing` invocations overlapping a
  request (a CLI start each) missed what requests through the gateway
  suffered at load 139: 18 requests up to 7,975 ms over bounds of
  4,033 ms to 4,929 ms. With the twin, live: bounds 1,073 ms to
  1,095 ms, the longest request after 500 ms. A request held for a load
  after the deploy (`PLAIN=1` below) fails it: 33 of 40 requests, up to
  5,881 ms against bounds of 166 ms to 270 ms, their twins at the
  median. With `PLAIN=1` the deploy reports no load, so the check now
  fails as not making its case. Not making the case is always a
  failure, never a pass. `PLAIN=1` and `DEPLOY=<script>` are by-hand
  modes, and `test.sh` refuses either in the deploy part by name.
- `deploy-existing-unheld`: each invocation of an existing actor
  answered within 1.5 s (0.56 s at most over 7,169 in the kept checks).
- `deploy-router-await-bounded`: each re-attach to a receipt kept
  before the deploy, sent every 200 ms before, during and after it,
  answers with its call's end within `ROUTER_AWAIT_HOLD`. Such a
  re-attach is the router's awaited call into the actor's agent
  (`look`). The bound is not measured yet. Until the first server run
  measures it (its `router awaits` line), it is Golem's measured
  creation hold (`GOLEM_CREATION_HOLD`, 31.1 s) plus `SHEM` (5 s). Its
  mutant, `await-unbounded`, makes the router wait past the bound
  before its call.
- `deploy-loads`: the first requests after the deploy, to an actor of
  each component, answer within Golem's 60 s.

With `golem deploy` alone (`PLAIN=1`) on the second server after its
cache had filled, the first three failed: requests sent right after the
deploy waited up to 37.3 s, some were answered 503, and an invocation of an
existing actor took 19 s (its move to the new revision). Before, the
check only asked that every request be answered within 5 s of the
deploy's end, which a hold during the deploy could not fail.

A request held for the load waits 30 s to minutes: with the script
before this one (which loaded the code only after `golem deploy` had
switched traffic), 171 of 178 requests waited 38 to 40 s, on a server
with many revisions loaded (a new actor for each request then; on a
full test run that made about 1,300 agents, which filled the executor's
memory: see Behaviour worth knowing).

The load is what held requests, before any of Shem's code runs.
Observed on Golem 1.6.1 on macOS, the local server (not re-measured on
1.6.4, where `deploy-loader-creation-held` still sees new revisions
loaded before their deployment):

- `golem deploy` switches traffic to the new revisions at once; the
  first agent of a revision (the router's own, for a request through it)
  is created only once the executor has loaded that revision's code. The
  server's log shows the executor's `create_worker` taking 30 to 80 s
  (once 108 s), and requests waiting that long (167 s once, under load),
  then answered 200: Golem's 60 s cut-off does not end them. Loading the
  main component's new revision has taken 3 s to 138 s (97 s to 138 s in
  four full test runs) on a server that had taken about 150 deployments
  of this application, and 0.5 s to 5.5 s on a freshly started one.
- A stack sample of the server during such a wait (`sample`) showed
  the load (`Engine::load_code`, `CodeMemory::publish`) waiting in
  libunwind's `__register_frame` for its lock, held by another thread
  unloading code (`CodeMemory::drop` in `__deregister_frame`): the
  compilation service dropping the copy it compiled and uploaded, or the
  executor dropping a revision from its cache.
- `golem deploy` has no option to stage a deployment without making it
  current, which would close the window. Invoking an agent through the
  REST API with a `deploymentRevision` does not reach that deployment's
  code either: it checks the call against that deployment's agent types,
  but the agent runs the current one's revision. Updating an agent to a
  named revision does reach it, which step 2 relies on.

Switching to a deployment whose code is still loaded
(`golem deploy --revision N`, or the REST call above) loads nothing: it
took about 40 ms, and the next request through the router answered in
about 2 s. `test.sh` also relies on it to put an old router's call in
flight while the current code is already loaded
(`old-router-end-after-move`).

The script loads each revision in the executor that serves its loader: on
a server with several executors, an agent placed on another may still
load the code at its first request. Whether the unloading is as slow on
Linux, whose unwinder registers frames differently, is not established.

## Test

```sh
npm test                      # each part of test.sh on a server of its own
npm run properties            # generated timer properties
npm run properties:delivery   # the shared delivery properties (a copy of this app)
npm run properties:restarts   # the same, each case's agent interrupted or crashed
npm run test:parallel         # all four at once, on about ten servers (scripts/parallel.mjs)
```

`npm test` (`scripts/per-part.mjs`, decision 578) runs `test.sh`'s
setup part with no server, builds this app once, then runs each other
part in turn on a fresh server of its own (`scripts/golem-server.mjs
--prebuilt`; the old part deploys its own earlier revision), stopping
each server before the next starts. The parts are independent checks,
as `npm run test:parallel` already runs them. One server reused across
them kept every agent they made until eviction (G58), and at Golem's
memory limit it fails ephemeral invocations that must grow, as every
HTTP router does (G60, ticket 109). Each server says its peak RSS, and
a run whose server reaches 95% of Golem's limit for agents fails
(`golem-server-peak-rss`): a part that does so on its own is a finding.
Each server also keeps its RSS every 10 s in `rss.log` (kept with a
failed run) and says, at the end, how much each check of its part added
(`RSS by check`, from the samples nearest each check's start and end in
`progress.log`; `scripts/rss-curve.mjs`, decision 579), so a failing
part comes with its curve.
`SHEM_GOLEM_PARTS=<part>,…` runs only the parts named. A failed part
does not stop the others.

Golem 1.6.5 creates agents slowly under load. On a shared server each
creation took 6 to 29 s where a fresh server takes 30 to 80 ms, and
every HTTP request makes one, its router (ticket 492, bug report G78).
So a check's wall bound on an answer can fail on Golem's creation time
rather than Shem's. `scripts/creations.mjs` (ticket 467) bounds a wait
net of that time, and only that time. It counts the creations of the
agents the check's own request made or waits on: its router, named by
the request's path and query, and agents the check names by id. It
reads them from Golem's own records in the server's log (each
`create_worker`'s interval, and each instance's "Creating the worker
instance" to "Starting prepare_instance").

- Creations of other requests and agents never count, because on a
  shared server some creation is almost always under way.
- A wait whose own creation never shows in the log fails at its bound,
  unchanged.
- A check that cannot name its agents keeps its bound.

A wait on a request (`ownSignal`, `ownDeadline`, `untilOwn`) is judged
by its own agents' progress (ticket 496, decision 1089). Its bound runs
from their last record in the server's log, not from the wait's start.
Any record counts: a host call, an invoke, a kv database made, a
creation. The router is found by the request's path and query, then by
the agent id those records name, since its own executor records carry
the id and not the path. A router moving a call along every few hundred
milliseconds is progressing (G78's third observation); one silent for
the bound has stalled, and fails. Other agents' records never count,
and a wait with no own record fails at its bound. `creatingMs`, for a
check that bounds a time it measured, stays net of own creations only.

It is used by these checks: `deletion-replay.mjs` (its notes, latches
and calls, DR-8 to DR-12 among them), `router-checks.mjs`'s
`actor-fn-dispatch-stall` (its upper bound too) and
`router-interrupt-stream` (its wait for a first element, by its router
and its `hangs` agent, ticket 523; a far guard of 120 s only against a
hang), `end-parity.mjs`,
`inspection-checks.mjs`'s requests (not its listings, `getListing`,
decision 1412) and `calls.mjs`'s `shem calls` run,
and `await-dropped.mjs`. `end-parity.mjs` and `http-trigger-at.mjs`
also say their progress (own creations, or requests, answered), so
test.sh's deadline for silence stops them only while none is answered.
`scripts/creations-check.mjs --mutants` (setup part) checks its laws on
records in Golem's format. Its mutants are `count-all`, `no-net`,
`since-last`, `sum-not-union`, `say-any` and `never-shows-waits`, and
its case `own-stall-amid-others` has the check's own path stalled
while unrelated creations go on. For progress, its cases
`progress-own`, `since-last`, `own-stall-amid-others`, `never-shows`
and `signal-progress` are caught by the mutants `progress-count-all`,
`progress-since-start`, `progress-never-shows-waits` and
`routers-unlearned`. Its cases `signal-progress` and `answer-progress`
feed the request's own records from a 100 ms timer, and are judged by
that feed's progress, not by the wall (tickets 607 and 618, decision
1416). The answer comes, and the feed stops, once the feed has written
records spanning 1.2 s. A cut under the bound after the feed's last
record fails at once. A later cut was right, the feed having stalled
under load, and the sample goes on from the feed's next record, with
no count; a feed that never writes again is stopped as hung. The
mutants `signal-short`, `signal-blind`, `answer-fixed` and
`judged-unread` are caught. `scripts/bounded-quiet-check.mjs
--mutants` judges `quiet-moving` the same way, from its feed's appends,
and its mutant `quiet-total` is caught. Its `quiet-stalled` and
`total-moving` cases run a command that never ends by itself, judged
by the cut's exit and line alone, not by a time from before two node
starts (ticket 628); its mutant `quiet-never`, a `--quiet` that cuts
nothing, is caught by `quiet-stalled`, its command stopped as hung.

`scripts/route-own.mjs` (ticket 494) names a router request's own
agents from its URL: its router, and for an actor's method
(`/shem/<actor>/<key>/<method>`, its `/receipts` routes, and another
component's mount such as `/shem-other`) the actor's agent,
`Shem<Actor>("<key>")`, as Golem's log names it. A function's call and
the router's own paths name the router only, since the pooled worker
that runs a call is not known from its request. The shared part's
router requests in `same-key`, `outside-retry`, `whom-held`,
`timers-snapshot`, `stream-paths`, `restart-actor`, `resend-ended`,
`rerun-once`, `protocol-refusals`, `oplog-page`, `openapi`, `mcp-url`,
`early-input`, `doctor-url` and `creator-checks` are bounded with it.
Their bounds are unchanged, and Golem's REST API reads keep theirs.
`receipt-retention.mjs` bounds its router requests so too, and each of
its waits on a record net of Golem's creation of that record's agent
(`agentOwn`, part b); its wait for a parked reader is net of the
reader's request's own agents. The router requests still bounded by the
wall in `deletion-replay.mjs` and `router-checks.mjs` are bounded so too
(part d). The shared part's `curl` requests in `test.sh` run through
`scripts/own-curl.mjs <seconds> curl ...` (part e), which cuts the curl
at its bound net of its URL's own agents' creations and exits 28, as
curl's own `-m` does. One keeps curl's `-m 3`: the `whom` check's
`wait`, a call that never ends, which the check cuts itself once it has
read the handle. `scripts/own-curl-check.mjs --mutants` (setup part)
checks it against a local server and a log in Golem's format. Its
creation record is fed by the request's own progress: the server writes
it when the curl's request arrives, not from a timer (ticket 627,
decision 1416's shape). A cut fails `own-creation` only if the record
was written within the bound from the run's start; a later write was
the feed's stall, and the case goes on with its next run, with no
count. No case races two timers or times itself from before a process
start (ticket 628): `answers` is answered on arrival, `cut` is judged
by its exit, `own-creation` is answered 8 s in under a 20 s creation,
so a plain 2 s timer cuts it 6 s early, and `others-creation` is never
answered. Its mutants `wall`, `exit-curls` and `no-kill` are caught.
A wait on a call that a pooled worker runs (part c) learns its worker
from the first record that carries the call and names the worker, the
call's own log entry at its start (`workerOwn()`, then `learn(name)`).
From then on it is judged by that worker's progress (`untilOwn`), and
before then it keeps its bound. `trigger-at.mjs` and `fn-cancel.mjs`
wait so on their runs, and `deletion-replay.mjs` on a worker's slot
freed (`agentOwn`). Four kinds of wait keep their bounds:

- `fn-cancel`'s `END_WAIT` is the latency a cancel is held to.
- `timers.mjs`'s bounds are a timer's lateness.
- `input-bound.mjs`'s reads are counts other actors keep, none naming
  the worker.
- `deletion-replay.mjs`'s other waits are on pool inboxes or on Golem's
  REST oplog catching up with a parked worker.

`scripts/route-own-check.mjs --mutants` (setup part) checks it.

Before deploying, `npm test` runs two static gates on `src`. The
Q-gate (`scripts/q-gate.mjs --mutants`) checks, over the whole provider, that no
agent awaits a call to an ephemeral
agent (its rule 9, which replaced `scripts/relay-gate.mjs` when the
relays went). Its rule 3 checks that every self-deletion is behind
`deleteHelpers` (mutant `delete-without-switch`). Its rule 10 (G38,
ticket 13's rule 4) checks that a closing method, one whose invocation
can delete its own agent, is only ever triggered or scheduled, never
awaited (rule 11, on the last-word proof, went with it, decision 503). An awaited
call whose callee deletes itself is retried by Golem, which makes the
callee again and may abort the server mid-deletion. The closing methods
are derived from each helper's methods and its local functions,
transitively: the reaper's `reap`, a
worker's `run`, an
inbox's `close`, `letGo`, `leave` and `expire` (an input slot's `inClose`
and `inRelease` free a slot and delete nothing), and the waker's
`expireAt`. Its rule 13 refuses an agent
that calls or triggers its own agent: a client of its own type got in
its own implementation (`ShemInbox.client.get(` in the inbox's, say),
which Golem refuses ("RPC calls to the same agent are not supported"),
the agent ending Failed (commit 72ccb77b's record; mutants
`record-self-trigger`, `release-self-trigger` and `actor-self-trigger`).
Its one exception is an actor's wake-up, scheduled into itself: a
scheduled invocation, which Golem accepts into the agent itself, unlike
an RPC, into an agent Shem never deletes; an actor's trigger or awaited
call to itself is refused. Its first run found an input agent's
`release` triggering its own `settle` (06de53f3), since fixed (decision
503); the input agent is gone since decision 591, and the mutant
`release-self-trigger` now has the pool inbox's `inRelease` trigger
itself.
Failed is never kept or deleted, so the server checks' samplers
(`scripts/agent-state.mjs`, used by `receipt-retention.mjs`,
`deletion-replay.mjs`, `old-agents.mjs`, `router-checks.mjs`,
`helpers-gone.mjs` and `oplog-page.mjs`) fail at once on a helper Golem
has Failed. The core's gen-try gate
(`node ../shem/test/gen-try-gate.mjs src`)
checks that no `try` with a `catch` or `finally` wraps a `yield*` in an
Effect generator, because a failure, defect or interruption skips that
`catch` or `finally`.

An actor whose agent Golem has left Failed (ticket 489, decision 1082)
answers a later call 503 `Unavailable` `NotHosted`, `ran: false`,
naming the actor, its key and Golem's "Previous invocation failed",
never the router's 500. The call whose invocation failed ends 409
interrupted. A triggered `deliver` has no invoker to hear its failure,
so the router reads the actor's agent status at most once per watch
pace while that call has no end (`actorAgentFailed`).
`scripts/failed-agent.mjs`, in the guard part, fails an hbnote's
invocation through a traced-only knob. The other component's untraced
`ofail` shows a default deploy ignores the knob. Its mutants are
`failed-agent-500`, `failed-agent-unwatched` and `fail-knob-untraced`.
Golem's own trap that leaves an agent Failed is G43 (ticket 502), and
the check reaches it with a second traced-only knob that ends the
invocation with an interruption raised out of it, no defect.

A crashed turn on Golem means what core's `crashed()` means (ticket
489 part 2a, decision 1086). A defect raised out of a method Shem only
triggers or schedules (an actor's `deliver`, `refused`, and its refusal
of another protocol) is caught in `steady` (`crashedTurn`): the agent's
state `Ref` is set back to its value at the turn's start, and the wire
is received again by core's host as crashed (`receiveCrashed`), which
reports the defect once, ends the turn's call interrupted with its
emitted count, and keeps nothing of the turn. The agent is not failed.
Core's `test/crashed-host.ts` (CR1 to CR4) checks the host's side.
`scripts/failed-agent.mjs`'s router-crashed-turn, in the guard part,
has an hbnote's `set` die after its write: that call ends 409
interrupted, a `get` answers the note as it was before, the agent is
not Failed, and a later `set` and `get` answer as any do. Its mutants
are `steady-no-catch`, `state-not-restored` and
`carried-call-not-ended`.

A crashed turn of a method other agents await (part 2b, decision 1402,
protocol 15) is dropped the same way (`awaitedTurn`), and its caller
hears it typed instead of the agent being failed for good. The method's
declared error stays `Refused`, frozen: the callee answers it with its
text `DEFECT_MARKER` and the defect, and the caller reads it back
(`readRefused`) and dies `ShemCalleeDefect`, so its own turn is dropped
in turn. (A union of `Refused` and a defect struct is refused by
Golem's codec, and any type it accepts would change the frozen one.)
No refusal reads as a defect: every `Refused` comes from `refuse` or
`calleeDefect`, every reason begins with an agent type's name, and
`refusedText` prefixes a reason that looks like the marker. No caller
of another protocol hears a defect, for which a refusal means
`ran: false` and safe to make again, because the callee checks the
caller's `p` before its handler runs. `scripts/refusal-text-gate.mjs`
(setup, RT1 to RT4) checks each, with the mutants `marker-unguarded`,
`raw-refused-built`, `reason-from-callee` and `defect-before-gate`.
`scripts/failed-agent.mjs`'s router-awaited-crash has an actor's `look`
crash: the attach to a submitted `set` is answered within 120 s, never
a hang, the agent is not Failed, and a `get` then answers the note the
set wrote (mutant `defect-untyped`).

`scripts/golem-server.mjs --restartable` also lets a command crash the
server and start it again on the same data and ports: it writes the
file `SHEM_GOLEM_RESTART` names with a fresh nonce
(`scripts/restart-server.mjs`), and waits for `<that file>.done` to name
that nonce (with the time of the kill). The server writes it only once the
restarted server is ready, by the same wait as its first start
(`serverReady`: its ports file, then Golem's "starting services" phase
begun in its log, then the readiness evidence: its API's healthcheck on
the first start, and on a restart a `DeployProbe.ping` answered), so an
earlier restart's answer never stands for a later one.
`scripts/restart-check.mjs` (the pool part) restarts twice, the second
held by SIGSTOP past its ports, each followed by a first call; its
mutants are `stale-done` and `ready-on-ports`. The recorded experiment V2' (in the
research note `shem-golem-deletion-safety.md`) used it; its script,
`scripts/quiesce.mjs`, went with the last-word proof (decision 503).

Each starts a Golem server of its own (`scripts/golem-server.mjs`) and
never touches the one on the default ports (9881, 9006), which is left
for manual use. The server runs fresh, `golem -vv server run --clean`,
with ports Golem picks (`--router-port 0` and the others, read from its
`--ports-file`), its data directory and log under a new
`shem-golem-server-*` directory under the harness's root (below). Its
HTTP API is reached at
`shem.localhost:<port>`: the `httpApi` deployment names a `subdomain`,
and `golem.yaml` includes `golem-server-ports.yaml`, written with the
server's ports (`localServer`), so that Golem expands it to that port.
It runs under a memory budget of 160 GiB (`--system-memory-override`,
`--memory=<size>` for another; decisions 574 and 577). Golem admits
agents within about 128 GiB of it and evicts idle ones to stay inside,
as a production server does. The budget is about twice the suite's
measured peak (about 80 GB live at full run 4's 96 GiB limit), so a run
does not reach it: at the limit Golem fails an ephemeral invocation that
must grow, as every HTTP router is, with "Out of memory", where it
restarts a durable one (Golem report G60, ticket 109). An HTTP request
can therefore fail under memory pressure on Golem, unlike on the other
providers. Without a budget, Golem takes 80% of the host's
RAM whatever else the machine uses, and the suite's idle helpers (about
90 MB each) grew it until macOS killed it (Golem report G58). Each run
prints the budget the executor logged, `golem-server-memory-budget`, and
stops when it is not the one asked. A failure from eviction or reload
is a finding, not noise.
The server and every Golem CLI call are the Golem the repository
declares (`GOLEM_VERSION` 1.6.5, installed as described below), put
first on `PATH` as `golem` by `golem-server.mjs`, `test.sh` and
`scripts/parallel.mjs`.
`scripts/golem-version.mjs` refuses a binary that says another version,
naming both, before any server starts (mutants `version-unchecked`,
`bin-missing`). The setup part also refuses uncommitted dependency
changes (`scripts/deps-gate.mjs`, decision 575): `package.json` or
`package-lock.json` differing from HEAD, or a package installed at a
version the lockfile does not give (mutants `lock-edited`,
`manifest-edited`, `installed-other`), and `golem-server.mjs` checks
again after its deploy and at the run's end (`build-rewrites-lock`).
Every build the suites run is `golem build --skip-check`. Observed on
Golem 1.6.5 (an observation for John, not a bug report): `golem build
-Y` without it applies its `check` step's "required changes",
moving `package.json` to the SDK Golem's templates name (2.0.5) and
installing it, and writing `AGENTS.md` and `.agents/skills/`. The
CLI's help describes that step only as checking tool requirements.
The run's commands get the server through `GOLEM_BUILTIN_LOCAL_URL` (the
CLI), `SHEM_GOLEM_API_URL` and `SHEM_GOLEM_HTTP` (the scripts), and the
agents through `SHEM_GOLEM_AGENT_API_URL`, which `golem.yaml` passes to
them as their `SHEM_GOLEM_API_URL`, and set `SHEM_GOLEM_HARNESS=1`.
Nothing falls back to the default ports (decision 557). On import,
`scripts/env.mjs` refuses a server variable naming 9881, 9006 or 9007,
and gives an unset `GOLEM_BUILTIN_LOCAL_URL` a dead URL, so a Golem
CLI it runs fails instead of reaching 9881. Every script that runs the
CLI imports it. A child given an environment of its own is given that
URL too. `test.sh` refuses within its first second, in one line, when a
part past setup runs without the harness or names a default port, or
when nothing is deployed and the old part, which deploys, is not run
("nothing deployed: run it through scripts/golem-server.mjs --prebuilt
(or --deploy)"). `scripts/deploy.mjs` takes all of its server
variables or none (`scripts/deploy-server.mjs`). With none, it deploys
to the developer's own localhost:9881 (`npm run deploy`, supported).
Under the harness it requires all of them, and none may name a default
port. It never takes a mix. `scripts/own-server-check.mjs` (setup part)
checks all of this, with mutants `import-dropped`, `env-unnamed`,
`mix-allowed`, `harness-unguarded` and `deployed-unchecked`. At the end,
on failure or on a
signal too, the command's processes are stopped, then the server
(SIGTERM, and SIGKILL 5 s later: its data is thrown away), anything
left in its process group is killed, its port is checked free, and its
directory deleted; a run that leaves any of these behind fails, and so
does a server that exits while the command runs (said at once, as every
later call fails for want of it).

The SIGKILL is said, not a failure. After a full run Golem does not
stop within 5 s of SIGTERM (1.6.1 and 1.6.4 alike; the cause was
sampled on 1.6.1): its services stop within milliseconds
(the log's last line is the executor's
`ShardService.clear_assignment`), and then the process drops its tokio
runtime, which waits for a blocking thread that drops the component
cache. Each compiled component's code memory unregisters its unwind
frames one at a time through macOS's libunwind (`__deregister_frame`,
2,260 of 2,261 samples of that thread, taken 5 s after SIGTERM). The
process stopped 25.8 s and 28.5 s after SIGTERM in two runs
(2026-12-14). Nothing is left to save by then.

A failed REST call says why in full: a request that got no answer
(status 0) carries its cause, such as `ECONNREFUSED` or
`EADDRNOTAVAIL`, in `golemRest`'s text, in `run-agents-seen`'s
questions about senders it did not find and in `old-agents`'s answers,
which are no longer
cut at 120 characters. Scripts that trigger an invocation through the
CLI pass `--no-stream` and are bounded: in one run Golem never answered
a reaper's `hold`, and the CLI's live stream, which reconnects every
10 ms until it sees its invocation's result (never, for a trigger) and
does not stop on "agent not found", sent 366,348 requests in 15
minutes, while every other client's requests stopped reaching the
server. The server logs at `-vv`, with DEBUG only for the targets the
checks read (`GOLEM_LOG_FILTER`, `SERVER_LOG_FILTER` in
`golem-server.mjs`): the records the deploy checks read to prove Golem's
part of a request's time (`scripts/golem-log.mjs`), each invocation's
pickup, recovery, stop, RPC and outcome. Golem 1.6.4 writes its log to
stderr unbuffered, under a lock, and a full DEBUG log of every host call
stalls the server (G49). Set `GOLEM_SERVER_DEBUG=1` for a diagnosis run
that needs the full log (envload, g34sig): `-vvv` with sqlx at DEBUG,
about 600 MB a run. The runner also records the machine's load every 10
s (`load.log`, the 1, 5 and 15 minute averages), keeps it with a failed
run's evidence, and sums it up after the summary line (`load: … samples,
… to …, mean …`). Set `SHEM_GOLEM_KEEP_LOG` to a file path to keep that log:
an absolute path whose folder exists outside the repository (symlinks
and `..` resolved), naming no directory. Any other value is refused
before the server starts, quoting it (ticket 403, decision 1034;
`scripts/keep-log-check.mjs`). In a run of several server parts
(`npm test`, `scripts/per-part.mjs`), each part keeps its own log, the
part's name before the extension: `golem-server.log` is kept as
`golem-server-shared.log`, `golem-server-deploy.log` and so on. A run of
one part keeps the path as given. `node scripts/per-part.mjs
--keep-logs` prints each part's path (ticket 466, decision 1067).
A run that fails keeps its evidence without being asked, whatever that
says, in a folder of its own under the harness's root,
`shem-golem-failed/<time>-<pid>/`: before the server's
directory is deleted, `golem-server.mjs` writes the server's log,
gzipped, the checks' progress records, and the records its checks wrote
in `golem-temp/` (deploy-check's, each request's times and its twin's),
so a failure in `code/test-all.mjs`, whose run directories are deleted,
can still be read. A check writes its own evidence through `scripts/evidence.mjs`
(`writeEvidence(check, name, data)`, into `SHEM_GOLEM_EVIDENCE`, a folder
of the server's): a failed run keeps it as `evidence/`, and a run that
passes keeps nothing (`scripts/evidence-check.mjs`, with the
`evidence-not-kept` mutant). When a check finds the server answering no
new request (`golem-server-unanswering`), `golem-server.mjs` captures
what the server is doing before its teardown kills it, into the failed
run's `evidence/capture/`: whether it is alive, its state, CPU and RSS
(`ps.txt`), its open files and connections (`lsof.txt`, counted by TCP
state), a 10 s `sample` of its threads (`sample.txt`) and the
machine's memory (`system.txt`: free, swap, the kernel's pressure), so a
deadlock, a busy loop and a dead process can be told apart
(`scripts/server-capture.mjs`, its `--check` and `no-sample` mutant in
the setup part; ticket 327). A check that reads a pooled worker's oplog
or stream reads only its own call's run, found by its handle or its run
tag (`scripts/call-slice.mjs`, and the judges in
`scripts/call-judges.mjs`): a worker is reused by every call (decision
598), so an earlier call's entries would pass for this one's. Each
judge's mutants (an earlier call of another handle, which the old
reading took and the judge refuses; a duplicate of the call, caught; an
empty lookup, failed at once and named) run in the setup. The run says
where (`failed run kept: <dir>`). The
newest failed runs are kept while their total size is within a budget, 5
GB unless `SHEM_GOLEM_FAILED_BUDGET_GB` says otherwise (in GB, a
fraction allowed); the newest is always kept, and the older ones past
the budget are deleted, each named (`failed runs deleted, past the
budget: ...`). A count of five lost a run's log to the failures after it
(2026-12-16). Before this, a failure's log was deleted with the server,
along with the oplogs of the agents involved (a `handover-prompt`
failure, 2026-12-15).

The run's exit is its verdict: it fails if, and only if, a check fails.
A check fails by saying `not ok`, whether the command or
`golem-server.mjs` says it. A command that exits 0 after a `not ok`
fails the run. A command that exits non-zero without one also fails
it, and `golem-server.mjs` adds a `not ok` line saying so. Its own
failures fail the run as well: no server, a failed deploy, a hang, or
something left behind. Stopping the server by force, with SIGKILL 5 s
after SIGTERM (Golem's known slow exit), does not fail the run, because
its data is thrown away. A run stopped by a signal exits 130, and keeps
its evidence as a failure does: a run stopped by hand is most often one
that hung, and its
server's log says where.

A hang fails instead of sitting silent. Each check in `test.sh` runs
under a progress deadline (`scripts/progress.mjs`): a check that prints
no `ok`, `not ok` or `#` line for its deadline is said to hang, with
its last lines and the server's last log events, its processes are
stopped, and it fails. `golem-server.mjs` keeps a deadline for the whole
command too (`--progress=<minutes>`, default 8), counting the checks'
progress, so a hang between checks (a Golem CLI call, a deploy) or in a
properties suite fails the same way, naming the check running if any,
and the server is torn down as usual. Each deadline is about three
times the longest silence seen in passing runs, and two minutes at
least; every run says its silences at its end (`longest silences`).
Measured on 2026-12-14 (Golem 1.6.1 and 1.6.4): `held-bound` 96 s
(deadline 5 min), `deploy-check` 74 s (4), `watch-held` 48 s,
`throughput` and `old-agents-check` 41 s (3 each), every other check
34 s or less (2), and the whole command 141 s (8). A deliberately
hung check, and a hang between checks, each failed so within their
deadlines, leaving no process or directory behind.

A server that stops answering fails the run at once, with that cause.
After a check that hangs or fails, `progress.mjs` asks the server one
new request (a Shem actor's method, through a router, as every check's
requests go). If it is not answered within 60 s, the check says the
server answers no new request, with the server's last log events, and
every check after it fails at once as not run, naming the check during
which the server stopped. Before, each later check waited out its own
deadline. Golem 1.6.4's executor stopped taking calls mid-run twice on
a busy machine, in one of four full runs side by side in each of two
waves, both during `held-bound`'s HB-C2. An agent's status checkpoint
write began and never finished, and every one after it waited too. The
executor sat idle with its health check passing, and every new
request's router stopped at "Calling agent" (`evidence/executor-stopped/`).
In a third such run, Golem stopped finishing agent creations instead,
the new request's router among them.
That is Golem's, and no check can pass after it. Two faults of the harness
itself under load are fixed too. `progress.mjs` read the whole server
log to quote its tail, and a log over 512 MB threw there; the hung
check was left running and timed out the checks after it. It now reads
the last 400 KB, and stops the check before saying anything about it.
`golem-server.mjs` threw when the data directory could not be removed
(ENOTEMPTY, with that orphaned check still writing). It now says so and
fails the run. `deploy-check` says when each phase ends: the streams
sent, the deploy's exit, the streams' end, and Golem's log read with
its size and time. A stall now shows the phase it stalled in. With four
servers side by side (load average about 19), one run's deploy took
20 s, its streams ended 5 s later, and its 152 MB of log read in 0.7 s.
`golem-server.mjs` stops the command as soon as a check records that
the server answers no new request, so the CLI calls `test.sh` makes
between checks, which have no bound of their own, do not wait out the
8-minute deadline.

The deploy check's hang under load was Shem's, and is fixed.
`scripts/deploy.mjs` asked the reaper for its `revision` and `pool`
through `golem agent invoke` without `--no-stream`. The reaper is a
phantom that deletes itself once it has answered, so the CLI's live
stream of its output reconnected to an agent Golem reported not found,
without pause. In one run that came to 4,463 connections a minute,
which held every other request to that server, the deploy's own among
them, past the check's 4 minutes. Both calls now pass `--no-stream`,
which still prints the result. In the next wave of four, after that
fix, three deploys were stopped as hung that were not: each was still
going, step by step, when its 4 minutes ran out. In one, the new
revisions took 75 s to load before the deployment, and Golem took 55 s
to start the reaper's `revision`, which then ran in 84 ms. The deploy
said each step as it finished, but `deploy-check` kept those lines to
itself. It now says each as a progress line (`# deploy-check: deploy:
...`), so a deploy that stalls fails naming the step it stalled in,
and one that goes on is held to `scripts/deploy.mjs`'s own bounds for
each step. A failure `deploy-check` did not expect, such as a setup
request that timed out (the wave's fourth server, whose Golem left
113 of 379 agent creations unfinished: `evidence/executor-stopped/`,
run 3), is
now said as `not ok` with its place in the script, where it was
Node's bare `TimeoutError`. Three more faults seen with four servers
side by side are fixed too:

- The reaper's `pool` took an update call that got no answer within
  its 10 s (status 0) for a refusal, and failed the deploy. Golem had
  logged that update 9 s after it was sent and made it in 57 ms. Such
  a call now counts as asked: the agent's revision decides, waited for
  within `POOL_UPDATE_BOUND` as any other, and a failure names the
  unanswered call.
- `deploy-check` rewrote `golem.yaml` in place while its own `golem`
  calls read it, and one call found it empty ("Application name not
  found"). It now writes a new file and renames it over the old one.
- `rerun-once`'s actor cut read the worker's oplog while Shem's reaper
  was deleting the worker. Golem answered 500, "is unreadable: missing
  oplog entries in range [36..=36]", not 404
  (`evidence/oplog-read-during-delete/`). That read is part of the
  check only when the worker is the agent cut, and a failed read now
  fails only then.

`deploy-check`'s time bounds (`SHEM`, `EXISTING`, `FREE`, `TAIL`,
`PROMPT`) are measured on a server running nothing else, and a failure
of one now says so. With three other servers deploying on the same
machine, routers were received over `FREE` with no creation logged for
them, and Shem's part went over `SHEM` with up to 6,763 ms not proven
Golem's.

`deploy-check` now makes its own two actors and opens `hangs` before
its streams start, not while they run. With three other servers busy,
Golem took 24.3 s to create the router of `hangs`'s opening and 34.3 s
more to run it, past that request's 60 s, so the check failed before it
began. In the last wave of four, late in each run, Golem was slower
still. One mover's creation took 62.5 s, and a reaper's `revision`
85 s from its call to its answer. One deploy then failed with its pool
inboxes unread: "pool-2-0 is on revision undefined, not 2, 60000 ms
after its update was asked for", every metadata read in that minute
unanswered. The other two were stopped as hung, one waiting on a
reaper's `revision` and one in the pool step, each with its last step
said, and each server then left the probe unanswered.
Those are Golem's latencies on a loaded machine. A layout runs
`deploy-check` alone on its server.

`held-bound`'s HB-CH1 asked once whether a pool inbox or an inbox of
its own held the call, and read that one from then on. In the same
wave it failed in all four runs with "the call's inbox has it", and
passed alone. It now looks at both until one has the call, failing if
the turn is applied first. A call let go after its turn was applied,
between two reads, ends the loop, and a failure names the inbox read.

Before, the tests ran on the main server, whose state aged over days of
runs: hundreds of deployments, and Golem's pauses (held inboxes,
creations on revisions no deployment had current) that a fresh server
does not show and its default log level did not record.

`test.sh` needs the other packages' dependencies installed
(`../shem-cloudflare` for the `esbuild` the cards
script uses). It forces a full build (the copied Shem changes without the
components' sources changing). Each run's server is fresh, so no agent
from an earlier run keeps running old code.

The server and every Golem CLI call are the Golem the repository
declares, `GOLEM_VERSION` in `scripts/env.mjs` (1.6.5; decision 515,
ported from ticket 32's gate). Its binary is `GOLEM_BIN`, else
`~/.tmp/shem-golem-1.6.5/bin/golem`: a wrapper around the release
binary (`libexec/golem` beside it, from golemcloud/golem's v1.6.5
release for the machine) that gives it a CLI config directory of its
own (`--config-dir ~/.tmp/shem-golem-1.6.5/config`), so a run never
reads or writes `~/.golem` or uses another `golem` on the machine.
Install it so:

```sh
I=~/.tmp/shem-golem-1.6.5; mkdir -p $I/libexec $I/bin $I/config
gh release download v1.6.5 -R golemcloud/golem \
  -p golem-aarch64-apple-darwin -O $I/libexec/golem
chmod 755 $I/libexec/golem
cat > $I/bin/golem <<EOF
#!/bin/sh
exec "$I/libexec/golem" --config-dir "$I/config" "\$@"
EOF
chmod 755 $I/bin/golem
```

`golem-server.mjs`, `test.sh` and `scripts/parallel.mjs` put a link to
it first on `PATH` as `golem` (in `shem-golem-bin-1.6.5` under the
harness's root).
`scripts/golem-version.mjs` refuses a binary that says another version,
naming both, before any server starts (setup's mutants
`version-unchecked`, `bin-missing`). The server's data directory and
ports are `golem-server.mjs`'s own as before: a fresh directory under
the harness's root, and ports the OS picks.

### Where the harness keeps its directories

Every directory the harness makes is under one root
(`scripts/temp-root.mjs`, ticket 436). By default the root is the OS's
temporary directory, `os.tmpdir()`: `$TMPDIR`, else `/tmp` on Linux.
`SHEM_GOLEM_TMP` overrides it with an absolute directory that is there
already. Any other value is refused before anything starts, and
`golem-server.mjs` and `parallel.mjs` exit 2 naming it.

Under the root:

- `shem-golem-bin-<version>/golem`: the declared binary's link
  (`golem-version.mjs`);
- `shem-golem-server-*`: each throwaway server's data and log, and
  `shem-golem-failed/<time>-<pid>/`, a failed run's evidence
  (`golem-server.mjs`);
- `shem-golem-parallel-*`: a parallel run's builds, clones and logs, and
  `shem-golem-artifacts-<version>`, Golem's built-in artifacts
  (`parallel.mjs`);
- `shem-golem-lockcheck-*` and `shem-keep-log-*`: the checks' stand-ins
  (`lock-check.mjs`, `keep-log-check.mjs`);
- `tree-snap-<part>-<pid>.json`: a part's snapshot of the tree
  (`per-part.mjs`).

The servers listen on TCP ports, and nothing under the root is a Unix
socket, so a long root, such as macOS's `/var/folders/...`, meets no
socket path limit. Setup's `scripts/temp-paths.mjs` fails on any file
of `src/` or `scripts/` that names a fixed temporary directory. Its
pattern is the one shem-console's guard reads.

Each run looks at the agents it made at its end (`run-agents-seen`;
`scripts/run-agents.mjs seen`, which `npm run test:parallel`'s property
servers use too, through `scripts/seen.sh`). It notes this app's agents
before the run, and afterwards fails unless one look finds agents the
run made, those it is known to have made among them, and each
component's 16 senders, none missing and none more. It deletes none:
every server a run uses is its own, thrown away with its data at the
end (`scripts/golem-server.mjs`). Before, the run deleted each agent it
made by name, 16 at a time, which bought nothing on a server about to
go, and a sweep of 632 agents ran silent for 8 minutes, past the hang
guard (ticket 322). It lists them through Golem's own interface, the
REST API's paged listing of each component's agents
(`POST /v1/components/{id}/workers/find`, `precise`): listing is admin
use, fit for tests (decision 502). Before, it read each agent's oplog
databases in the server's data directory, every layer of them, as
Golem's own scan does (`scripts/oplog-read.mjs`, still checked in the
setup part); Golem's on-disk layout is its own and can change without a
word, so the look no longer depends on it. A look that cannot see the
agents fails rather than finding nothing: both components must resolve,
and every page must be answered. A page has no wall bound: the look is
judged by its progress (ticket 490, decision 1085). It prints a line on
stderr for each page answered (`# run-agents: <component>: page <n>
answered, <k> agents so far, in <s> s`) and nothing while a page is
awaited. Each look runs under `scripts/progress.mjs` at the hang guard,
in `test.sh` and in `scripts/seen.sh`.

- A page never answered leaves the look silent, so it fails as hung at
  the deadline.
- A slow page that is answered passes. At Golem's memory limit a page
  of 500 took about 10 s and the last page 24 to 89 s, unexplained
  (G60). The 30 s bound a page had before failed the pool part's look
  on main.
- A page that answers its own cursor as the next fails at once.

Each page goes through core's `longFetch` (`shem/node`): Node's own
`fetch` would end a page unanswered for 300 s, a bound of its own
(ticket 637).

`scripts/run-agents-check.mjs --mutants` (setup part) checks this
against a fake listing, with mutants `page-bound`, `silent-pages`,
`heartbeat`, `cursor-unchecked` and `plain-fetch`. Its `undici-limit`
runs the look under a global dispatcher that ends headers at 500 ms, in
place of Node's 300 s, and answers the page only once a probe sent
after it under the same limit was cut: `plain-fetch` fails it alone.
Its `page-progress` runs 13 pages, 12 of them 3 s apart, under a 30 s
deadline for silence, and is judged
from the fake's own writes: a cut while a real gap between them
reached the deadline was the feed's stall, and the case goes on with
its next run, with no count (ticket 628). The look fails
unless it finds agents the run made, among them those `test.sh` names
as made by the run (a counter of this component and a relay of the
other); before, a look that saw nothing read as "deleted: 0; left: 0"
and passed.
`scripts/scripts-check.mjs` (setup part) keeps both from going wrong
again: TypeScript's checker over the scripts finds no undefined name
(the sweep's summary still named the pool step 2c removed, and threw;
mutant `pool-count-kept`), and no request assigned in `test.sh` ends
the run when it fails (`client-api-http`'s timed-out `curl` ended the
first server run of Invariant Q under `set -e`, so the checks after it
never ran; mutant `curl-fatal`), and every script that reads oplog
pages reads every page's `entries` through `items`
(`scripts/oplog-items.mjs`), each read checked, not just the file's
import; only a page's length may be read raw. An entry over 1 MiB comes
as an `Omitted` item with no `entry`, and `e.entry.type` threw (ticket
32's gap 5: `trigger-at-crash` and the cut-once checks; mutant
`items-dropped`). DR-7's `invoked` read one page raw in a file that
imported `items`, and threw at a large invocation (mutant
`invoked-raw`, decision 688). A ShemLog page is read through
`scripts/shem-log.mjs` instead. Every script also reads an entry's method
through `methodOf` from the same file: Golem keeps a pending or started
invocation's method in the entry's `invocation`, a finished one's at the
top, and `watch-events.mjs`'s raw `entry.methodName` read found no
`letGo` in run 44cf7103 (mutant `method-raw`). No script prints a
parsed response body through `String()` or a template: a body that is
an object read `[object Object]`, and MC-5's 503 in a latency run lost
its reason that way; each prints it as JSON (mid-call.mjs's `shown`;
mutant `body-coerced`). A check that waits on a
deploy or a build (`watch-moved`, `deploy-check`, `deploys`) says its step and
elapsed time every 30 s while it waits
(`scripts/said-progress.mjs`), so a slow deploy is told from a hang:
`watch-moved` sat silent 3 min in its deploy in run 44cf7103 and was
stopped as hung. Not
after a signal: `golem-server.mjs` then stops the server and deletes
its data, so a sweep would delete nothing that stays, and one after a
deploy cut short failed for pool agents that deploy never made. Golem
keeps every agent, and an idle one in memory for 8 hours, so runs that
left theirs filled the server's memory (see Behaviour worth knowing). A
full run makes about 143 agents (121 actors and 19 receipt records,
among others); after it, none of them is left.
`scripts/server-stats.mjs` prints the server's resident memory and its
agents by type, counted the same way.

The calls listing is judged as the run's agent look is (decision 1085):
by silence, not by a bound (ticket 602, decision 1412).
Each `GET /?calls` is a chain of Golem `workers/find` pages inside the
router. `calls.mjs`'s listings go through `getListing`
(`scripts/inspection-checks.mjs`), which has no bound of its own.
`test.sh` runs `calls.mjs` at the hang guard, so a listing never
answered is stopped as hung there, with its last lines.

- Before, a listing was cut 90 s after its router's last record. In
  ticket 481's shared run one page took over 90 s at a 1-minute load
  of up to 214, so the listing failed though the server was working.
- An uncut timing on Golem 1.6.5 found no hang (G54's sighting of
  2027-01-02). With 1,726 agents at a load of about 25, pages took
  3.5 to 4.6 s and the last 18 to 24 s.
- `scripts/listing-bound-check.mjs --mutants` (setup part) takes a
  listing answered after 20 s from a fake router. Its mutant
  `bound-back` puts a 5 s bound back, and must fail: its bound is 15 s
  ahead of the answer, not a race of two timers (ticket 628).

`golem-calls-queued` holds its actor's turn so that its triggers
queue: `turnhold.bump`'s first turn spins up to about 10 min (a count
of rounds, as a handler may not read a clock). The check polls the
listing until both triggers are listed, then deletes the agent. An
interrupt would not end the turn, as the next queued trigger starts the
agent again. It fails at once if the agent stops running before both
are listed (its metadata, every 10 s; mutant `spins: 0`).
`golem-calls-queued-ran` checks that triggers leave the listing once
they have run.

`scripts/properties-delivery.mjs` and `scripts/properties-restarts.mjs`
check Shem's delivery rules on Golem with the shared property suite's
actors, which a copy of this app hosts (`scripts/ordering-copy.mjs`
builds and deploys it on the run's own server, with the handlers in
`ordering/ordering.ts`). The restart part interrupts one agent of each
case in one of its turns and resumes it, at once ("crash" cases) or
after 0.2 s to 1 s ("interrupt" cases). Golem ignores an interrupt for
an agent with no invocation running (it logs "Attempted interrupting
worker which is idle" and records nothing), so the copy's handlers each
spin for about 0.4 s first, each interrupt is made once its agent is
seen running (by each case in its own time, not one case at a time,
which left a case waiting behind the others' pauses until its turn had
ended), and each must be proven to have landed by an `Interrupted` entry
in that agent's own oplog. An attempt that did not land says what
Golem's server log says of it: dropped as idle (Golem had picked up the
turn but not yet its permit to run, or the turn had ended) or no record.
A case whose interrupt never landed, Golem having dropped every attempt
as idle, is run again as a new case of the same shape, at most three
runs in all, each said; one that never landed for another reason, or on
its third run, fails. At load 27, a callee's two short turns were both
dropped so (2026-12-15). Golem logs the drop ("Attempted interrupting
worker which is idle") in its executor's `gRPC interrupt_worker` span,
which names the agent (`Worker::interrupt`, `interrupt_decision`),
before the executor answers. The harness judges an attempt only once the
log holds the worker service's account of that answer ("Call to executor
succeeded", op `interrupt_worker`, for the agent), so "no record" means
none; it reads again every 100 ms for at most 10 s, and otherwise says
the attempt was not judged. A forced case checks both before the passes:
an agent made and idle is restarted by the harness, told it is running,
and each attempt must be said dropped as idle from the log
(`restart-dropped-as-idle`); a case so restarted runs again and passes
once one lands, and one whose attempts were not so dropped fails at once
(`restart-run-again`). Before, a "crash" case used Golem's simulated
crash and took a rise in the server-wide restart count as proof that it
landed, which another agent's restart could give: a simulated crash
leaves nothing on the agent it lands on, its oplog and metadata the same
as with none (`evidence/crash/`); and a case with no landed restart was
run a second time. Without the spin, turns last milliseconds, and in
about half of the cases no restart landed even when made this way (13 of
26, twice each); before, restarts were not made at a turn, and none was
checked.

```sh
golem agent invoke -L 'ShemCall("c1")' \
  invoke counter 'arg:{"start":5}' next ''
# "{\"_tag\":\"Success\",\"value\":6}"
golem agent invoke -L 'ShemCall("c2")' \
  stream ticker 'arg:' count '{"to":3}'
# one line per element as it arrives, then the exit
```

### In parallel

`npm run test:parallel` (`scripts/parallel.mjs`) runs `npm test` and the
three property suites at once, on ten throwaway servers, with the same
checks. `npm test` and `npm run properties…` still run them one after
another.
`SHEM_GOLEM_SERVERS=S10,S11` (say) runs only the servers named, to check
them on their own, without comparing the `ok` names. Each app is built
once: this one, after `test.sh`'s setup part; the earlier revision, in a
copy rewritten by `scripts/old-revision/apply.sh`; and the ordering copy
(`ordering-copy.mjs --build`). Each server then gets its own `cp -c`
clone of this directory, with `../shem` and `../shem-cloudflare` linked
beside it, because `golem-server-ports.yaml`, `golem-temp/` and the
rewrites of `src/` and `golem.yaml` belong to one directory. A clone's
deploy builds nothing. Golem's CLI skips a build step when
`golem-temp/task-results/` holds a marker for it, but a marker names the
step by absolute paths, so a clone at another path rebuilt every step at
first (tsc, rollup and the QuickJS steps of each component).
`scripts/build-markers.mjs` writes each marker again for the clone's
path, named and hashed (BLAKE3) as Golem names it. A deploy that still
builds fails the run.

| Server | Runs | `SHEM_GOLEM_PARTS` |
| --- | --- | --- |
| S1 | the earlier revision's agents, then `old-agents-check` | `old` |
| S2 | `deliver-stall` (3.5 min), then `deploy-check` | `deploy` |
| S3 | `held-bound` | `held-bound` |
| S4 | `watch-held` (of the pool, gone) | `watch-held` |
| S5 | `leases`, `timer-prompt`, `interrupt-prompt`, and more | `latency` |
| S6 | `throughput` | `throughput` |
| S7 | the checks that can share a server | `shared` |
| S8 to S10 | `properties`, `:delivery`, `:restarts` | (`scripts/seen.sh`) |
| S11 | `watch-moved` | `guard` |
| S12 | `deploys` (ticket 13: four versions deployed in turn) | `deploys` |
| S13 | `inbox-pool`, `worker-pool`, `timers-pending` | `pool` |
| S14 | `pool-inbox-deleted` | `pool-deleted` |
| S15 | `soak` | `soak` |
| S16 | `router-poll-failed`, `router-poll-bounded` | `poll-bounded` |
| S17 | `attach-past-budget`, `attach-past-bound-running` | `long-turn` |

`watch-held` checks the pool inboxes and their watchers, which are gone
([Call inboxes](#call-inboxes)); its replacement is pending a server
run.

`test.sh` runs only the parts `SHEM_GOLEM_PARTS` names, in its own
order, and each part ends with its own sweep of the agents it made.
Servers start under a CPU budget of 28 (`--budget=<cores>` gives
another), or of the cores the machine's other processes leave, if fewer,
and one server always runs: S2, S11, S12, S1, S3, S7, S9, S10, S8, S4
and S13 first, then S6 and S5. A server weighs 5 while it starts and deploys,
and 2 to 4 after (S1, S2, S11 and S12, which deploy throughout, always 5):
alone, a server's start, deploy and stop took 81.9 s of CPU over 17.6 s,
4.7 cores (2026-12-15). The three builds weigh 8 (one
`golem build --force-build` took 51.1 s of CPU over 20.8 s, 2.5 cores).
S2 runs `deploy-check` alone, and is the long pole: in a combined run
it took 7m11s, the last 4.5 minutes alone. `watch-moved` needs only a
deployment of its own, not `deploy-check`'s, so S11 runs it beside it,
and S2 and S11 start first. The bounds of
`throughput` and the latency checks hold for a server running nothing
else, so S6 and S5 start last: once S1's deploys are over and every
other server is past its own deploy. S6 failed beside the delivery
suites (26,148 characters a second against 30,000). Started first in an
earlier run, S2 failed beside the other servers' deploys
(`deploy-disconnect-prompt`, and `deploy-existing-unheld` 1,560 ms
against its 1,500 ms bound, 2026-12-14). It starts first again under
the shared budget, which holds the whole machine to its cores; its
bounds are not raised. Each new Golem server downloads its
built-in artifacts (eight `.wasm` files) as it starts. Such a download
failed twice in a dozen runs, and stopped that server's start ("failed
while downloading built-in artifact 'typescript_tools'"). So a server
that runs nothing fetches them once, beside the builds, into
`shem-golem-artifacts-<golem version>` under the harness's root, which
later runs
reuse. Every server gets a copy in its data directory
(`SHEM_GOLEM_ARTIFACTS`, `golem-server.mjs`) and downloads none.

A Golem 1.6.4 server runs at nice 19: `golem server run` lowers its
own priority, with no flag to keep it, and an unprivileged user cannot
raise it again. So any other work on the machine at nice 0 comes first.
Beside another agent's 16 to 32 busy loops at nice 0 (load 40 to 96 on
32 cores), servers stopped answering for over 60 s, and checks whose
bounds hold for a quiet machine failed (`throughput`,
`interrupt-prompt`, HB-CH1's 3-minute deadline). Even at nice 19, a
busy loop takes its core from the run: beside eight of them, with
the budget fixed at 28, the load reached 37 on 32 cores, and
`throughput`, three of `deploy-check`'s bounds and `leases` failed. So
the budget counts the cores busy elsewhere, and the run then takes
longer instead. Those cores are the machine's busy CPU time (every
core's, `os.cpus()`) less the run's own processes' (`ps`), sampled
every second, and the budget takes the most of the last 20 s. A sum
of `ps`'s `%CPU`, as at first, missed short processes and lagged a
burst: beside two processes at a time of 0.3 s each, it rose by 0 to
1 core, where this rises by 2. A process of the run that ends between
samples counts as elsewhere, so the budget errs smaller.

The run, and all it starts, runs at nice 19 too, so none of its
builds and checks outranks the servers it checks.

Beside the other packages' suites (`code/test-all.mjs`, which passes
the path of its budget in `SHEM_TEST_BROKER`), the budget is that one,
shared with them (`shem/test/budget.mjs`), and keeps them at nice 19
too. The run is the long pole, so it asks first: its builds (8) and
each server are granted ahead of every suite's files,
up to `--budget` cores at once. A server past its deploy gives back what
it no longer weighs, and all it holds when it ends. The suites use what
the run does not hold, and the run's next server gets what they give
back. The cores busy elsewhere are then the suites', already counted,
and are not measured.

A server that exits while its checks run (Golem 1.6.4 shut itself
down when its shard manager could not persist its lease state within
4 s on a slow disk, "persisting the shard lease state timed out after
4s") fails at once: `golem-server.mjs` says so with the server's last
log lines and stops the command, instead of each later call waiting
out its own bound.
It names why, read from the server's log
(`scripts/server-abort.mjs`, offline cases in setup):
`not ok - golem-server-aborted` for a panic, G32's named as G32's
(an agent invoked while it is being deleted, `state_actor.rs:1061`),
and `not ok - golem-server-exited` for an exit with no panic. Either
way the checks it cut off have no verdict, which is not a check
failing. A run cut off by an abort may be rerun once to get a
verdict, with the abort recorded in Golem's bug package (decision
702). A check with no progress for
the run's bound is `not ok - golem-server-hung`, naming the check, and
a server that stops answering is `not ok - golem-server-unanswering`,
both counted (decision 703).

Measured on that machine (32 cores, macOS, Golem 1.6.4), quiet but for
the system's own work: `npm test` took 1,311 s and the three suites 40
s, 147 s and 126 s, 1,624 s (27 min) one after another. Parallel runs
took 500 s to 536 s (8.3 to 8.9 min), at a load average of 20 to 35,
every check passing.

Each server's output is printed whole when it ends, with its wall time
and the load average. At the end the run lists every `not ok` line,
and every server that failed without one, and says how many checks
passed and were skipped.

The scripts reach a server only through the environment that
`golem-server.mjs` sets (`scripts/env.mjs`). A script run without it
fails at once instead of falling back to the main server's ports or
macOS's default data directory. A run's directory,
`shem-golem-parallel-*` under the harness's root, holds the builds, the
clones and
the logs, and is deleted at the end. On SIGINT, SIGTERM or SIGHUP the
run stops each server's runner, which stops its command and its server,
then deletes the directory. A runner still going after 60 s is
killed, and the run waits for every process it started to be gone
before it deletes anything: a process killed while a slow disk held
it still writes until it ends. Directories are deleted with their
records last (`run.json`, a server directory's `owner` and pid files),
so one deleted only in part is still known as the run's. Before that,
a run stopped by SIGTERM left two server directories, part of their
`data/` without their `owner`, which no reaper would touch. The clones
are made by a `cp` of the run's own, not a synchronous call, so a
signal is acted on while a slow disk holds one. A stopped run
reports each server as stopped, not its checks' failures (cut off,
they fail for that), and then only what it left: any process or
directory of the run's still there, or a runner's report of a process,
port or directory it left. It exits 130 if it left nothing, 1 if it
left anything. A run killed so that
it cannot clean up (SIGKILL) is reaped by the next run, or by
`node scripts/parallel.mjs --reap`. The reaper reads the server
directories each runner records: the runner, the step running and the
server, each by pid and command line. It stops the runners left, kills
any step or server left, and deletes the directories. It never touches
the main server, or a server that no parallel run started.

Shem is copied into `node_modules/shem` (and the ordering copy's)
only under code/shem's lock (`code/shem/test/lock.mjs`), as every
package does: `npm run reinstall` (run by `test.sh`'s setup and by
`golem-server.mjs --deploy`) and the ordering copy's install and build
fail loudly, and copy nothing, while Shem is being built or has no
`dist/`. `scripts/lock-check.mjs` (in `test.sh`'s setup) checks this on
a stand-in Shem. The ordering copy also takes this app's `.npmrc`
(`install-links`): run outside `npm run`, it installed Shem as a link,
and its build then failed on two copies of `effect`.

## Calls from outside, over HTTP

`host({ ..., http: "/shem" })` adds the `ShemHttp` router, serving
Shem's `Http.handler` routes (`POST /shem/<actor>/<key>/<method>`). A
literal mount path is checked when compiled, as Golem's `Http.mount`
checks it, without `{variable}` segments, which a router cannot mount; a
`string` path (as a helper over paths takes) is checked when the
component loads. This app deploys it at `shem.localhost:9006` on
the default local server (`httpApi` in `golem.yaml`: the subdomain
`shem` of its HTTP port). Effect code anywhere then calls these
actors with Shem's client API through
`Http.provider("http://shem.localhost:9006/shem")`; the `http-client` check
runs `scripts/http-client.mjs` against it.

The router sends each invocation itself, as `Http.handler` does
(`scripts/router-checks.mjs`, run by `test.sh`):

- An `Idempotency-Key` header becomes the invocation's key (`router-key`);
  else a `Shem-Key` header (the key `Http.provider` passes on when its
  caller gave none), else a fresh one. One not empty makes the call one
  per (actor, method, key) within the actor's table of calls by key
  (decisions 714 and 780): its call and its submission are marked
  `scope: ""`, as a waiter's are, and the actor's host attaches a call with
  the key to the first, or answers it the kept end. A key the table has
  evicted is a new call (GSK4, the window, on the other component, whose
  `osamekey` keeps 2), and an end too large to keep answers
  `Unconfirmed` (GSK9) (`scripts/same-key.mjs`). A trigger with one
  (`Prefer: respond-async`, `Trigger-At`) is the same call too (ticket
  141): it is marked `scope: ""`, its reply-to a sink (`sinkReplyTo`), to
  which nothing is sent (GSK7, GSK8). `GET /?calls` lists it as the
  trigger or timed call it is (`asKept` reads the sink as answered to
  no one, for `keptCall`): without that, 10fcd8fb left every keyed
  trigger and timed call out of the listing (`golem-calls-list`,
  `golem-calls-queued`; mutant `sink-unlisted`).
- `host`'s `callTableBounds` bounds each actor's table (`count`, `bytes`,
  `endBytes`; 1024 calls, 1 MiB and 64 KiB unless set), as
  `ShemProvider.CallTableBounds` does where a Layer builds a provider:
  `host` builds none. An actor's call of another actor carries its
  scope and first send, so the callee's watermark refuses a request
  first sent before a key it may have evicted (GSK10, delivered through
  the CLI; protocol 9, decision 807). An actor's function call carries
  them too (protocol 11, decision 815). Golem's workers do not read them
  yet: a function's own table on Golem is ticket 118's F4.
- Its elements and its end go to a `ShemInbox` agent the router polls
  (its own, `http-<uuid>`: see [Call inboxes](#call-inboxes);
  every 25 ms while they arrive, backing off to 250 ms), written as
  NDJSON lines as they come (`router-stream-live`,
  `router-stream-live-ndjson`), in order, with the end after the last
  even when an element reaches the inbox after it
  (`router-stream-late-element`, decision 462). Golem does not pass a durable agent's
  stream to a router, but the router itself streams both ways (probed).
  No actor completes the router's Golem promise: its agent is ephemeral,
  a caller that goes away ends its invocation, and Golem's
  `complete_promise` on a promise it owned then never returns, so an
  actor answering such a call hung for good. The end goes to the inbox
  by a fire-and-forget trigger instead
  (`router-caller-gone-then-end`: a call left at 0.7 s that ends
  at 2 s, then a new call answered promptly; ticket 26). The router
  makes no Golem promise at all (decision 509: it made one per request,
  never completed nor awaited, and Golem keeps every promise, G31): the
  reply-to carries the inbox only, and the Q-gate's rule 16 refuses a
  promise made in the router's code (mutant `router-promise`).
- A defect of the router itself (as one whose call to an agent of its
  own fails) is answered 500 with `{"defect":"the router failed"}`, as
  `Http.handler` answers a defect, and logged with its cause; an
  interruption, its caller gone, is left as it is
  (`router-defect`, which makes a router die by a traced test header,
  `x-shem-test-die`). The body names only what failed; the cause goes
  to the router's log and to the component's `ShemLog("router")`, a
  durable helper that keeps the latest 64 causes, each with its router's
  agent id, and counts the ones it drops. A router is an ephemeral agent,
  deleted with its oplog 2 s after its request, so without this copy the
  cause was gone before anyone read it. The count stays bounded however
  many requests fail (`router-failure-logged`: 70 failures leave 64,
  the latest last, and 6 more dropped; the log is read through the
  traced route `POST /shem/~log`). Before, effect-golem's router failed its own
  invocation on a handler's failure (Effect's `HttpEffect.toHandled`
  writes the 500, then fails with the cause), the router agent trapped,
  and Golem answered 502 `{"code":"INTERNAL_AGENT_EXECUTION_FAILED",
  "error":"Raw HTTP upstream failed"}` with nothing of Shem's in it;
  its log has `HTTP invocation session finished with failure`,
  `Component trapped`, and the JavaScript error. Golem's raw HTTP
  handler (`golem-worker-service`, `custom_api/raw_handler`, v1.6.4)
  answers that 502 whenever the router's invocation ends with no
  method result: it traps or fails, its session is rejected, or the
  worker executor cannot be reached. Http.provider takes a 502, as
  any status outside the router's (200, 422, 409, 500, 400), as a
  defect of the call, with the status and body in its message; nothing
  retries it, the call's fate being unknown.
  `npm run properties:delivery` met that 502 reading a receiver's log,
  other servers busy on the machine: once, with no server log kept, and
  once again in about 50 runs made to find it, beside up to eight other
  busy servers, with the log. That one is Golem's (the first showed the
  same request and answer, its cause not recorded): Golem made the
  request's router agent and ran its initialization, then rejected the
  request's invocation session 21 ms later, before any of the router's
  code ran: "Invocation session start was rejected", "HTTP invocation
  session was rejected, reason: 6, error: Runtime error: stream session
  index is newer than the requested horizon" (`evidence/golem-502/`).
  The executor looks the session up in its stream session index as of
  the oplog index it last committed, and refuses when the index already
  covers a later entry (`stream_session_index.rs`, `lookup_inner`,
  `SessionLookup::Exact`, through `raw_session.rs`): a race with the
  agent's own just-finished initialization. The suite now reports a case
  whose final read fails as not judged, with the read's error; before,
  it took the failed read for an empty log and reported "send 0 applied
  0 times".
- An actor's agent made by an earlier revision serves on its code until a
  deploy moves it (step 5, [Deploy](#deploy)): the router does not check a
  target's revision (decision 509, ticket 102, which removed decision 409's
  backstop: the per-request `ShemMover`, the move lease `ShemMoveLease`, the
  component's register `ShemDeployed` and the actors' hold on their timers
  behind it). A router an earlier Shem version began (it awaits its promise,
  not its inbox) is not served after the move: decision 509 removed
  `ShemSettler`, which completed such a promise, as migration code (decision
  617: records an earlier Shem version made are not migrated). Rule
  15 of `scripts/q-gate.mjs` refuses the removed types' names in the
  provider, and the run's `agent-types` check (`scripts/run-agents.mjs
  types`) refuses an agent of a removed type among those a run made. A caller
  address is read only as the current code makes it (`endTo: "inbox"` for a
  router's).
  `scripts/old-agents.mjs` checks it: `test.sh` deploys an earlier build
  of the test app, the same Shem with only the user code different
  (`scripts/old-revision/apply.sh`, decision 566: an app revision falling
  behind, not a Shem version), makes an idle agent of each component on
  it, builds and deploys the
  current code with `--skip-agent-updates`, and at the end checks that each
  answers through the current router on its own revision, which the call
  leaves as it was (`old-agent-behind-serves`, `old-agent-other-behind-serves`;
  mutant `skip-ignored`), and that the deploy's move moves both, leaving none
  behind (`old-agents-moved-by-deploy`; mutant `actors-unmoved`). A third
  agent of the earlier build is kept busy through the move in a call of its
  own (`alarmrun.work`, rounds of pure arithmetic, no clock and no
  timer, submitted just before, which the engine evaluates three times for
  the turn: a handler may run more than once, so a clock read there ran its
  loop per evaluation). Its size is calibrated in the run, as
  `attach-past-budget.mjs` sizes its turn: a short `work` timed from the
  caller, then rounds for 150 s, and the check asserts the agent was
  Running when the move began. The move names it alone as not yet on revision,
  `(Running)`, and it is still Running when the move ends; its call then
  ends, timed from the check, its update is applied at that idle moment,
  and it answers on the current revision
  (`old-agent-busy-moved-after-its-call`, which says the agent's status,
  revision, updates and the call's end whatever the outcome; mutant `late-unnamed`,
  the move naming no agent still queued, applied by
  `scripts/receipt-retention-mutants.mjs`).
- A caller that goes away interrupts the invocation, streamed or not, as
  soon as the writer's watch finds Golem has ended its router (see
  [Disconnects](#disconnects)): Golem interrupts the router about 2 s
  after its caller leaves without running its finalizers (G53), so the
  router's own `end` for a dropped stream never goes. In any case once its lease
  lapses, 10 s without a poll (`router-interrupt`,
  `router-interrupt-stream`, `interrupt-prompt`, `scripts/leases.mjs`).
- A method that receives takes an NDJSON body read as it arrives: a first
  line `{"argument": ...}` (left out for none), then `{"element": ...}`
  lines, sent to the invocation in order (`router-receives`, which sends
  each element only after the previous one's answer). It answers NDJSON,
  as `Http.handler` does, a method that only receives too.
- `POST /shem/<actor>` creates an actor (a `create:` key; its agent starts
  it from its first wire) and answers `{"key": ...}`.
- `POST /shem/<actor>/<key>/<method>/receipts` submits a call: its record
  is the call's `ShemInbox`, made first and kept while the call runs and
  for `host`'s `receiptRetention` after its end (24 hours by default, as
  every provider keeps a receipt's record; ticket 32), or for the
  `Receipt-Retention` header's milliseconds, up to `host`'s
  `maxReceiptRetention` (one that is no whole number is 400), then deleted,
  and its actor hands the call's elements and end to the record, as to
  any call's inbox. It answers 202 with
  the receipt once the record and the invocation are in.
- `POST .../receipts/<handle>` re-attaches: it polls the record for the
  elements and the end, answered as the call is, as often as asked (a
  method that receives takes element lines). A handle never submitted,
  another method's, or one whose record was deleted is 404, tagged
  `ReceiptNotFound`, as `Http.handler` answers it. Each poll says the
  caller is there, and a re-attached caller that goes away interrupts
  the invocation, as on memory. `scripts/http-receipts.mjs` checks all
  of it by hand and through
  `Http.provider`, as `code/shem/test/http-receipts.ts` checks
  `Http.handler` (`router-hr1-routes`, `router-hr2-provider`,
  `router-receipt-interrupt`; ticket 15). An interrupted attach ends the
  invocation interrupted, and its record keeps that end: the actor's
  agent, given a caller's end of an invocation it still serves whose
  caller is a record (`ActorHost.callerOf`), hands the record that end,
  interrupted, so every later attach ends at once (`router-receipt-reattach-interrupted`,
  twice; ticket 20: the record never got an end, and a later attach
  waited for ever).
- `POST /shem/fn/<name>` calls a function the component serves (its
  `functions`, at the Layer's top), in a `ShemFunction` worker agent as an
  actor's call of it runs, answered as `Http.handler` answers (ticket 18):
  JSON, or NDJSON for one that streams or receives (its body NDJSON then);
  a name it does not serve is 404, an argument its Schema refuses 400; the
  caller's idempotency key is the call's; a caller that goes away
  interrupts it, through the promise its worker awaits, or the worker itself
  once the router has ended (it looks every `CALLER_RENEW`) (`router-fn-routes`,
  `router-fn-provider`, `router-fn-interrupt`). A function's other routes
  would go beside it (`functionRoute`).
- Statuses are `Http.handler`'s for every actor type the component hosts
  or lists in `remote` (ticket 19): a method a definition does not
  declare 404, an argument or key it refuses 400, and an id never
  created 404, for a call, a submission and a re-attachment (the router
  asks the id's agent, `exists`; a creation counts once it has come, even
  if its actor could not start). An actor type it neither hosts nor lists
  is 404 (`never-created-http`, `http-statuses-other-component`,
  `created-other-component`).
- `Prefer: respond-async` sends a call that neither streams nor receives
  and answers 202 at once, as `Http.handler` does, with
  `Preference-Applied: respond-async`. With a `Trigger-At`
  header (an RFC 3339 date-time, read strictly: `T`, `t` or a space,
  seconds, an optional fraction, `Z`, `z` or `±hh:mm`, and a real date),
  the 202 also carries `Trigger-At`, the time kept as `toISOString`
  prints it, and Golem keeps the call until it runs, so the
  caller may go at once: a function's (`POST /shem/fn/<name>`) as its
  `triggerAt` is kept, by a `ShemWaker` that sleeps until then and runs
  a new `ShemFunction` through the implementation the component serves
  (ticket 21; one sent now, with `Prefer: respond-async` alone, is not
  interrupted when the router ends); an actor
  method's (`POST /shem/<actor>/<key>/<method>`) as a scheduled `deliver`
  of its agent (ticket 25). Each runs with the `Idempotency-Key`; a time
  that is none (`1`, `Dec 24 2026`, `2026-02-30T00:00:00Z`), an argument
  that does not decode, or one that streams or receives is 400. On any
  POST, a time that is none (or outside the years 0000 to 9999) is 400
  first, before the path is decoded or anything is looked up, whatever
  the path; a valid one is read only on those two routes and ignored on
  every other (a creation with one still creates), as every server has
  it. The router reads
  it with `shem`'s shared parser (`Http.parseRfc3339`), as every server
  does.
  `scripts/http-trigger-at.mjs` checks them
  (`router-fn-trigger-at` and `router-actor-trigger-at-provider`, each
  through `Http.provider` from a process that then ends;
  `router-actor-trigger-at`, by hand; each runs once, with its key, at
  its time, judged by the time its run recorded, each due the hang
  guard ahead, as its keep has no bound of its own (decision 1058);
  `router-fn-trigger-at-routes` and
  `router-actor-trigger-at-routes`, the refusals and respond-async
  alone; `router-trigger-at-protocol`, the 202's headers, the strict
  times and the order of checks, also on `/nosuch`, a receipts route, an
  over-long path and a creation). Before, the router read neither header:
  it ran each call at once and answered at its end; then it took any time
  `new Date` reads, sent no `Preference-Applied`, and answered 404 for an
  unknown method with `Trigger-At: soon`, and then for `/nosuch`, a
  receipts route or an over-long path with it.
- A timed call (ticket 71: either route with a `Trigger-At`, or
  `triggerAt` made inside an agent) is kept where it runs (decision 504),
  by an id (`t-` and a fresh key, unguessable; never the idempotency
  key); the 202's body is the timer's reference
  (`{"actor":{...},"method":...,"timer":...}` or
  `{"function":...,"timer":...}`) and its `Shem-Timer` header the id. An
  actor method's is one of the actor's own timers, in its snapshot with
  its id, delivered by its own wake-up as any of its timers is; a
  function's is an entry in a timer agent (`ShemFunction("timers-<i>")`,
  decision 599), armed with the call (`arm`, awaited), the agent's `run`
  scheduled by Golem at the time.
  `POST /shem/<actor>/<key>/<method>/timers/<id>/cancel` asks the actor's
  `cancelTimer`, which drops the timer of that id and method;
  `POST /shem/fn/<name>/timers/<id>/cancel` asks the timer agent's
  `cancelTimed`, which removes the call's pending entry and answers
  whether it did, and the scheduled `run` removes the entry first:
  Golem runs one agent's invocations one at a time, so exactly one wins,
  after any restart, a `run` delivered twice included (Golem cannot
  cancel a scheduled invocation after the call that scheduled it ends,
  G55, so the entry does). Both answer
  `{"cancelled":true}`, or `{"cancelled":false}` when it fired, was
  cancelled before, never existed, or is another target's. 400, 404 and
  405 as `Http.handler` answers them; an id whose timer agent was never
  made is answered `{"cancelled":false}` without asking: Golem's metadata
  says it is not there, so no agent is made for an id from outside. A
  timer agent is never deleted (the Q-gate's rule 14, mutants
  `timed-worker-deletes` and `timed-unmarked`; rule 4 allows its `run`'s
  schedule in `keepTimed` only). The router's `ShemTimer` is
  gone (rule 15 refuses it back, mutant `timer-back`). `shem calls` lists
  a function's timed call (the 16 timer agents, each asked its read-only
  `timedLook`, none found through Golem) and, scoped to one actor, that
  actor's (its read-only `timed`): as on every provider, a listing wider
  than one actor leaves actors' timed calls out and says so
  (`actorTimers`, decision 562). `shem inspect` shows an actor's timers
  with their ids, and never Shem's own (the writer's `~watch`, the
  receipts' `~receipts`), which no other provider has: two inspections
  with only those turns between them are the same (`golem-inspect-state`,
  which waits for such a turn in the actor's oplog and fails, the case
  not made, if none runs within 30 s; mutant `inspect-control-timers`).
  A deploy moves timer agents and idle pooled workers as it moves other
  kept agents, so a timed call runs on the current code (deploys' DG9).
  `scripts/timers.mjs` checks it (`golem-timers-actor`, `golem-timers-fn`,
  `golem-timers-in-agent-actor`, `golem-timers-in-agent-fn`,
  `golem-timers-in-agent-fired`, `golem-timers-listed`,
  `golem-timers-fired`, `golem-timers-refusals`, `golem-timers-race`,
  generated, and `golem-timers-cli-url`), and
  `scripts/timers-snapshot.mjs` an actor recovered from its snapshot
  cancelling one by its id and firing another once (mutant
  `timer-id-unkept`).
- A submitted call's record is looked at by `shem calls` (ticket 67) and
  by a cancel (ticket 70) through the record's `peek` (`peekRecord`),
  which reads no element and registers no reader, so there is nothing
  to release. A record past its deadline is none: not listed, and its
  cancel answers not submitted, as on every provider. An agent made
  again by the look (the record deleted since it was found) holds its
  router as a looker, whose `leave` closes it (Invariant Q).
  `scripts/calls.mjs` and `scripts/cancel.mjs` check it (`calls.mjs`
  refuses a run id that is not a whole number, exit 2). Main's look, an
  `attach` without a reader, no longer fits ticket 32's record, whose
  `attach` serves only a reader its actor admitted.

### What a caller holds

What a streaming call's caller holds unread is bounded on Golem as on
every provider (`shem/internal/bounds.ts`): at most 10,000 elements and
8,000,000 characters of JSON, a whole turn or a single larger element
admitted when it holds nothing.

- A caller that reports what it reads says so in its reply-to (`reads`):
  the router, for every call it sends, and a function's worker, for the
  calls its implementation makes. It polls its inbox for more only once
  it has read all it was given (`from`: the inbox drops what is before
  it), and with each poll, and with a touch (a poll that takes nothing)
  at least every 250 ms meanwhile, says how many elements and characters
  its consumer has read. The router counts an element read once Golem
  takes the response's next piece after it (see below for what Golem
  takes). While it writes, the router touches between two pieces (of
  at most 128 KiB) once a touch is due, since its touching fiber does
  not run then. Golem takes one 1,000,000-character element in about
  4.5 s, and in 12.6 s on a busy machine, when the router, which had
  not touched, lost its call to the 10 s lease (HB-CH1, 2026-12-14). A
  poll answers at most 1,000,000 characters of elements (at least one
  element), and the end only with the last of them.
- A turn's elements to one outside caller go to its inbox in one
  trigger (`pushAll`), in order: one trigger per element
  made a turn of 10,000 elements 10,000 of the inbox's invocations,
  each saving its snapshot. A function run's elements go the same way,
  in batches: one goes once the run yields, once it holds 1,000
  elements or a poll's worth of characters, before the run waits for
  room, and before its end. One trigger per element held a run in a
  function's worker to some 50 elements a second (10,024 triggers in
  188 s, measured), and HB-C1 timed out.
- An actor's turn that would leave such a caller holding more, as far
  as the actor has heard, is not applied: the actor stays as it was,
  nothing the turn sent goes, and the wire waits in the actor's state
  (`parked`), with the later wires of its invocation behind it, while
  the actor's other wires go on (decision 293). An interruption goes on
  too. The actor tells the caller's inbox (`waitRoom`, a trigger): what
  it has answered and what the turn would add.
- A function run answering such a caller waits the same way before each
  element: it creates a Golem promise, asks the caller's inbox
  (`waitRoom`, awaited, with `now`), and awaits the promise unless the
  inbox answers that the caller has already read enough (what it read
  since the run last heard), as a run on Cluster hears of each read at
  once. Without that answer a run whose caller had read but not polled
  since stopped one element short (HB-C1).
- The first poll or touch after which the caller has room answers
  `room`, and the poller wakes the producer through its component's
  sender, by an awaited call: an actor by a `~room` wire (`deliver`),
  which tries its waiting wires again in order; a function's worker by
  the sender's `complete` of its promise (protocol 10). So the poller
  makes no host call that holds it, and makes no agent: the senders are
  made by the deploy. The inbox itself calls no agent, so an inbox's
  invocations wait on nothing (decision 415).
- A router forks each wake off its poll (ticket 145): a poll that waited
  on its wake held the router's next poll for as long as the wake took,
  up to `ROUTER_WAIT`, past its caller's lease, and the call was fenced,
  live or not. A forked wake ends with the router's invocation at the
  latest. So that no wake is lost, the inbox keeps a wait it answered
  `room` for until its producer writes again (`push`, `pushAll`,
  `finish`) or waits anew, and answers `room` again `WAKE_AGAIN` (5 s)
  after. A wake that failed, or never landed, is so offered to whichever
  reader polls next; a producer woken twice reads it as once.
- A failure a router meets while it holds a call (its touch of the
  inbox failing) is said at once and handed off at once to a sender
  (its `keep`, by an awaited call forked aside), which writes it into
  the log `fork-failed` (ticket 145). The router never writes it: the
  write is a host call that holds its whole instance, and makes the log
  on its first use. Nor does it keep it to write later: Golem cancels a
  router whose client has gone before it could. Traced, the router tells
  its call's inbox on each poll how many it has handed off (`failed`),
  which the inbox's `held` says.
  `scripts/wake-paths.mjs` (latency part) streams turns and a run larger
  than the bound through a router: each wake held 15 s (WP-1, WP-2), the
  first wake's send failed (WP-3, WP-4), and the router's touch failed
  with its log write blocking the sender 15 s, then the client gone
  from an actor's pour (WP-5) or a run that ends (WP-6). Each must
  give every element within 170 s, and a function's run its end too.
  An actor's pour does not end: after its last element its call's
  inbox is asked what it holds of the call (`held`), and it must still
  hold it, unfenced (a fence is kept, `keptUntil`). WP-5 and WP-6 must
  see the router's count of failures handed off at one or more, and
  find that call's failure in the log. The fault fired if either shows
  it (the log keeps the injected failure whoever wrote it). Only if
  neither does is the check void ("proves nothing"), and that message
  quotes no defect's words. A failure in the log that was never handed
  off is the router writing it itself. Its live mutants are
  `wake-inline` (judged on WP-1 and WP-2), `room-offered-once` (WP-3
  and WP-4), and `fork-failed-held` and `held-failure-dropped` (WP-5
  and WP-6); its offline check that
  `wakeProducer` completes no promise itself has the mutant
  `worker-wake-in-router` (setup part).
- A caller that goes away has its invocation interrupted by its
  writer's watch ([Disconnects](#disconnects)), which releases the
  actor at once; an interrupted function run clears its wait. A caller
  whose lease lapses (10 s without a poll) has its call fenced, as on
  every provider. While it writes its response, a router's timers run
  only about every 4 s (measured: Golem holds the agent in each write),
  well within the lease.
- Golem takes a router's response whether or not its client reads, and
  keeps all of it: a platform limit, measured and read in Golem's
  source on 1.6.1 (HB-CH1 and HB-CH2, which rest on it, pass on
  1.6.4). The executor carries the body as one stream event per byte, packs the
  bytes into items of up to 1 MiB in the agent's durable stream, and awaits only
  the store's write, never the reader (`durable_session/output.rs`); the
  gateway's own queue of two frames comes after that stream. With the client
  paused 200 s after the first of 40 lines of 1,000,000 characters, all 40 were
  committed within 162 s, and arrived 1.3 s after the client read again. So over
  HTTP the producer is held back by what Golem has taken from the router, which
  bounds what the router holds, and HB-CH1 checks exactly that; Golem holds the
  rest for the client, without bound.
- The same per-byte path sets Golem's pace: about 4.5 µs a byte, some
  220,000 characters a second to a client that reads continuously, on
  Golem 1.6.4 (3.7 µs, 260,000, on 1.6.1), whatever the router's piece
  size (128 KiB and 1 MiB measured the same on 1.6.1, and the same as
  before this bound). `scripts/throughput.mjs`
  (run by `test.sh`) checks a reading client gets a stream of large
  elements at 150,000 characters a second or more, and one of 5,000
  small elements at 30,000 or more (measured on 1.6.4: 220,855 and
  55,588; on 1.6.1: 255,000 to 264,000, and 58,000 to 60,000; before
  this bound, main on a throwaway server on the same machine, 1.6.1,
  265,000 and 4,300, when a turn sent its elements to the inbox one
  trigger each). These bounds are for a server running nothing else.
  A busy machine keeps them: with four servers each running `test.sh`
  (load average about 19), the check measured 215,809 to 217,868 and
  49,484 to 51,001. A shared server does not: sharing one with nine
  other checks, it measured 127,212 to 149,016, and small elements as
  low as 9,114.
- Golem traps an ephemeral agent whose single wait for a promise lasts
  60 s (`suspend.ephemeral_max_sleep`, "Ephemeral sleep too long"), and
  a wait the agent drops goes on in Golem all the same (measured). A
  router awaited its call's promise aside, so any response not read to
  its end within 60 s was cut off. A router now makes no promise and
  never awaits one: its call's end comes from the inbox. Golem also ends
  any HTTP exchange after 300 s (`exchange_timeout`).
- Not bounded: a submitted invocation's receipt (its record keeps every
  element for whoever attaches), the CLI's `ShemCall` waiter, and an
  actor's own calls (an actor's call is answered in its turns), both
  what it is sent and what it sends (ticket 111's next stage).

`scripts/held-bound.mjs` (run by `test.sh`) makes the checks
code/shem-cluster's `test/held-bound.ts` and `test/held-bound-http.ts`
make on Effect Cluster: HB-C1 and HB-C2 with `hbreader` calling
`hbgen`, a function run that adds what it has made to a tally and notes
its worker, so the check reads its caller's inbox's `held`; HB-C3 to
HB-C6 with `hbreader` calling `hbtap.pour` and reading as it is told;
HB-CH1 over HTTP with a response the client pauses; and HB-CH2, a client
paused 90 s, past Golem's 60 s limit on a wait, that then gets every
element once, in order. Handshakes, not times: the actor's
`waiting` says it keeps a wire waiting, a tally says a turn was applied,
and over HTTP the call's inbox's `held`, read after the tally each time,
says what the router had read by then: the turn must not be applied
before the router has said it has room for it, and must have waited
across three of its touches before the client reads again.

What a callee holds of its input is bounded for every sender outside an
actor (ticket 111, decision 828; `src/input-meter.ts`). A sender
counts the elements it has sent that its callee has not applied, and
sends the next only while the callee has room (10,000 elements and
8,000,000 characters of their JSON). It asks the callee how far it has
got once, when it holds half the bound or the element in hand does not
fit. To an actor the ask is a `~inwait` wire, sent by the same sender
after the elements it counts. The actor applies it in its turn, behind
any wire of that invocation still waiting for room, and then every
element before it is applied, so it tells the call's inbox (`applied`,
by sender), and the sender's next poll or take hears the count. To a
function call the sender reads the call's input slot (`inTaken`) until
the run has taken what it sent: the worker says what its run has taken
with each read of the slot (`inRead`'s `taken`). The senders are the
port of Effect code in a function's worker (a call, a function call, a
re-attachment) and the router (a call, a function call, a
re-attachment), which reads a request's body only as it may send.
Protocol 12 carries the new bodies. `scripts/input-bound.mjs` (the
shared part) checks it with 1,000,000-character elements, of which a
callee holds at most 7. IB-G1 sends an actor 10 over HTTP and reads
the response as it comes. After the first echo the check suspends the
actor's agent (`golem agent interrupt`), so Golem queues what is sent to
it and starts none of it. The check reads the agent's oplog until the
router holds 7 unapplied with an ask queued, so that it may send no
more, and fails if it ever reads more than 7. Then it resumes the agent,
and all 10 come back in order. `pour` never answers, so the response
must still be open then. The client then leaves, having read what it
wanted. Within 20 s the actor must serve no call, watch no reader and
have no `~watch` timer: Golem's 2 s session cleanup, then two of the
watch's looks, each its 8 s gap plus decision 681's 1 s (ticket 279).
A client that reads nothing holds back its own request at Golem's
gateway after a few elements, whatever the
router does. IB-G2 sends it 30 from a
worker that reads one, and the worker pulls at most 16. IB-G3 sends a
function call that takes one and then waits for its gate; the worker
pulls at most 9, then all 30 once the gate opens. IB-G4 sends the same
over HTTP, and the body is read no further than 9 and 4 for the buffers
between. Its mutants (`scripts/input-bound-mutants.mjs`) are
`router-unbounded`, `port-not-applies`, `inwait-not-parked`,
`taken-at-read`, `router-fn-unbounded` and `watch-blind` (the watch
reads no reader, so the call is never over). An actor's own calls are
bounded in ticket 111's next stage.

### Disconnects

On memory, a caller that goes away has its call interrupted at once. On
Golem, a caller that drops a streamed answer has its invocation
interrupted at once too: Golem's HTTP session sends the router a
`StreamCancel` the moment the connection closes. A caller that goes
away while its router awaits a non-streamed answer is a different case,
and Golem decides when the router hears of it. In Golem's source
(`golem-worker-service`, `custom_api/http_session/mod.rs`), a closed
connection cancels the session's `close_token`, and the session task
then waits up to `cleanup_timeout` for the session to end on its own
(`config.rs`: 2 s by default, a server setting). A session that awaits
an invocation's result does not end on its own, so after those 2 s Golem
asks the executor to cancel the invocation (`cancel_invocation`, which
fails with "Invocation not found" for one already running) and to
interrupt the router agent (`interrupt_worker`). Golem logs both, with
the router agent named in the span. Nothing reaches the router's code
before that, and no Shem code can shorten it.

From Golem's interrupt on, the invocation is Shem's to end. The call's
writer watches its reader ([Call inboxes](#call-inboxes)): the actor
answering a router's call reads the router's metadata from its own
`~watch` timer, from the moment it takes the call on: 500 ms
(`ROUTER_SWEEP`) after, then at gaps that double up to 8 s
(`WATCH_CAP`, `src/watch-pace.ts`). A new call watched starts the gaps
again, a look already armed further off pulled forward (decision 681).
Once Golem has ended the router (interrupted, failed, exited, idle or
gone), the actor interrupts the call itself, as its
caller's end would, and lets the call's inbox go. A function's worker
watches a router that called it the same way, from its run. A router
Golem interrupts is so noticed within the gap in force at its
interrupt (500 ms, doubling up to 8 s, counted from the call's start),
plus one metadata read, plus a wake-up's lateness: `interrupt-prompt`
and `deploy-disconnect-prompt` hold each end to that gap plus 1 s
(decision 681, which John is to confirm at ticket 32's landing). Each look is
one host call per watched router, made by the actor that runs the call,
so no shared agent queues one call's end behind another's. That
`interrupt-prompt` and `deploy-disconnect-prompt` pass with the actor's
watch is pending a server run.

Until Invariant Q's step 2c, each pool inbox's watcher did this for
every call of its slot, and the rest of this section, to the
`interrupt-prompt` figures, describes that watch and what was measured
with it. The watcher read, every 100 ms through Golem's host API, the
status of the routers of the calls it watched, and swept at once with
any that Golem had ended. The sweep interrupted that call's invocation.
Each look read every watched router, whether or not it had polled,
starting from the one after the last router the previous look read,
and stopped at the first one ended. Each read is a host call, made one
at a time: Golem's metadata read is synchronous, and its enumeration
(`getAgents`, which Shem never calls: listing agents is an
administration API, decision 502) scans every agent of the component.
So the look under way at an interrupt, or else the next, read that
router. From Golem's
interrupt to the end wire, the watcher added one 100 ms sleep between
two looks and at most two sweeps (one due before the look that found
the router, and the one that swept it), besides Golem's reads and
queues. `handover-prompt` held each case to those steps, read in order
from Golem's server log, and said Shem's part of its time beside what
they take on a quiet machine: 100 ms plus 50 ms for each sweep's run (a
sweep's inbox run took 40.7 ms at most, in a deploy on a quiet
machine). A timer fires late and a run takes longer on a loaded
machine, so the time was not the judge.

A read made while Golem's interrupt is under way can find the router
ended while Golem's log records its status as running. The check failed
on such reads alone on a quiet machine (2026-12-16; in test-all at load
30 it failed the same way, finding no read, that run's log not kept).
One read began 0.3 ms after Golem's interrupt call, another 1.3 ms
before it with its status written 2.3 ms after it began; each was
logged running and followed by a sweep, with no read between, and the
end wire came 11 ms to 17 ms after the interrupt. A sweep ends a call
only for a router a read found ended (the caller's 10 s lease was far
from lapsed), and the reads after it found the router running, so that
read found it ended. Shem kept its steps; the check had taken the logged
status for the answer. The check now counts a read that overlaps
Golem's interrupt call, after which the watcher made no other read
before its next sweep, as the read that found the router ended
(`evidence/watch/handover-read-during-interrupt.txt`). It has no time
window: a later read logged ended is taken first, and the sweeps
between the read and the end wire are judged as before, so a routine
sweep after the read is not taken for the one that sent it. A watcher
that sweeps a router it read running, no interrupt under way (the
mutant: a router taken as ended once watched 4 s), fails the check, its
end wire 972 ms to 1,072 ms before the interrupt in two runs. Two runs
with this rule passed, with 23 and 18 cases, 9 ms to 96 ms after the
interrupt.

The look used to read only routers that had not polled for 300 ms by
the last sweep's account, the stalest first. A router polls at least
every 250 ms while it waits, so one interrupted just after a poll went
unread for up to 300 ms. Once that account was 300 ms old, every look
read every live router again, stalest first, ahead of the one just
interrupted. In a parallel run, a router interrupted 75 ms before its
watcher's turn ended had its end wire 892 ms after the interrupt, 458
ms of it Golem's and 434 ms Shem's (2026-12-14). In the quiet run that
followed, the first read that found a router ended came up to 408 ms
after the interrupt, with no read of another router ahead of it; the
reads themselves took 1.4 ms at the median and 10.9 ms at the 99th
percentile (3,210 reads, 2026-12-15). The 300 ms filter dated from a
deploy in which each read took 300 ms to 850 ms and reading every
router in turn found an ended router 3,545 ms after Golem's interrupt
(`deploy-check-1797189110404`). A router of a re-attached receipt was
watched the same way, by a reaper's `attachWatch`; since Invariant Q's
step 2d its actor watches it, as a call's writer watches its reader.
Before this change
the invocation was interrupted only after three seconds without a poll:
about 3.3 s after Golem's interrupt, 5 s to 6 s after the caller went.

With the pool, a call was watched from a poll its router made before
it sent the invocation. Until its first poll after the send, missing
polls did not count against it, because the send may wait seconds on
Golem's creation hold; only Golem ending its router did. When the first
poll came only after the send, a router that Golem interrupted between
the two left its invocation unwatched, and it never ended
(`http-1a717ac2` in `deploy-check-1797189110404`). The actor's own watch
has no such gap: it starts when the actor takes the call on, so a
router ended before then is found at its first look.

`interrupt-prompt` (in `npm test`, `scripts/interrupt-prompt.mjs`)
drops six callers 1.5 s into a request to a method that never answers.
The sixth call's router waits 6 s between the send and its first poll
(the traced-only `x-shem-test-unpolled` header), so Golem ends it
there. The check reads each router from its wire in the actor's oplog
and Golem's interrupt of it from the server log, and holds each end
wire to the gap in force at that interrupt plus 1 s (1 s alone before
the backoff). With the pool's router watch the end
wires came 12 ms to 113 ms after Golem's interrupts. With the watch's look at
the routers disabled, they came 3,311 ms to 3,403 ms after, and the
check failed. Without the poll before the send, the sixth invocation
was still open 15 s later, and the check failed
(`evidence/watch/interrupt-prompt.txt`).
The 1 s holds on a server running nothing else. With the pool, the
sweep that ended a call was an invocation of its pool inbox, queued
behind whatever that inbox ran. Beside `watch-held` on one server,
whose holds kept every
pool inbox 5 s, end wires came up to 4,789 ms after Golem's interrupt,
and one call never reached the actor. With each server running
`test.sh` alone, on a machine busy with four of them, they came 15 ms
to 143 ms after.
`deploy-disconnect-prompt` (`deploy-check.mjs`) checks the same during
a deploy, once a second: 30 ms to 416 ms after Golem's interrupt, the
end wire at most 2,333 ms after its caller went
(`deploy-check-1797187728597`). At the earlier 1.5 s between sweeps, a
call that came just after a sweep was missed by the watcher until the
next one: 1,642 ms (`deploy-check-1797186833680`). So the watch swept
every 500 ms, the pace the actor's watch keeps.

Its bound is derived from the run itself, not fixed for a quiet
machine: each end wire is allowed 1 s plus twice the lag measured
beside it, which is the most that the `existing` invocations
overlapping its wait took over their median in the same run. From
Golem's interrupt to the end wire are Golem's round trips, one after
the other: the watcher's read of the router's status, then its end wire
to the pool inbox (now the actor's read and its own end wire, after its
timer's wake-up). Each is slowed at least as much as one `existing`
invocation. A stall in Shem's own code, while the machine otherwise
answers, leaves those invocations at their median, so the bound stays
1 s and the check still fails. With Spotlight indexing (load 60,
`deploy-check-1797362384855`), `existing` invocations took up to 837 ms
over their 63 ms median, and the fixed bound failed one end wire at
1,126 ms.

With this code, in the deploy checks of 2026-12-13 that passed, the end
wires came 13 ms to 960 ms after Golem's interrupt, with Golem's proven
part taken off. The end wire came at most 2,773 ms after its caller
went. One case is Golem's, and Shem cannot see it. In
`deploy-check-1797205646371` (on the main server, at Golem's default log
level), Golem logged its interrupt of router `ShemHttp()[e8e94185-...]`
as "Attempted interrupting worker which is idle", 166 ms after it began
the request's invocation on that router (`invoke_agent_session`, ended
23:48:52.262); it then cancelled the invocation (`cancel_invocation`,
23:48:52.449), and the call's end wire came 60,650 ms later. The router
was not idle and was not stopped: when Golem moved its oplog out of its
ephemeral layer, 60.5 s later, the oplog held 5,097 entries, a router
polling its pool inbox every 250 ms for those 60 s (the inbox's oplog
shows an invocation about every 260 ms through them), so the watcher
rightly took its caller for there. The earlier guess, that the call was
left marked as sending, is wrong: the router's polls after its send
clear that mark. On a throwaway server at DEBUG (`golem deploy` of a new
revision, then 60 requests whose callers went 0 s to 2.5 s after sending
them, 2026-12-14), Golem did the same once: it picked up the request's
invocation on its router (`Re-acquiring concurrent-agent permit` at
01:34:10.948), dropped its interrupt 18 ms later as "idle" ("HTTP
session terminated, category: cancelled", then the interrupt and the
cancel, at 10.966), and the router's code went on running (its host
calls from 11.013). Golem takes an agent whose invocation is picked up
but still waiting for its permit for idle, drops the interrupt, and its
cancel no longer stops an invocation already picked up. (That it
recorded nothing the router could read was wrong: a cancel that finds
the invocation still pending writes it into the router's oplog, which
the router now searches; see below.) That router had sent nothing yet,
so nothing was left running; the main server's had, and its call ran
until the router stopped, about 60 s on. The check fails on such a case.

`router-interrupt` (`scripts/router-checks.mjs`) failed once on
2026-12-14, in a sequential `npm test`, while another script was
reading the server's SQLite files. Its `hangs.hang` call was still open
15 s after the caller went, and so `router-interrupt-stream`, which
counted the same actor's open calls, failed too. It has passed in every
run since, sequential or side by side. The server log of that run is
gone. The cause most consistent with it is the Golem case above
(inferred, not proven): the request is aborted 1 s after it is sent,
Golem interrupts its router 2 s later, and under load the router's
invocation can still be waiting for its permit then. If Golem drops the
interrupt as "idle", the router sends the call and keeps polling for
it, renewing its caller's lease, until Golem stops it about 60 s on.
The 15 s window cannot outlast that. Each check now has an actor of its
own, so one call left open fails only its own check. A failure also
says how many `interrupt_worker` calls Golem logged while the check
ran, and how many it dropped as "worker which is idle", with their
times.

A router no longer depends on that interrupt landing. Golem ends a
request whose client went with two calls at once, a cancel of the
request's invocation and an interrupt of its router
(`golem-worker-service`, `custom_api/http_session/transport.rs`,
`cleanup`). The interrupt is ignored while the router's status is
idle (`golem-worker-executor`, `worker/lifecycle.rs`,
`interrupt_decision`), and its status stays idle until the invocation
starts. The cancel of an invocation still pending writes a
`cancel-pending-invocation` entry, with its time and idempotency key,
into the router's own oplog (`grpc/mod.rs`,
`cancel_invocation_internal`, and `worker/mod.rs`,
`cancel_invocation`; `golem:api/oplog`'s
`CancelPendingInvocationParameters`). So while a router waits on its
call, it searches its own oplog for that entry, at most once a second
(`CANCEL_LOOK`), from where its last search stopped. The search pattern
is `/^cancel-invoc[a]tion$/`, which matches the entry's
`cancel-invocation` (`golem-common`, `model/oplog/matcher.rs`) and not
the text of the search itself, recorded in the oplog with each search.
A router that finds the entry stops its call, as a caller that goes
away stops it, logs a warning, and ends. A call answered at once does
not search. `router-cancel` (`scripts/router-checks.mjs`) checks this.
Golem's race cannot be made on purpose, so the entry is injected into
the router's search, shaped as Golem writes it (the traced-only
`x-shem-test-inject-cancel` header). The router then answers its
still-connected caller `409 {"interrupted":true}`, and its call closes.
The control (`x-shem-test-no-cancel-look`) does not search, and its
call stays open. Without the search, the check fails.

The test headers (`x-shem-test-inject-cancel`,
`x-shem-test-no-cancel-look`, and the others named `x-shem-test-*`) are
read only by a traced router. Each read is gated by `traced()`, which is
true only when the component's environment has its own trace setting
(`SHEM_GOLEM_TRACE` here) set to `"1"`. This test app's `golem.yaml`
sets it for the main component only;
a deployment that does not set it ignores the headers. So a client
cannot inject a cancel into a production router.
`router-cancel-untraced` sends the other component's router, which is
not traced, the same injected cancel. Its call must still be open, with
its caller still waiting, twice as long as the traced router took to
end.

`x-shem-test-late-element: <i>` is read twice, each read gated: by the
traced router, which marks the call's reply-to and answers once the
end is in, so its trace header carries what the inbox says of the end;
and by the producer, which sends the element of index `i` after the
stream's end only if it reads its own component's trace setting as
`"1"`. An actor's agent reads it only if its card grants the read,
which `cards` gives only to a component marked `traced` (Permission
cards, above): the router and the function worker carry no card.
`router-stream-late-element` calls the main component's `ticker`: the
caller hears `1`, `2`, `3` and the result, and the trace says the end
came before one of its elements and was held for it.
`router-stream-late-element-untraced` calls the other component's
`otick` through the same traced router: the same answer, and no end
held. `otick`'s card grants the read of its own component's trace,
`SHEM_GOLEM_TRACE_OTHER`, which that component does not set: it reads
the trace as off. Before, every component's trace was named
`SHEM_GOLEM_TRACE`, and `otick`'s agent, made by the router's own call,
got the router's variables: with the same card it read the router's
`"1"`, and sent element 2 after its end. Its agent is now made by the
creator, which passes it none.
`router-fn-stream-late-element` does the same for a function run
(`fntick`, at `/fn/fntick`). A run's end is flushed on its own, so its
worker holds the marked element across flushes and sends it after the
end. It has no control of its own: a router reaches only its own
component's functions, and a worker carries no card, so a worker a
traced router starts reads the trace. In a deployment that sets no
trace, both hooks read it as unset and do nothing.

The case itself was looked for on a throwaway server with its memory
cut to 1,500 MB (`--memory=1500MB`), 48 callers going 0 ms to 800 ms
after sending (2026-12-15). Golem dropped 19 interrupts as idle. In 4
of them the router had been evicted before its request started, and
Golem's cancel removed the pending invocation. In 15 the cancel found
no invocation ("Invocation not found"). No router ran on after its
interrupt was dropped. The case that hangs, a cancel that succeeds on
an invocation Golem has already picked up, was seen once on the main
server (above), and is left to the check above.

### Leases

Where nothing tells, Golem lets a caller go by the rule every provider
keeps, with the same numbers (`CALLER_LEASE`, `END_KEPT` in
`shem/internal/bounds.ts`). Each poll of a call's inbox renews its
caller's lease: a router's (at least every 250 ms while it waits), and
a caller's in a function's worker (`take`; a call that does not stream
touches every `CALLER_RENEW`). The call's writer reads the lease from
the inbox (`lease`) every third look of its watch, 1.5 s apart
([Call inboxes](#call-inboxes)). A call whose caller has not polled for
10 s is fenced, whether or not Golem still runs that caller: one still
running has its invocation interrupted (a function's worker answers the
interrupted end, as an actor does) and holds nothing more, so a caller
that comes back hears interruption; one that had ended keeps its
elements and its end 15 minutes, then its record is dropped. A caller
that polls again within its lease keeps its call. Before, a call was
taken for gone after three seconds without a poll only if Golem no
longer ran its router, and a caller in a worker was never watched: a
router Golem still ran but that had stopped polling, or a worker that
had stopped, held its call for good.

`scripts/leases.mjs` (run by `test.sh`) checks it. LS-1 to LS-3 stall
a router (the traced-only `x-shem-test-stall` header: neither polling
nor touching for that long once a poll has given it elements): 20 s
while its call runs (the inbox, asked itself by `held`, which shows it
as a look now finds it, has the call unfenced a second before its lease
lapses and fenced as of the lapse at it, exactly its last poll plus
`CALLER_LEASE`; then the router answers interruption), 5 s (kept, the
call goes on), and 12 s after its call ended (fenced and kept 15
minutes, then the router reads every element and the end). LS-4 and
LS-5 stall `hbreader`, a caller in a function's worker, in its own
code (`spin`) while an actor's turn waits on it for room: gone for
25 s, its call is fenced 10 s after its last poll and the turn goes on;
busy for 5 s, it keeps its call and the turn is applied once it reads.
They interrupted the worker's agent before, but Golem resumes an
interrupted worker when anything awaits it (within 0.1 s while the
router awaited its run directly), and it polls again: both failed so
(never fenced, and the resume refused because the agent was running). A
stall in the worker's own code holds however its run was sent. LS-1 asks
for the law directly: the fence is lazy, applied by the look that finds
the lease lapsed, as of the lapse, and a writer's watch backs off (0.5,
1, 2, 4, 8 s), so in runs fl8 and lt1-1 no writer looked between the
lapse and the router's own poll 12 s on, which freed the slot first
(mutant `fence-late`, a fence as of the look: "fenced as of"). The
bound on how late a fence comes for LS-3 and LS-4 (10 s to 12.5 s,
`SLACK` in `scripts/leases.mjs`) is for a server running nothing else (`npm test`
runs its checks one at a time; a parallel layout must run this one
alone on its server). The lease is judged when the writer reads it
(`lease`, every 1.5 s from the writer's own timer or run), and at each
poll or take: one that comes `CALLER_LEASE` or more after its caller's
last finds the lease lapsed, and the call is fenced as of the lapse,
before the poll is answered. A running call fenced so is interrupted by
its writer at its next look at the lease, and the router hears
interruption. Under load each waits for the server. Before, a call's
inbox looked at its caller by a `check` it scheduled 1.5 s after its
last, which Golem's scheduler ran at its next round (it sleeps 2 s,
then processes what is due), and a running call fenced at a poll was
interrupted by a `check` asked for at once; Invariant Q's step 2c
removed that schedule, as nothing may be scheduled into a call's inbox.
Sharing a server with nine other checks (2026-12-14, Golem 1.6.4),
LS-1's inbox's checks ran 2.3 s to 3.1 s apart, so none was judged as
of a time between the lease's lapse and the router's poll 12 s after
its last: the call was never fenced, which the judgement at each poll
fixed. With it, LS-1 passed in a parallel run at a load of 73
on 32 cores (2026-12-14). Under more load LS-3's call was fenced
12,715 ms and LS-4's 14,606 ms after the last poll. That a caller is
never fenced before its lease has lapsed (LS-2, LS-5) holds under any
load. On the code before, which has no stall header, LS-1 and LS-3
find nothing fenced, and LS-4 fails as the rule is meant: a worker
caller that went away had its call never fenced, its turn waiting for
good (so LS-5 then found two turns waiting).
A caller in a worker that comes back after its lease lapsed hears
interruption, never a hang. A worker's call heard its end only by its
Golem promise, which the actor completes; a fence completes nothing, so
a worker stalled past its lease while its call ran, then going on,
waited for good: its takes found the fence's end in the inbox and only
renewed the lease (ticket 32's run, 2026-12-16: a worker resumed inside
a call to `gate.wait`, never answered). Now a take after the fence says
so (`fenced`, the interrupted end), and the caller hears it, as a
router's poll does. LS-6 and LS-7 stall `hbreader`'s worker 13 s, busy
in its own code so that no fiber of it runs, while a call that does not
stream (`gate.wait`, parked) and one that streams (`hbtap.pour`) are in
flight: it hears interruption at once after (the call that streams
after the elements it held), and the parked call is interrupted. With
the take's `fenced` ignored, neither heard an end within 30 s.
Interrupting the worker's agent (`golem agent interrupt`) does not stall
it: its router's awaited `run` is retried by Golem, which resumes the
worker within 0.1 s, so a stall that long comes only from the worker's
own code or from a server that does not run it.

### The mid-call bound

A lease bounds a caller that goes away. A started function call also
needs a bound on a worker that goes away without ending: one frozen in
a Golem host call that never returns (ticket 81's run r5, 2026-12-16,
waited 300 s, its client's timeout), or busy in its own code. Its
JavaScript runs on one thread, so no timer of its own fires, and it
cannot end its call. Decision 485 said the case cannot arise on Golem.
Decision 719 amends it: it can, and the call's inbox bounds it.

- The inbox notes the worker's last sign of life (`writerSeen`). It is
  set by the router's begin fence (`fence`, as `begin`), by each lease
  read of the worker's run watch (`lease`, from a holder named
  `ShemFunction(...)`), and by each element or end the worker writes
  (`push`, `pushAll`). A call whose caller is in a worker has no begin
  fence, so its worker reads the call's lease before it starts the run
  (decision 776), and the bound holds from the call's begin.
- An actor call's writer is its actor's agent (decision 776). Its begin
  of the invocation, before the turn, reads the call's lease as the
  writer's (`lease`'s `writer`), and so does each lease read of its
  watch, at least every `IN_RUN_CAP` while the call runs. So does any
  wire the agent runs, at most once each `BEAT` (4 s) for every call it
  writes to (`heartbeat`, decision 781), so a live agent busy with wires, its
  watch's timer queued behind them, is not taken for lost. Its caller
  hears `Unavailable` (`Unconfirmed`, `ran: true`) for the actor.
- An actor's call of a function is bounded the same way (ticket 146,
  decision 776's rule for a caller with no inbox; decision 391's one
  law). Whoever calls a function, a worker that stops showing life is
  cut at the same bound. The call's end goes to the actor by wire, so
  no inbox notes its worker's signs of life; its worker slot does. The
  slot's begin (`wBegin`) is the first sign. While the run goes on,
  its worker gives the slot a beat (`wBeat`) every `WORKER_BEAT`
  (5 s: `IN_RUN_CAP` less one `WATCH_PACE`, so that two beats, each
  landing within `FIRST_START`, land at most 65 s apart). The claim
  agent's watch, which looks every `WATCH_PACE` (3 s) while a slot is
  held, ends a begun call silent for `MID_CALL_BOUND` by name
  (`endWorkerCall`): the actor hears `Unavailable` (`Unconfirmed`,
  `ran: true`) for the function, its detail naming the gap and the
  bound. The slot's generation rises, so the frozen worker's late end,
  if it ever comes, is stale.
- What the beat costs (`scripts/beat-cost.mjs`, run bc12, as the REST
  API serves the entries as JSON; Golem stores them more compactly, so
  these figures are an upper bound). Each beat is 5.0 entries, 21.7 KB,
  in the claim agent. Of that, about 19 KB is Golem's own record of the
  `wBeat` invocation: its `AgentInvocationStarted` (9.9 KB of
  invocation data) and its `PendingAgentInvocation` (9.3 KB). Shem's
  input to a beat, `{i, gen}`, is a few bytes. In the worker, the
  beater's own part is 7.1 entries, 49.7 KB a beat: the `wBeat` call
  and its timer. The beater makes its client once per run. The run's
  end wakes the beater by clearing its timer, which Golem records as
  one `Cancelled` per run, so a run leaves no tail. A worker with no
  call in flight writes nothing for the beat.
- What a running call costs its worker, per 5 s, whoever calls it (the
  same run). The run's loops make their clients once per run: the poll
  of its input, the watch of its lease, the release and a caller's
  touch. A touching router's worker (`fnvia`, a router's call that
  touches every `CALLER_RENEW`) writes 288 entries, about 0.8 MB, every
  5 s while a call runs. Before the loops made their clients once
  (ticket 146) it wrote 340 entries, 2.8 MB. Most of what is left is
  the 250 ms steps of the poll and the watch (`RUN_STEP`, decision 697:
  about 44 `wait-for` and 44 `now` host calls each 5 s, with their
  ends), the touch
  each second, and the poll's starter look each second. Its function's
  worker, called from that worker, writes 118 entries, 376 KB, every
  5 s (589 KB before). An actor's call of a function's worker, the
  beater included, writes 18.5 entries, 185 KB, every 5 s.
- A submission's record is bounded too (decision 776). Its actor's
  agent reads the record's lease as its writer at the invocation's
  begin, at each look of its watch (armed while a submitted invocation
  runs, attached or not) and at each beat. A look that finds the writer
  silent for `MID_CALL_BOUND` (`admit`, `attach`, `peek`) is answered
  the loss (`recordSeen`), but the record keeps no such end. A writer
  that comes back and ends the invocation stores its real end, which a
  later attach reads. An attach whose first look, through the actor's
  agent, waits its `ATTACH_BOUND` (50 s), the agent busy in a turn,
  peeks the record before it answers "still running", and answers the
  loss if the record has it. A call that streams or receives, whose
  elements a peek does not read, still hears "still running" there.
- At each poll (`poll`) or take (`take`), an inbox whose writer has
  shown none for `MID_CALL_BOUND` takes it for lost (`writerLost`,
  noting `writerLostAt`). `MID_CALL_BOUND` is `FIRST_START` plus
  `IN_RUN_CAP`, 68 s: a worker's watch reads its lease at least every
  `IN_RUN_CAP` (8 s) once its gap has backed off, and a worker that was
  live but stopped from its host (an interruption or a crash) is back
  within `FIRST_START`, as a first start is.
- The call then ends for its caller as on the other providers. A caller
  that has had elements hears interruption and keeps them. One that has
  had none hears `Unavailable` (`Unconfirmed`, `ran: true`), its detail
  naming the gap and the bound. A take says `fenced`, as after a lapsed
  lease. The worker's next lease read finds the call fenced and stops
  the run, if it ever runs again.
- It does not cover:
  - a call whose agents Golem cannot create at all (G34), where the
    client's own timeout ends the wait.
- A run that keeps its worker busy in its own code for 68 s or more,
  with no host call letting its watch run, is taken as lost. It is
  indistinguishable from a frozen one. In the same way, an actor turn
  that never awaits for 68 s or more is taken as lost (ticket 392's law,
  Shem's guide); a call whose turns each end within the bound is live
  however long it runs.

`scripts/mid-call-check.mjs` (setup part, no Golem) runs `writerLost`
from the source against every state it must leave alone (never armed,
ended, held, closed, fenced, kept, already lost) and at the bound and
one millisecond before it, with four mutants: `mid-call-unbounded`,
`lost-early`, `lost-had-ignored` and `lost-drops-elements`.
`scripts/mid-call.mjs` (latency part) checks it live. MC-1 is a
router's call of `fnfreeze` (`src/app.ts`), whose run keeps its worker
busy for 108 s. The router answers 500 `Unconfirmed`, `ran: true`,
naming the bound, before the freeze ends. The inbox's `held` shows it
took the worker for lost 68 s to 70.5 s after its last sign of life.
MC-2, alongside, is a call of `fnsleep` that sleeps 80 s with its
worker live, and it answers 200. The live mutant `mid-call-unbounded`
(`scripts/receipt-retention-mutants.mjs`) makes MC-1 answer only after
the freeze, 200: "the frozen call was not taken as lost". The two
calls are put in one pool inbox and one worker claim agent (traced
only: `x-shem-test-handle` names a router call's handle, and both are
chosen by its hash). Each request waits as long as Shem may take to
answer it on its path, read from the source (`src-bounds.mjs`): a
router's call begins within `REQUEST_BUDGET` or is fenced, a run sent
from a worker or an actor waits up to `FIRST_START` for a worker and
`WORKER_BEGIN` to begin (the claim agent's watch looking every
`WATCH_PACE`), an actor's agent is found within `FIRST_START`, and
then the run takes its own time, plus SLACK (ticket 164: a fixed 168 s
timeout ended MC-7 before Shem's answer at 180 s). In run r2
(2026-12-24) they shared one by chance,
and both were answered interrupted at 74 s. The cause was not the
shared inbox. Each router, its poll over 1 s, made the ShemLog it keeps
slow polls in, and making an agent is a host call that held the
router's whole instance for 20 s on that loaded server. So its caller's
lease lapsed, and the inbox fenced its live call (ticket 139). On a
slow server even a write into a log that is there took about 1 s, so
each slow poll made the next one slow. A router then kept its slow
polls in memory and wrote them once the poll that carries its call's
end had answered, but one whose client left first lost them (MC-11,
ticket 163). Now a router hands each slow poll to a sender as it
answers (`keepSlow`, protocol 13, decision 861), as it hands off a
failure, and the sender writes it. The router writes none.
`golem-server.mjs` makes the logs after its deploy, so that the write
makes no agent either. MC-3 slows a poll by holding the inbox 2.5 s
(`hold`, traced) and checks that the call answers and its slow poll
reaches its log. Its call goes in MC-1's inbox, which exists by then:
in one run, Golem took 9 s to 17 s to make each of a fresh inbox,
claim agent and worker. MC-11 makes a poll slow the same way and has
the client leave after the slow poll has answered; the slow poll must
still reach its log. The live mutant `poll-slow-kept-for-later` keeps
it for the end: "the slow poll was lost when its client left".

MC-4 (ticket 144, decision 776) is a call from a worker: the router
calls `fnvia` (`src/app.ts`), whose run calls `fnfreeze`. That run is
busy from its first instant, before its watch could first read its
lease (about 3.5 s in), so only the read before the run arms its
bound. `fnvia` hears `Unavailable`, whose detail says the worker gave
no sign of life for 68 s to 70 s. MC-5, alongside, is `fnvia` calling
`fnsleep` for 80 s, which answers `ok`. The live mutant
`worker-call-unarmed` drops the read before the run: the inner call
then answers only once the freeze is over, "not taken as lost".

MC-6 is a router's actor call of `longturn.spin`, one turn of pure
arithmetic sized to 108 s by a calibrating spin, as
`attach-long-turn.mjs` sizes it. It is answered 500 `Unavailable`
(`Unconfirmed`, `ran: true`) for the actor, whose detail says its
agent gave no sign of life for 68 s to 70 s, before the turn ends.
MC-7, alongside, is a router's call of `sleeper.nap`, whose actor
waits 80 s for its own call of `fnsleep`, and it answers 200. The live
mutant `actor-call-unarmed` (an actor's lease read no sign of life)
makes MC-6 answer only once the turn is over, and
`actor-watch-not-life` (only the begin and the heartbeat count) cuts
MC-7 at the bound.

MC-8 submits `longturn.spin` for one 158 s turn and attaches 71 s in.
The attach's first look waits behind the turn for 50 s, and the peek
then answers 500 `Unavailable` (`Unconfirmed`, `ran: true`) for the
actor, before the turn ends. Once the turn is over, an attach hears its
real end, 200. MC-9, alongside, submits `sleeper.nap` for 80 s,
attached by nobody until 72 s in, and that attach answers 200. The live
mutants: `record-unbounded` (no look judges the writer) leaves MC-8's
attach "still running"; `record-loss-stored-peek` (the peek stores the
loss) makes MC-8's later attach hear the loss, not the real end; and
`record-untouched` (the watch touches no running record) has MC-9's
attach answered the loss.

An actor's handlers are synchronous, so a turn awaits only Shem's own
host calls: lease reads, a send's look, creation and trigger, a
function run's send, promise completions, and a caller's inbox told of
a wait for room. Each is bounded by `FIRST_START` (60 s), by a timer of
Shem's or by Golem's agent start, or it is a call that never returns,
which the bound exists to catch. An actor's watch is a wire of its own,
so it waits behind the turn. So while an actor's agent runs a wire,
every awaited host call comes after the agent's sign of life
(`heartbeat`, at most once each `BEAT`; `src/turn-beat.ts`, in the
turn's own order, with no fiber beside it). A live turn is then silent
for at most `BEAT` plus one call, 64 s, under the 68 s bound, however
many calls it makes. Anything longer an actor waits for (a function's
HTTP call, a timer) is a call answered as a later wire, between turns,
where its watch beats: MC-7 waits 80 s so.

MC-10 is a router's call of `idcaller.pair`, one turn that sends two
wires, each to an actor not there whose send is held `FIRST_START`,
60 s (traced, `x-shem-test-send-hold-60000`), the longest one call of
a turn may lawfully take. The live turn of 120 s answers 200 with both
sends' outcomes. Before, as 144 (b) had it, a turn gave its sign of
life only as it started, so DR-5's turn, with a send held 90 s, was cut
at the bound on 1fa32a8f and after. The live mutant `turn-beat-dropped`
puts it back: "answered 500". DR-5's hold is now 30 s, within a lawful
call. `scripts/turn-beat-check.mjs` (setup part) checks that every
awaited host call of `src/shem-golem.ts` is stepped
(`hostStep`: Golem's `Agents` and `Reflection` only through
`src/turn-beat.ts`, every helper client's method through `enveloped`,
every other client allowed with its call stepped) and that an actor's
wire methods run under its beat, with mutants `metadata-raw`,
`definition-raw`, `tell-unstepped`, `envelope-unstepped`,
`member-unstepped`, `deliver-unturned` and `beat-recursive`.

MC-12 (ticket 146) is a router's call of `actvia.via` (`src/app.ts`),
whose turn calls `fnfreeze`, its worker busy from its first instant
for 108 s. The worker's slot hears no beat after its begin, and its
watch ends the call at the bound. The actor answers `failed:` with
`Unavailable` (`Unconfirmed`), whose detail says the worker gave no
sign of life for 68 s to 73.5 s (the bound, one look of the watch and
SLACK), before the freeze ends. Once the freeze is over, a short call
of the same actor answers `ok`: the stale late end did it no harm.
MC-13, alongside, is `actvia.via` calling `fnsleep` for 80 s, its
worker live, and it answers `ok`. The live mutant `actor-fn-unwatched`
(the watch judges no actor's call's silence) makes MC-12 answer only
once the freeze is over, "the frozen call was not taken as lost", and
`worker-beat-dropped` (no beat) cuts MC-13 at the bound.

`scripts/beat-replay.mjs` (latency part, ticket 146) checks that a
worker whose oplog holds its beater's `Cancelled` replays cleanly. G69,
a Golem replay bug, is on that same record. Each check runs `actvia.via`
calling `fnsleep` over one beat:

- BR-1: the worker is interrupted just after its beater's timer is
  cleared (the run's end held there by a traced-only header).
- BR-2: it is interrupted after the beater is joined, before the
  invocation ends.
- BR-3: after a call has run to its end, a later invocation of the same
  worker (a router's `fnsleep`, its handle chosen so that it lands
  there) is interrupted while it runs. Golem drops the interrupt, and
  the simulated crash, of an idle worker (G08), so the worker must be
  busy. A pooled worker snapshots at the end of every invocation
  (decision 698), so its resume restores that snapshot and replays only
  the later invocation: it never replays the earlier `Cancelled`. A
  `Replay state` record in the server log after the interrupt must skip
  a region that covers that `Cancelled` (br15: the replay at index 501,
  indexes 2 to 499 skipped, the `Cancelled` at 483). The one path that
  would replay an earlier `Cancelled` is not tested: a resume that
  cannot use its snapshot falls back to a full replay. Golem does this
  when a snapshot's replay diverges (G28, read in v1.6.4's source; seen
  again on 1.6.5 in G48), and forcing it takes a guest whose replay
  diverges.
- BR-4: as BR-1, then Golem's simulated crash.

Each check requires that the replay happened (an `Interrupted` entry,
or a `Replay state` record in the server log after the crash), that the
call answered within `HANG_GUARD`, and that the worker's next
invocation answered. A hang is a failure. Each call is heard while its
worker is looked for. A 503 `NotStarted` with `ran: false` (its actor
not seen within the sender's `CREATE_VISIBLE` under load) is sent
again, and any other answer before the worker is named fails at once
(ticket 485, decision 1088).

`scripts/beat-cost.mjs` (a measurement, outside the suite) prints the
figures above: each beat's entries and bytes in the claim agent and the
worker, and each worker's whole invocation per beat interval for a
router's, a worker's and an actor's call.

`scripts/tsconfig-files-check.mjs` (setup part) checks that every file
a component's entry imports, followed transitively, is in that
component's tsconfig. A component's build transpiles only those files:
`tsc -p` follows imports past the list, but the bundler cannot parse a
TypeScript file left out. `src/turn-beat.ts`, missing from
`other/tsconfig.json`, failed `golem build` in a live chain; the main
`tsconfig.json` now takes in `other/src` too, whose files its entry
imports. Its mutant `file-dropped` drops that file again.

`scripts/spin-starve.mjs <run>` (a probe, outside the suite, no Shem
code: `src/spin-probe.ts`) asks whether an agent busy in its own code
delays other agents on the same server. `TickProbe.tick` sleeps 250 ms
120 times, first alone and then beside a 60 s `SpinProbe.spin`, and
answers each sleep's real length. The probe also times a fresh agent's
first answer, alone and beside the spin. It says `not starved` when no
sleep beside the spin is over 1 s late. On Golem 1.6.5 (2026-12-25,
run ss3) none was: the longest was 670 ms, and a fresh agent answered
in 160 ms beside the spin, against 120 ms alone.

## Deleting helper agents

Deletion is switched off for now (decision 503, John). Each helper
deletes itself only at its existing closing gate, and only where `host({
deleteHelpers: true })` is set; it is off by default, and this app's two
components set it `false`. On Golem 1.6.4 a self-deletion cannot be made
safe from inside Shem: a call that reaches an agent while Golem deletes
it aborts the whole server (G32), and an awaited RPC's retry makes a
self-deleted callee again (G38). Shem used to prove each holder's last
word before deleting, by reading its oplog (M3, M4, the `holderSpoke`
look); that proof is gone, with its checks. What stays is the gates'
ordering: each owner counts its calls to a helper that are under way,
from any of its fibers (`InFlight`, `src/owned-gate.ts`), and sends its
release (an input slot's `inRelease` or the worker's `inClose`, an inbox's
`close` or `letGo`, a record's `leave`) only once none is (`settled`); a
router's two polling fibers do the same before their close. Golem runs a
helper's invocations in the order it queued them, so the release comes
after every owned call and a gate never fires with one still to come.
`scripts/owned-gate-check.mjs` checks this by a model of every
interleaving of up to three fibers (mutant `release-in-flight`, the
condition dropped). A pool inbox's slot rules are pure too
(`src/pool-slot.ts`, decision 591): which word reaches a slot's call
(its incarnation, generation and handle all match), when its call frees
it (its reader's `close` and its writer's `letGo` both in), and its
generation raised as it is freed. `scripts/slot-model.mjs`, in the setup
part, checks them by a model of every interleaving of two calls of one
handle through one slot, each holder saying a late word after its last:
every word reaches only its own call, a slot is freed only by both
holders, and every refused word is named once (mutants `gen-unchecked`,
`release-no-bump`, `free-on-first-word` and `stale-silent`). A
function call's input slot keeps only what its
worker has not yet acknowledged: each `inRead({ from })` drops the
elements before `from` (`readFrom`, `src/input-trim.ts`, with a `base`
as a call's inbox has), so a long call's input no longer grows its
state. `scripts/input-trim-check.mjs` checks every interleaving of 8
pushes and 8 reads: each element read once, in order, and the kept never
more than the unacknowledged (mutants `trim-unread` and
`keep-everything`). The other helpers were audited for the same growth:
a call's inbox already drops what its reader has (`base`); a record
keeps its elements until its deadline, by design; an actor's table of
calls by key is bounded (`callTableBounds`); holder and `left` lists
grow only by distinct holders. TODO ticket 91 switches deletion on once
Golem fixes G32 and G38, its "done when" a run of the whole suite with
`SHEM_GOLEM_DELETE_HELPERS=1` and both components set to `true` on the
fixed Golem. Until then:

- Every helper is left once its call is over: the waiter (ephemeral, ended by
  Golem), the worker, the record, the wakers (a call's inbox and input are
  slots of pool inboxes, decision 591, freed either way),
  and each request's router agent (one ephemeral agent
  record per HTTP request, which the reaper deleted at the request's end;
  behind the switch too, the coordinator's ruling, since an interrupt landing
  during its deletion could abort the server, G32; interrupts sent to routers
  are unchanged). No helper is deleted with the switch off (`helpers-kept`;
  statically the Q-gate's rule 3 and its `delete-without-switch` mutant). A
  record's deadline needs no waker then: its `rc:` waker is not made
  (`waker-without-switch` mutant), and its looks judge the deadline
  (`keptUntil`) themselves.
- Each closing gate is still reached and checked: an input slot's
  worker `inClose` and starter `inRelease` (a trigger, its gate's other
  half), which free the slot, an inbox's reader `close` and writer `letGo`
  (`releaseWhenRead` returns at once with the switch off, since it only
  decides when the inbox may go), a record's `leave` from its readers.
- A closing trigger that fails is never swallowed: `closingFailed` logs
  it and counts it in the log `closing-failed`, traced or not
  (`scripts/oplog-page-check.mjs`'s rule 5, mutant `closing-swallowed`).
  `closing-none-failed` reads each component's log after the shared
  part's checks, from the CLI by its log agent's `recentJson`, since
  shem-other's router serves no log (`scripts/closing-log.mjs`). It
  first has a probe log (`closing-probe-<run>`, untraced in shem-other)
  run `closingProbe`, a trigger of a method no log has, and must read
  that failure, so the check is shown to catch one (server mutant
  `closing-failed-traced-only`). After the old phase it excludes, and
  counts, calls to agents on that phase's revision of their
  component, built from the earlier Shem: a Shem upgrade does not
  speak to an earlier Shem's helpers (ticket 13's full run on
  7257afb8: `letGo`, and `finish` with its holder, refused by an inbox
  an earlier router made). They are told apart by the agent's
  revision, never by the failure's text: `closingFailed` keeps the
  callee's revision with the entry as the call fails (`(revision N)`,
  from its metadata), since the old phase's agents may be swept before
  the check reads. Any other entry fails.
- A check that needs a helper deleted prints, with the switch off,
  exactly `skip - <check>: waits on Golem G32 and G38 (ticket 91,
  decision 503)` and passes (`scripts/deletion.mjs`); the summary line
  of `golem-server.mjs` and of `npm run test:parallel` counts the skips.
  The lapse of a receipt is proved without deletion:
  `receipt-retention-bounded` and its kin hear `ReceiptNotFound` past
  the deadline while the record's agent is still there, and a slow
  admitted reader still reads everything.

What follows describes the deletion as it runs with the switch on.

Each call makes Golem agents: a `ShemCall` waiter (ephemeral, which
Golem ends, below), a `ShemInbox`, a
function call's
`ShemFunction` (its inbox and input are slots of pool inboxes, decision
591, F2; no per-call `ShemFunctionInput`), and each router request's own
ephemeral agent (`ShemHttp()[phantom]`: Golem keeps an ephemeral agent's
record too). A submitted call's `ShemInbox` is its receipt's record: its
end stamps its deadline (`keptUntil`, the end's time plus its retention:
what its submission asked, `Invocation.withRetention` or the
`Receipt-Retention` header, up to `host`'s `maxReceiptRetention`, 7 days
by default; else `host`'s `receiptRetention`). A record keeps Invariant Q
(Invariant Q's step 2d) as a call's inbox does:

- Its holders are its submitter (`keep`, which makes it), its actor (the
  writer, which also hands it the call's end, `finish`), each reader
  its actor admits, and a
  `ShemWaker` of its own (`rc:` and its handle). Each names itself in
  each call (`holder`) and is registered at its first one. Nothing is
  scheduled into the record, and no agent but a holder calls it.
- A reader's first look goes through the actor's agent (its `look`),
  which is never deleted: the actor admits the reader to the record by
  its own call (`admit`), registering it as a holder, and answers. A
  first look sent straight to the record would be a call from no
  holder, and one past its deletion would make the agent again (G21).
  The actor holds the record from its invocation's arrival until its
  retention has passed after the end it sent, then lets it go
  (`letGo`, its last word, from a timer of its own) and admits no reader
  after: a new attach at or past the deadline is answered no record
  (`ReceiptNotFound`) by the actor itself, and makes no agent
  (`receipt-retention-bounded`, `receipt-retention-not-found`).
- A reader's later looks are its own calls, and each renews its lease.
  It leaves (`leave`, a direct trigger, its last word) once its looks
  have ended: a router as its request ends, a caller in a function's
  worker once it is done.
- At the deadline the waker, which has slept until then (a durable
  sleep, since a sleep in the record would hold its readers' looks
  behind it), triggers the record's `expire`, then deletes itself. The
  record's closing invocation is the last of `expire`, its actor's
  `letGo` and its readers' `leave`; a reader Golem has ended (a router)
  or has no more counts as left. It then deletes itself
  (`selfDelete`): nothing invokes a record between its end and its
  deadline (`receipt-retention-deadline-waker`, which also checks that
  the waker is gone after the record).
- A caller attached before the deadline keeps reading, and the record
  stays until it leaves. Over HTTP and in Effect code inside an agent
  (`Invocation.attach` through `ShemProvider.remote`) alike, a reader
  past the deadline whose last look is a lease old (10 s) is let go as a
  reader, as on every provider: its next look hears `ReceiptNotFound`,
  and it still holds the record until it leaves. The reader, told the
  record is gone, looks no more and sends its `leave` right after that
  look (the port's `gone`; a router's `close`), once and last:
  nothing is sent after it, and a replayed look is answered from the
  reader's oplog. The record closes there, never inside the awaited
  look (G38). Ticket 32's run of 2026-12-17 kept such a record for good,
  as such a reader sent no `leave`; commit 72ccb77b then had the record
  trigger its own `leave`, which Golem refuses ("RPC calls to the same
  agent are not supported"): the record Failed and its reader heard
  InterruptError (`receipt-retention-reader-lapsed`). A router so told
  answers as `Http.handler` does on every provider (decision 391): 404
  tagged `ReceiptNotFound` if it has streamed nothing, else that body as
  its stream's end line, `{"error":{"_tag":"ReceiptNotFound",...}}`,
  which `Http.provider` fails the call with after its elements
  (`receipt-retention-router-lapsed`, by the record's traced `lapse`;
  mutants `router-lost-interrupted`, `router-lost-no-close`; each of
  these server mutants is applied by
  `scripts/receipt-retention-mutants.mjs`). A live reader
  parked longer than its lease keeps reading, as its port touches the
  record whether or not it reads (`receipt-retention-reader-parked`), and a slow
  reader hears every element and the end whatever the deadline
  (`receipt-retention-reader-lease`).
- A router re-attached while the invocation runs is watched by the
  actor that admitted it, from its own `~watch` timer, as a call's
  reader is (every 500 ms, its lease read from the record, `attached`,
  every third look): one Golem has ended, or whose lease has lapsed, has
  the invocation interrupted (`router-receipt-interrupt`). Before, a
  reaper's `attachWatch` watched it every 100 ms.
- A submission whose invocation could not be sent releases the record
  (`unsent`): it is kept its retention from then, in case the
  invocation reached the actor after all, then deleted the same way.
- An empty record is reclaimed. A look straight at a record's agent
  (`attach`) where no record is kept (a handle never kept, or a record
  already deleted) makes the agent; that is growth per request. No
  reader of Shem's looks so, as its first look goes through the actor's
  agent, which answers for a handle it holds no record of and admits
  only to a record that is kept. Each such look registers its looker as
  a holder and one of the record's lookers. Its reader's `leave`, sent
  after the noRecord answer, closes the empty record once every looker
  has left or is away, and it deletes itself (`selfDelete`), never on
  the first leave alone, as another looker's look may be under way
  (G32). `receipt-retention-empty-record` checks the looks and leaves on
  a server with 2, then 6, lookers at once, and, with deletion on,
  `receipt-retention-empty-record-reclaimed` the deletion (mutants
  `empty-record-kept` and `empty-delete-on-first-leave`).

Removed with this: the record's scheduled `check`, the reaper's `look`,
`unread` and `attachWatch`, and the record's direct cancel of its
invocation. Records submitted before this change (their reply-to
carries no retention) are let go at their end as before, and their
re-attach after the deploy that brings it answers `ReceiptNotFound`,
even while their invocation still runs: records from earlier Shem
versions are not migrated (decided by John).
The cost: a first look waits behind the actor's current invocation, and
an actor keeps an entry per record it holds, until its retention has
passed. The records, their waker and the router watch's checks are to
be run on a server (each with a named mutant, `test.sh`).

A call from outside Golem goes through a `ShemCall` waiter (Invariant
Q's step 2e), which is ephemeral and which nothing deletes: Golem ends
it. An outside caller (the CLI, Golem's REST API, a bridge) may invoke
it again while it is being deleted, which aborts Golem 1.6.4's server
(G32), and no last word can be read from an outside caller. Its state
is the call's own inbox (`ext-`), of which it is the reader, named in
the reply-to so that the actor watches it as it watches a router:

- It sends the invocation, then polls the inbox for the elements and
  the end, each poll renewing its lease. Between polls that take
  nothing it sleeps from 25 ms, doubling up to `WAITER_POLL` (250 ms,
  the router's `POLL_MAX`). That is a cost knob: each poll is one
  invocation of the inbox, and the inbox is deleted once the call is
  over, so nothing stays. It never awaits a promise: an ephemeral
  agent's wait of 60 s or more traps it (`EPHEMERAL_WAIT`, G27), so a
  waiter that awaited the call's end could not answer a long call.
- With the end, it closes the inbox, its last word. The inbox deletes
  itself once the actor has let it go too.
- A call refused (its actor's agent left behind) ends `Unavailable`, and
  one that could not be sent ends interrupted. Neither makes an inbox.
- A submitted call has no keeper any more: its actor hands the end to
  the record itself.
- An outside retry runs its call once. A retry is the same invocation of the
  waiter made again, by the CLI (`--idempotency-key`) or the REST API with the
  same key. The guest has no host call for that key (G50, a feature request),
  so the waiter (`outsideKey`) looks first in the invocation context's
  attributes, for one whose key names an idempotency key (whether Golem sets
  one is to be measured), then in its own oplog through the REST API (the
  invocation's `AgentInvocationStarted` entry). A page leaves out an entry
  over 1 MiB and Golem's route for one entry answers 404 (G40), so a call
  whose argument is that big may go unread: the waiter then logs it and,
  traced, counts it in the log `outside-key-unread`, and the call gets a fresh
  key, its retry running again (ticket 99).
  `outside-check.mjs` refuses a silent or uncounted miss (mutants
  `unread-silent`, `unread-uncounted`), and `outside-retry.mjs`'s
  `outside-retry-big-argument` retries a 1.5 MiB call through the REST API:
  one run, or the counted miss and a skip line naming G40. It derives the
  invocation's key from it (`Idempotency.derive("shem-golem/outside", key,
  actor, actor key, method)`) and marks its invoke one per key
  (`scope: ""`). Nothing else is derived from the outside key. Each retry still
  gets a fresh waiter and a fresh `ext-` inbox, so no retry ever calls an
  inbox that may be deleting itself (G32).
- The actor's host keeps an outside call in its table, by its method
  and that key, as on every provider (ticket 118, decision 806, protocol
  8; until then Golem kept its own `outside` record of them, removed
  with its time retention in decision 809). The
  waiter's call, the router's call and submission with an
  `Idempotency-Key`, and a worker's actor call or submission with a key
  its caller gave, are marked `scope: ""` (mutants `waiter-unmarked`,
  `router-unmarked`, `worker-unmarked`, `submission-unmarked`). So is a
  trigger whose key its caller gave, with a sink reply-to that delivers
  nothing (`sinkReplyTo`, ticket 141; mutants `trigger-unmarked`,
  `timed-unmarked`, `router-trigger-unmarked`, `sink-delivered`).
  A retry of a call that is still running is attached to it rather than
  run again. Its inbox gets what the call has emitted so far, then the
  rest and the end as the first caller gets them. A retry of a call
  that has ended, within the retention, gets the kept elements and end,
  or `Unconfirmed` when the end was too large for the table to keep.
  Past the retention a retry is a new call.
- Each retry's inbox is written as any caller's is: watched
  (`watchReader`), its record held (`keepReceipt`), and let go once done
  (`doneWriting`), whether the host attached it or answered it from the
  table. So Invariant Q holds: only holders call it. A reader gone ends
  its own handle at the host: a retry's leaves the call, and the first
  caller's interrupts it only once no retry is attached, as on memory.
  Such a call is kept as interrupted, so a later retry hears that
  instead of running it again.
- An attach issued while its actor is in a long turn answers within
  `ATTACH_PAST_TURN` (1 s) of that turn's end, as on every provider
  (decision 391; `scripts/attach-long-turn.mjs`, its mutant
  `look-behind-queue`). Golem's first look waits in the actor's agent's
  queue behind the turn under way. On memory the attach waits for that
  turn too, since one JavaScript thread runs both. Measured elsewhere:
  0 ms on memory and SQLite, 1 ms on Cluster, 1 to 2 ms on Cloudflare.
  With more turns queued ahead of the attach, every provider waits for
  all of them (memory: four queued, it answered with the last), so no
  provider gives the stronger bound of one turn.
- One attach request waits at most `ATTACH_BOUND` (50 s, decision 517,
  superseding decision 615 for HTTP), counted from the request's start,
  its first look included: counted from the look's answer, a look let in
  between turns gave one attach a whole bound more, 95 s in all (ticket
  392, mutant `bound-restarted`). Where the look waits, behind every
  tick already queued at a busy actor, is ticket 390's. Past it the
  router lets the record go (its leave, queued at the record) and
  answers "still running", 202 `{"running":{"elements":0,"received":0}}`
  or that as its stream's last line; the invocation runs on. The actor's
  watch reads whether a router that has ended had left first, so a
  router that answered "still running" is no caller gone. Attached
  again, as `Http.provider`, `shem attach` and the MCP server do, the
  call answers the same until its end. `scripts/attach-past-budget.mjs`,
  the long-turn part on a server of its own, attaches during a 5-minute
  call of turns (`longturn.steps`, ticket 392): the first 55 s, past
  the attach's bound, the rest 20 s, each ended by the clock and each
  after the first begun by a timer's answer, so each is within the
  mid-call bound. Each answer before the end is "still running" at the
  bound, then the result: the call's longest turn as it measured it,
  which past the bound fails by name as the check's own overrun
  (mutants `firstlook-unconfirmed-on-wait`, `firstlook-unbounded`). Its
  `turn-past-bound` is the law's other half: `longturn.spinTo`, one
  turn that never awaits and ends by the clock 256 s after its submit
  (its length fixed under any load; a clock read is no awaited host
  call, so no sign of life), answers `Unavailable` naming the mid-call
  bound within the bound plus one attach and its slack (128 s), never
  a hang (mutant `bound-ignored`, `writerLost` never tripping: still
  running past it). Each check's actor is keyed by its own name and
  the run (`<run>-turn-past-bound`), never the run plus a number, so no
  check, and no runs however spaced, share one (ticket 392: keyed
  `run + 1`, `turn-past-bound` once took the next run's actor). Its
  `attach-past-bound-running` attaches to a stream past two bounds
  whose actor is free, so the router is admitted
  and watched: each answer is "still running" at the bound and the last
  its end, the invocation never interrupted (mutant `leave-after-end`;
  `left-router-gone` is caught first by `attach-past-budget`, whose
  re-attached end it breaks). Its posts go through
  `scripts/router-post.mjs`, which settles on every way a request ends:
  an answer, an error, no answer in time, or a response cut before its
  end (status 0, "cut before its end"). Ticket 501: before it, a cut
  response left the post unsettled and the check exited with no line.
  `scripts/router-post-check.mjs` (setup, offline) checks each case
  against a local server, with the mutant `cut-unsettled`. That rests
  on an order, LEAVE-ORDER in
  `src/shem-golem.ts`: a trigger succeeds only once Golem has committed
  it as pending at its target, and an agent runs its pending invocations
  one at a time, the first first (Golem 1.6.5's worker executor), so the
  leave is at the record before the router's end can be seen. Only a
  failure of the look ends the attach `Unconfirmed`.
- Checks: `scripts/outside-retry.mjs` runs on a server. OR-a is a retry
  while the call runs, OR-b a retry after it ends, and OR-c retries
  timed around the first inbox's deletion, with no server abort. Each
  counts one run. `scripts/outside-check.mjs` is static and runs in
  `npm test`'s setup part. Its mutants are `key-not-derived`, caught
  statically and by OR-a and OR-b, and `inbox-from-key`, caught
  statically and by OR-c. The other providers check the same three
  expectations with a receipt attach as the retry: memory and SQLite in
  RR13 to RR15, Cluster in T32-14 to T32-16, Cloudflare in CF8 to CF10.

Golem's CLI refuses the ephemeral waiter's `stream` (G39): for a
streaming method of an ephemeral agent it picks the invocation's
phantom id itself, then refuses its own request ("An ephemeral
invocation cannot select a phantom ID"), while `invoke` on the same
agent works. Only `golem agent invoke … ShemCall(…) stream` (and
`golem agent stream` on such a call) is lost. The supported paths for a
stream from outside: Shem's own command line, `shem call` (in process,
with `Http.provider` over the router, or `--url <router>/shem`), the
router's HTTP stream (NDJSON), a generated bridge (the waiter's
`stream` and `invoke`), and Golem's REST `invoke-agent` and CLI with
the waiter's `invoke` (elements and end at once). REST `invoke-agent`
refuses every streaming method, on any agent: "Streaming agent methods
require an attached invocation session" (`TYPE_CHECKER_ERROR`, 400),
the same for the waiter and for a durable agent with no Shem code. `live-stream`
streams through `shem call --url`; `harness`, `scribe`,
`unstartable-callee`, `respelled-key` and `whom-me` go through the
waiter's `invoke`, checking what they checked before.
`scripts/rest-stream-durable.mjs` probes whether Golem's REST
`invoke-agent` refuses a streaming method on a durable agent with no
Shem code (`StreamProbe`, `src/stream-probe.ts`) as it refuses the
waiter's `stream` ("Streaming agent methods require an attached
invocation session"). It does (Golem 1.6.4, 2026-12-17, load 22): the
refusal is Golem's general rule, a type check before the call, so it is
documented, not filed.

`scripts/stream-paths.mjs` (test.sh's shared part; it took
`long-call.mjs`'s place) checks every one of those paths with two
calls of `slow.pair`: a short one (500 ms) and one of 70 s, past an
ephemeral agent's 60 s wait. Each must answer success `"done"` with
elements 1, 2 and 3, as every provider does, no sooner than the call,
within twice the call (the short one within test.sh's
`INVOKE_SECONDS`). A path that streams live (`shem call`, the router, a
bridge stream that iterates) must also bring elements 1 and 2 at least
half the call before its end. REST `invoke-agent`'s `stream` is
checked refused once (`stream-paths-rest-stream-refused`: 400
`TYPE_CHECKER_ERROR`, "attached invocation session"), so a Golem that
lifts the refusal fails it and is noticed. It probes G39's path once
and says whether Golem still refuses it. Its mutants: `waiter-awaits-promise`
(the waiter awaiting a promise for the whole call) fails the waiter's
paths at 60 s; `router-buffered` (`--mutant router-buffered`, no
rebuild: the router's answer read only once it has ended) fails the
router's long call on liveness. Its `--self-test` (setup part, no
Golem) runs its parsers, the liveness rule (with the mutant) and the
`shem call` and HTTP paths against Shem's own `Http.handler`. The
Q-gate's rule 8 refuses a waiter that is not ephemeral or that awaits
a promise.

No relay is left (Invariant Q's step 2f). Each send goes directly to
its target's agent, after `deliverTo` (there, or created by the wire); a wire to
an agent not
there is sent to no one, and nothing is scheduled into a deletable
agent (a wire for later is a `~later` the actor's agent keeps). The
reaper's `forward` and `inbox` are gone, with
`scripts/relay-gate.mjs`: the Q-gate's rule 9, which `npm test`
always runs, refuses an awaited call to an ephemeral agent (a phantom
reached other than by a trigger or a schedule, a dynamic `.invoke(`,
or the reaper or the waiter got by id), each with a mutant. The
reaper's only deletions left are routers' own agents at their
request's end. The Q-gate's `--provider` part, which `npm test` now
runs, exempts exactly those (the reaper's `reap`, the `reap` function,
and a call of it only as `reap([router])`; mutant `reap-a-helper`) and
otherwise refuses with rules 4 to 7. Rule 5 refuses every other reaper
phantom in the provider, a reflective one included, whatever its
method: since fix 4 the `revision` and `pool` phantoms are deploy
tooling's alone (mutants `phantom`, `reflective-reaper`,
`runtime-revision-phantom` and `static-revision-phantom`).

Golem replays a durable agent's call that was still under way when the agent
stopped (interrupted, evicted, restarted) by calling its callee again, and
checks that the callee is the agent it was: an inbox deleted since is made again
by that call, a different agent, and Golem fails the caller for good ("RPC
target activation fingerprint changed during replay", Golem 1.6.4's
`durable_host/rpc/target.rs`). Only a call under way at the stop is made again:
one the agent completed to an agent deleted since is answered from its oplog
(`deletion-replay`'s DR-1: a worker whose call inbox was deleted once its call
ended, then stalled and resumed with no call under way, answers). And an agent
can tell whether another agent exists without making it, by its metadata, a host
call (DR-2, of either component's actor types; an `init` triggered to a new
created id has made its agent once the trigger returns, `deploy-init-creates`
during a deploy too). `host` requires `cleanup`, and refuses to start without
it, naming what is missing: without it nothing deletes a record. Each helper
agent reads it in its `init`, and each router as its request starts. The
module's load does not count as an agent's start: `golem build` pre-initializes
the component with wizer, so the module is evaluated once, at build, with an
empty environment, and every agent starts from that snapshot. An actor's agent
does not read it, because its permission card grants only its own id and the
test flag (`scripts/cards-check.mjs` refuses a card that grants an actor more;
its mutant, `card-grants-api`, grants `SHEM_GOLEM_API_URL`). Nor does it read it
later: an actor's agent never calls `cleanup`. A read of `cleanup` in an
actor's agent (07771193) threw, so no actor's timer fired;
`timer-ring`'s `timer-rings` checks that a ring fires with its invoke
once, each wake-up delivered at most as its pair (the scheduled
`deliver` and its waker's backstop, the second firing nothing), never
again, and no more wake-ups than its timer and the writer's looks need
(an offline model in the setup part, mutants `tick-tripled`,
`tick-loop` and `invoke-twice`; server mutant `tick-loop`). Every `golem
agent invoke` in
`test.sh` is bounded (`scripts/bounded.mjs`, three times the longest measured
silence), failing with the actor's metadata and the server log's tail.
`cleanupFromEnv` with `SHEM_GOLEM_API_URL` or `SHEM_GOLEM_API_TOKEN` unset, or a
`cleanup` that gives nothing, fails the agent's start, naming the variable
(`scripts/names-check.ts` checks each case; `host-cleanup-read-at-start`,
through the deploy probe's `/deploy-probe/startup`, that Golem's agents read
it). Records an earlier Shem version ended are not migrated: they get no
deadline. Shem had no release before this change. (Decided by: John.) The other
component of this app serves its own router at `/shem-other` with a 5 s
retention, which `scripts/receipt-retention.mjs` checks (records deleted, an
attach after `ReceiptNotFound`); the main component keeps the default, as
receipts there are re-attached across a deploy. Golem has no host call that
deletes an agent, so `host({ ..., cleanup })` deletes them through Golem's REST
API (`DELETE /v1/components/{id}/workers/{agent}`), given its URL and a token;
`cleanupFromEnv` reads `SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN`, which
this app's `golem.yaml` sets per component to the local server and its
well-known local admin token (public; elsewhere, a token from a secret). An
ephemeral `ShemReaper` agent does each deletion two seconds after the call ends,
once the helper's last invocation has returned, then deletes itself. A function
call's worker deletes itself (Invariant Q, `selfDelete`). The
run's wire names its starter, its `holder`: an actor, another function's worker,
a router, or the `ShemWaker` of a call kept for later. The worker's `run` is its
closing invocation: after its answer it closes its input slot (`inClose`,
naming itself and the starter), once its own reads of it have ended, then
deletes itself. A run that fails is retried by Golem and deletes nothing. The
input slot is freed (decision 591, F2) by the invocation that has the last
release it waits for: the worker's `inClose`, and, from a durable starter (an
actor or a worker), its `inRelease`, a trigger sent once it has handled the
call's end (`releaseInput`); a router sends none. A run never sent is released
`unsent`, freeing the slot at once; a run Golem queued all the same finds it
stale. Before decision 503 the `release` was awaited and a `settle` followed
it. The worker answers a durable starter an interrupted
end even when the starter ended the call itself. A starter that interrupts a
call waits for that end at most `FIRST_START` (60 s); past it, it releases the
input slot anyway and logs it. A worker that started calls returns only once it
has released them all. A router's call is interrupted by the router's stop,
directly (it is a holder), or by the worker, which reads an ephemeral starter's
metadata every `CALLER_RENEW` while the run goes on and stops the run once the
router has ended (a call sent with `Prefer: respond-async` excepted). A call's
inbox (`http-`, `wk-`, `wf-`) deletes itself under Invariant Q ([Call
inboxes](#call-inboxes)). Its holders are its reader (the router or a caller in
a function's worker), which makes it and marks itself its reader (`open`) before
it sends the call, and its writer, the actor or worker that answers the call.
Each names itself in its calls and is registered at its first one. The reader
closes it (`close`) once it has the end or is done with the call; the writer
lets it go (`letGo`) once its reader has closed it or is gone, as its own watch
finds: an actor from its `~watch` timer, a worker from its run
(`releaseWhenRead`), also a worker whose run its router refused (`fence`):
before, that one let go at once, and a router that ended before its `close` left
the inbox for good (ticket 32's gap 5, `router-first-call-stall`). A writer lets
an inbox go only so, with the `gone` its watch found, or as a record's (which
closes by its readers' `leave` or their being away), or for a reply-to naming no
reader (an earlier revision's wire, bounded by the calls in flight at a deploy):
never bare, anywhere (`scripts/oplog-page-check.mjs`, rule 4, its mutants
`refused-bare-letgo`, `letgo-not-gone`, `readerless-with-reader`,
`record-letgo-elsewhere`). Both are direct triggers, each made uninterruptibly
(`owned`). The later is the inbox's closing invocation, which deletes the inbox
(`selfDelete`). Nothing is scheduled into a call's inbox, and no agent but a
holder calls it. A fenced or closed call answers the reader's next take `gone`,
and the call ends interrupted for it, within one take (`CALLER_RENEW`, 1 s, once
it runs again). An inbox deleted by hand under its reader is made again by the
reader's next take, never opened: that take answers `gone`, and the reader's
`close` deletes it again, so the reader ends; a reader stopped with a take under
way when its inbox is deleted by hand fails for good on its replay instead
(Golem's rule). A holder that never releases (a reader stopped for good, a
writer that never lets go) keeps its inbox: bounded, one per such call. Shem
reads oplogs in pages through Golem's REST API (a record's readers, a move's
outcome, a worker's own), and a page omits the body of an entry
over a size: Golem 1.6.4's page items are `Included` or `Omitted`, and an entry
over `max_inline_oplog_entry_size` (1 MiB by default) comes as `Omitted`, with
only its type, time and size. Golem's route for one entry alone answers 404
(G40), so its body is not read: an omitted entry keeps its type, marked
`omitted` (`bodied`, `src/oplog-page.ts`). Golem also cuts a page short at its
response budget (8 MiB), giving fewer entries and a `next` cursor: the reader
reads on to the last index it asked for (`pageRest`). Before, the read threw on
an omitted entry, so a function worker's input agent and its call's inbox failed
at their first call (`client-api` answered "failed").
The scripts read an agent's REST oplog the same way, by one shared reader,
`oplogEntries` in `scripts/oplog-cursor.mjs`, which follows each page's `next`
cursor and never takes a short page for the last (ticket 287: DR-10 stepped by
count, stopped at a page the budget cut, and missed a touch that had run).
`scripts/oplog-cursor-check.mjs` (setup part) reads a stand-in oplog whose
pages the budget cuts at about 40 entries. The reader must read all 250, the
last included, and its mutant `count-paged` (the count-stepping reader) must
miss the last. Every script reads through it (ticket 321:
`receipt-retention.mjs`, `deliver-stall.mjs`, `sender-replay.mjs` and
`phantom-persistence.mjs` stepped by count too). The same check's static
gate refuses any script that steps `from` by a count, or that stops on a
page shorter than the `count` it asked for. Its mutant `from-stepped`
puts `sender-replay.mjs`'s old reader back, and the gate must refuse
both its lines.
`scripts/oplog-page-check.mjs` (setup part) checks this without a server; its
mutants: `omitted-entry-thrown`, `omitted-branch-dropped`, `page-next-ignored`,
`page-rest-unread`, `page-unbodied`, `raw-page-read`, `history-raw-items`, and
`gone-404-only` (a deleted agent's oplog answers 400 "does not exist", G44,
read as gone). That reading is one function, `agentGone` in
`src/oplog-page.ts`, which the provider and every check import. It reads the
400's validation errors, since its code, `VALIDATION_ERROR`, is that of any
refused request. `scripts/agent-gone.mjs` pins it. Offline (setup part), it
requires `agentGone` to read the answer a server really gave as gone. That
answer is captured in `scripts/agent-gone-400.json`, with ids replaced by
`<agent>`. It also requires a 404 to be read as gone, and requires neither
another validation error nor the same answer reworded to be. And it refuses
any other code that reads "does not exist" itself (mutants `gone-404-only`
and `own-text-read`). On a server (`agent-gone`, after `cancel`), it deletes
a `ShemLog` agent through the REST API and requires its metadata and oplog
answers to be read as gone, and the oplog's answer to be still the one
captured. So a change in Golem's wording fails that check, not a deletion
run. A test helper that cut the body to 200 characters before matching
missed "does not exist" (solo4's deletion-on run on 417edf79). On a
server, `scripts/oplog-page.mjs` (shared part) makes a worker read elements of
1.5 MiB (at 256 KiB none of 587 entries was omitted), so that its poll answers
are omitted `End`s (its precondition, counted by `items()`'s `omitted`
mark through `omittedOf`; counting items with no `entry` found none once
the page was read through `items()`, decision 689), and checks that the
call answers, none of its helpers Failed, and its pooled worker's claim
slot is freed within 40 s (a pooled worker is never deleted). Before decision
503 a helper read each holder's last word on from these pages, look after look
(the `holderSpoke` proof); on ticket 32's run of 2026-12-17 at 03:09Z a record
and its waker, each the other's holder, read each other's oplog at every look,
both grew past 33,000 entries, and Golem's executor stalled. That reading is
gone with the proof. Operators: on Golem 1.6.4 a REST or CLI invocation (`golem
agent invoke`) that reaches an agent Golem is deleting can abort the whole
server, even one repeating a key the agent has (Golem reads the agent's status
before it looks the key up; G32). So never invoke a helper by hand while a call
may be ending; `golem agent get` (metadata, read from storage) is safe. The same
holds between agents: `scripts/rpc-redo.mjs` (run by hand on a throwaway server,
not by `npm test`, since it aborts Golem 1.6.4) makes a replayed sender's
trigger again, with the key its target already has, while the target is deleted.
It does this by reverting the sender (`src/rpc-redo-probe.ts`'s `RedoSender`) to
the trigger's Start entry. The server aborts within about 20 rounds; its
`sanity` mode shows the redo is made and refused as a repeat when there is no
deletion. A waiter is ephemeral and never deleted (below), and its inbox deletes
itself; the router has its own agent deleted through a reaper when its request's
scope closes, and closes its inbox. A router Golem stops with no finalizer (its
caller gone) leaves its own agent record: nothing else may delete it.  The
component's logs (`ShemLog`) are never deleted. A `ShemWaker` (one per timer
wake-up, keyed by a hash, so its card
pattern matches it) has itself deleted once it has delivered the wake-up. A
`ShemWaker` of a function call kept for later deletes itself once it has
triggered the call's run; a record's `ShemWaker` (`rc:` and its handle) deletes
itself once it has triggered the record's `expire`. A reaper asked for its
component's revision (`revision`, by `npm run deploy`) is an ephemeral agent
ended by Golem and deleted by no one, as a
waiter is: since step 2f the reaper deletes only routers' agents. The
`helpers-deleted` check (`scripts/helpers-gone.mjs`) asks the REST API for each,
with deletion on; with it off, `helpers-kept` checks each is still there and
none Failed. A function's worker is pooled and never deleted (decision
598), so for the helpers of `whom`'s function calls (`fn` and `hears`, each
held open on its latch while it is read) both checks mean the same: the
worker is not Failed and its claim slot no longer holds the call's
handle, read from that slot while the call was held
(`scripts/whom-held.mjs`, with its mutants: an empty slot, another call's,
a worker not pooled, the slot still held, a Failed worker, a worker gone).
A call's inbox is a slot of a pool inbox (decision 591), never
deleted: `call-slots-freed` (`scripts/slots-freed.mjs`) checks that a
waiter's, a router's, and one whose router's caller went away are each
freed, with deletion on or off.

A handle runs at most once (decision 658). A submitted invocation's
invoke delivered to its actor again once it has ended is not run again:
its record holds the end, and the actor logs the resend by its handle
("not run again"). `resend-ended` (`scripts/resend-ended.mjs`) delivers a
submitted `counter.add`'s own invoke, read from the actor's oplog, a
second time and requires one `add` counted and the receipt still
answering. The `resend-runs-again` mutant restores the old behaviour, in
which the host forgot an ended handle and the resend ran again.

Handlers are pure, and the engine may evaluate one more than once for a
turn, so no test app's handler reads a clock, draws a random number or
calls the host (`scripts/handler-purity.mjs`, with its mutants, in
test.sh's setup). `longturn.spin` computes a number of rounds of pure
arithmetic, and the checks time it from outside. One handler is let
read the clock (the lint's `ALLOWED`, by handler, failing once it no
longer reads one): `longturn.steps`, whose turns end at absolute
deadlines, so a second evaluation of a turn ends at the same time; a
turn counted in rounds stretches under load (ticket 392).

Golem makes an agent to address any id, so a lookup (`exists`) or a wire
to an id never created would make an empty actor agent; on every other
provider such a lookup stores nothing (ticket 24). Deleting such an
agent afterwards is not safe: a durable caller whose call to it was
under way when it stopped is failed for good when Golem replays it
(above). So none is made (Invariant R,
`research/shem-golem-deletion-safety.md`): a sender reads the target's
metadata first (`getAgentMetadata`, a host call that makes no agent),
remembering in its persisted state, at most 1,024 entries, the agents
it has seen there; it sends at once to one there, or to a key it
creates (an `init`, an argument id), and sends any other wire to no
one: the send fails as a wire Golem refuses does, and an invocation is
answered interrupted. Until Invariant Q's step 2f such a wire went
through a relay, the target component's ephemeral reaper (`forward`),
which looked again; a creation is in its agent's metadata once its
`init`'s trigger has returned (DR-2), so only a send not ordered after
the creation can miss it, which the relay's later look did not rule
out either. `exists` asks an agent
only once its metadata shows it there. The
`never-created-leaves-nothing` check asks the REST API for the agents
of the ids the other checks looked up or called (through a waiter, the
router, a function's worker, and another component's actor type);
`deletion-replay`'s DR-3 checks that an actor's call of an id never
created hears interruption with no agent made, that one of a key spelled
otherwise reaches its actor with no agent made for the misspelling, and
that the router's `exists` makes none (the `go-no-presence` mutant,
every wire sent at once, fails it); DR-4, that such a wire goes
through no relay: the sender's oplog shows no call of its component's
reaper (the `relay-kept` mutant, `deliverTo` as before step 2f, fails
it);
DR-5, that the presence cache lives in an actor's persisted state, so a
turn whose send the cache answered replays as it ran: an `idcaller` that
has seen a created `hrcounter` sends to it from its cache, with no
metadata read beyond its warm-up turn's (counted then, as that turn
may read the target more than once), then, in
the same turn, to a key it finds absent and is held on (traced, `x-shem-test-send-hold-90000`);
interrupted and resumed while held, it answers both and is not failed,
and its event stream says Golem loaded a snapshot and none failed to
load. That last part is what catches a divergence. Golem 1.6.4
abandons, silently, a snapshot whose replay diverges from the oplog: it
tries the previous snapshot, then replays the whole history, and the
agent answers as if nothing were wrong
(`durable_host/snapshots.rs`, `abandon_diverged_automatic_snapshot`).
Only the agent's event stream (`golem agent stream`: "failed to load
snapshot from oplog index N: …") and the executor's log show it. The
`cache-in-memory` mutant (the cache kept in memory) fails DR-5: its
replay after the snapshot reads the warm target's metadata, which the
oplog does not have, and Golem abandoned two snapshots before a full
replay (2026-12-16). DR-5 failed again on 88c2b070 for a second
reason: Effect's default scheduler. Under it, ShemDesk's snapshot
recoveries diverged (on 88c2b070, and twice under the
`default-scheduler` mutant). How it causes that is not known
(decision 690). Decision 685's mechanism, that a busy fiber yields
after 2048 operations to another fiber's host call, was not seen:
under the mutant, 200,000 operations of one fiber, beside another
fiber ready to make a host call, recorded that call outside the run's
marks. The yield being recorded as a `wait-for` (G48's first reading)
is not shown either. So every handler of every Shem agent runs
`steadily`, the router's too: no scheduler yield
(`PreventSchedulerYield`) and a microtask dispatcher
(`MixedScheduler("sync")`), so a fiber runs until it suspends. DR-13
checks that property directly. `steadyops`, run as every handler is,
reports its own fiber's scheduler, which must be the `"sync"` one with
yields prevented (decision 687). The `default-scheduler` mutant
(`scripts/receipt-retention-mutants.mjs`, `steadily` the identity)
fails it by that line. DR-13 also runs 200,000 operations between two
`get-self-metadata` calls of `steadyops`'s own, beside a second fiber
that makes a `generate-idempotency-key` call. It reports where that
call lands, and on a crossing each entry between the marks (decision
683), as an observation, not a verdict. The replay hang of G69 (a
resumed worker's replay that stops) was seen under the mutant and on
the unmodified build, so it is not the scheduler's: its cause is a
durable await that Shem interrupts (ticket 32). effect-golem should run
agents this way (the bug package's report); until it does, Shem sets
it itself.

The same class has a second cause, which ticket 32's fix 1 removes: a
cache an agent reads before a host call. An instance rebuilt from a
snapshot starts with nothing in memory, so a cache the run had filled
misses on the replay, the replay makes a host call the run did not, and
it diverges. So every such cache is turn-scoped (`src/turn-scoped.ts`):
registered with the module's registry (`turnScoped(TURN, …)`) and
emptied at the start of every invocation (`inTurn`, around each handler
`steady` wraps, `init` included, and `turnEffect`, around the router's
request). Its first use in an invocation always makes its host call,
in the run and in the replay alike. The turn-scoped caches: `made` (the
actors' agents and inboxes known to exist), `componentOf` and
`componentOfType` (component ids), `self` (the agent's own metadata,
read once a turn for its component and revision), `madeBy` (traced, an
inbox's maker) and `ended` and `checked` in agents other than an
actor's (a worker, whose one invocation is its run, or an ephemeral
router or waiter, for which a turn is its whole life). Facts about an
actor's history are not caches, and live in its state instead (new
optional fields, no migration): `inboxesEnded`, the inboxes whose
call's end it has sent, so that a late push is lost and never makes one
again (the latest 128, at most about 13 KB); `refusedOpen`, the
fingerprint of the undecodable snapshot whose open invocations' callers
it has answered `Unavailable`; and `checked`, the move guard's actors
seen not behind or refused, keyed by the actor's own revision. The
last is a cache, persisted as the coordinator's fallback says: a miss
for another component's actor costs a move's look (six host calls or
more and a phantom reaper, `moved` and `deployed`), every turn, well
over the two per first send the rule allows. Keys and handles are
drawn by `freshKey`, from Golem's `generateIdempotencyKey`
(`golem:api/host`), which Golem documents as persisted and committed as
it is generated, so a replay reads the key the run drew (not
`crypto.randomUUID`, recorded only if Golem's random source is, which
it does not document), and not by Shem's `Idempotency.fresh`,
whose module-level counter and QuickJS's `Math.random` generator, seeded
once per instance, are memory too: a handle names an agent in a host
call. Traced, an invocation that missed a turn-scoped cache logs
`shem-golem: turn cache misses: <n> (<which>) in <agent> <handler>`,
the host calls turn-scoping costs. `scripts/turn-cache-check.mjs`, in
the setup part, checks a model of the registry (every history of up to
three invocations replays from every snapshot with the same host calls;
mutant `begin-keeps`) and a rule over the provider: every Map, Set or
`let` an instance keeps is turn-scoped, in the agent's state, or on its
allow-list with a reason, every handler is a turn, and no key comes
from `Idempotency.fresh` or `Math.random` (mutants `made-unscoped`,
`refused-open-in-memory`, `ended-in-memory`, `fresh-counter`,
`turn-not-begun`, `router-not-turned`). One-time setup done lazily on
first use (an agent type's client and its codecs, Shem's and Effect's
memoised Schema codecs, a worker's functions Layer, built in its run)
makes no host call and, run `steadily`, no wait: it costs time in
whichever turn comes first, and records nothing, so it is
turn-invariant. No fiber of an actor's or a sender's outlives its
invocation; a worker's detached fibers (its calls' readers, its
promise's wait, its element flusher) end within its run.
`scripts/receipt-retention-mutants.mjs` has two server mutants for
DR-5: `turn-not-begun` and `checked-in-memory`.

A server mutant is never applied to the package in place (ticket 329).
`node scripts/receipt-retention-mutants.mjs <mutant> -- <command>`
(and the same for `scripts/input-bound-mutants.mjs`) runs the command,
such as a deploy and a check, in a private copy of the package under the
system's temp folder that holds the edit (core's `runOnCopy`). A run
killed midway leaves the package's source as it was.
A mutant's run is judged by
`--judge <mutant> <log> --control <control-log>`, only once its control,
the unmutated run of the same part, passed its check: over a control
that failed, was skipped or has no line for the check, the mutant has
no verdict (exit 2), whatever its own run says, as in core's shared
`runBatch` (ticket 625). `--judge-self-test`, in the setup part,
checks that on fixed logs, with its mutant `judge-ignores-control`.
`scripts/crash-report-mutants.mjs` and `scripts/input-bound-mutants.mjs`
judge the same way, each `--judge` requiring `--control`, through core's
`controlVerdict`; core's mutant-check flags a batch that judges
without its control's verdict.

DR-6 to DR-12 check the closing gates. A function call's worker is
pooled and never deleted (decision 598): DR-6 to DR-9 read the call's
handle from the worker's claim slot while it runs and check that slot
freed of it after the run, with the switch on or off. A call's inbox is
a slot of a pool inbox (decision 591), freed with the switch on or off,
so DR-1, DR-9, DR-10 and DR-12 check its slot freed either way. DR-6: a
function call's worker and input slot reach their closing gates: through
the router, an `idcaller` calls `fnlatchin`, which waits on a latch; its
input slot is found while it runs; once released, the slot's pool inbox has the
worker's `inClose` and the actor's `inRelease` for it in its oplog, the
slot is freed, neither is Failed, and the worker's claim slot is freed
(the `worker-no-holder` mutant, the actor's run wire without its
`holder`, and the `input-unreleased` mutant, no release from the actor).
DR-7: that a starter's release of the input slot waits for its calls
still under way (`settled`, the ordering of `src/owned-gate.ts`), its
pool inbox held 8 s as DR-10's (a longer hold would end other calls'
leases): it must say, traced, within the hold, that the release "waits
for" them, and both reach their closing gates (the `release-unsettled`
mutant, the release sent at once, never says it). While its hold, or
DR-10's, is live, the check makes no call through the router, whose
reply slot may land in the held inbox and wait out the hold: it refuses
one by name ("a router call while a hold of … is live"), reads its
latches' ids before the hold, and releases them through Golem's REST
API (decision 679; the `router-in-hold` mutant, the go latch released
through the router, is refused). Before its hold DR-7 also chooses its
call (decision 712): one whose reply inbox and input slot are in two
pool inboxes, each read where it is held (`heldIn`). Its two names hash
to one of 16 pool inboxes each, and when both landed in the held inbox,
the callee's end queued behind the hold and the owner's send, so the
release, coming after the send, waited for nothing and the case was not
made. A call that shares an inbox is ended and another started, at most
4 (`apartCall` in `scripts/call-judges.mjs`, with offline cases and the
mutant `selection-dropped`, offline only: no live case can force a
collision); the check says how many it skipped and asserts the two
apart before the hold. DR-8: an owner that
interrupts its call waits for the run's end: `fnowner` interrupts its call of
`fnlatchin`, which holds its latch
uninterruptibly, and must say, traced, that it "waits for the end of its
interrupted call", the callee's claim slot still holding the call while
it runs (the
`release-on-cancel` mutant, the port's wait left out, never says it).
Its latch is held past `MID_CALL_BOUND`: the owner keeps waiting, its
input slot held, and says at each bound that the call has not ended
and its input slot stays held (ticket 425; the
`slot-released-past-bound` mutant, the slot let go past `FIRST_START`
as before, never says it). The owner's own caller may take it as lost
past the bound (decision 719) meanwhile, so DR-8 takes either end.
DR-9 (the judge's check 2): a caller's inbox is not let go while its
writer may still write to it: a router's call of `fnlatch`, its caller
gone, so the writer's watch interrupts the call; the call's slot is
neither let go nor freed while the latch holds; then the writer lets it
go with `gone` and it is freed (the `letgo-on-reader-end` mutant), and
the worker's run ends, never Failed. DR-10: a worker stopped with a read
of its call's inbox under way hears its call interrupted once resumed,
and never fails: `fnwaiter` calls `hangs.hang`, its pool inbox held 8 s
(under the 10 s lease of the other calls in it) while the worker is
interrupted, the interrupt asserted to come within the hold; its lease
lapses, the call is fenced and the hangs actor interrupts it; its fenced
time made up (the traced `timeUp`, given the call), the writer still
does not let the slot go, its reader being durable; the resumed worker
hears the interruption within `READER_HEARS` and closes it, and the
writer lets it go and it is freed (the `durable-gone-at-deadline`
mutant). DR-11, an inbox deleted by hand under its reader, is gone: a
pool inbox is shared by other calls (`pool-inbox-deleted` checks a pool
inbox deleted by hand, on a server of its own). DR-12: a call's slot is
freed only by the later of its two direct releases, its reader's `close`
and its writer's `letGo`, and no call holds it again (the
`free-on-first-word` mutant). DR-1, a call completed to an inbox freed
since, replays its worker once its call inboxes' slots are freed.

Their bounds are timed from what they wait on. A latch call's window
starts at its worker's start (its `-callee` note, within 180 s: Golem
once took 71 s to make it under load), and the latch is then due within
60 s. A 503 `NotStarted` with `ran: false` (the router's bound passed
before its agent was made; nothing ran) is "not yet" for a note's read
and for DR-10's call, which is sent again within 120 s; any other
refusal fails. The cut-once checks (`rerun-once.mjs`) count the
elements in at the interrupt itself, not after the resume; a trial
whose cut came too late to land mid-call is run again, at most three
times, and any other failure fails at once. A worker sends its call's
end before its invocation returns, so a check that finds the run not
yet finished when the end arrives reads the oplog again, every 250 ms,
for up to 5 s, and fails by name only past that (decision 686).

## Behaviour worth knowing

- Golem 1.6.4 hides a snapshot that does not hold an agent's whole
  state. If the replay after a periodic snapshot diverges from the
  oplog, Golem drops that snapshot, tries the previous one, and then
  replays the whole history. The agent answers correctly, only more
  slowly, and nothing in its status, metadata or oplog says so. Only
  its event stream (`golem agent stream`: "failed to load snapshot from
  oplog index N: …") and the executor's log show it (a Golem bug,
  reported). So Shem keeps everything that decides a host call in the
  actor's persisted state, never in memory (the presence cache,
  `targetOf`), and DR-5 reads the stream to check it.
- Golem keeps an idle agent in memory for 8 hours (the executor's
  `active_agents.ttl`), dropping idle ones early only when its own
  estimate says it is full, while it admits a new agent only if the
  server process's resident memory is under 0.8 of the machine's
  (`worker_memory_ratio`, measured). On the local server after three
  days of test runs, the process held 407 GiB of a 512 GiB machine
  (383 GiB of it agents' memory, about 36 MB an agent), and new agents,
  routers included, trapped with "Out of memory"; deleting 2,252 idle
  agents brought it to 323 GiB. Golem's scheduler, which runs scheduled
  invocations and so Shem's timers, stopped firing then, and had not
  resumed 40 minutes later (an invocation scheduled 4 s ahead had not
  run 16 s after its time); restarted on the same data, it stopped again
  within two minutes, after a burst of slow SQLite pool acquires (a
  Golem bug, reported). Only a server started clean recovered. Many
  agents made in a few hours can bring a server there, which is why
  each test run now deletes its own (see Test).
- A function call cut off is heard as one run, as on every provider: here
  it never runs again. Golem recovers an interrupted agent by
  replaying its oplog, so a call's worker goes on from where it was, what
  it had done (each element sent, each poll of its input, each sleep)
  replayed, not done again. `scripts/rerun-once.mjs` (in `test.sh`) cuts
  off mid-stream a streaming call through the router (`paced`), one that
  receives (`pacedin`, its input sent a number at a time), and one an actor
  forwards (`pacer.relay`), interrupting and resuming the worker or the
  actor's agent while it computes (a spin of about 3 s with no host call,
  `spinning` in `src/app.ts`); each caller hears each element once, in
  order, then the one end. Each cut is proven by Golem's own records: the
  agent was seen running when it was interrupted, and its oplog holds an
  `Interrupted` and a `Resumed` entry made during the cut, inside one
  invocation (the worker's `run`, or the actor's turn). When the worker
  is the agent cut, its oplog, read when the end arrives, holds one
  method invocation, which started before the cut began and finished
  after it was made, so the call ran once. The worker deletes itself
  once its holders' last word is read (at once, then every 500 ms), so
  that read can find it gone; the last read taken after the cut, at an
  element, stands in, and the end, after the cut with each element once,
  shows the run ended once (gap 5: the worker was gone 0.19 s before
  the end's read). The actor's agent is idle between its turns (`deliver`
  never blocks), and Golem ignores an interruption of an idle agent, so
  the actor is cut in the turn that spins. A simulated crash
  (`golem agent simulate-crash`) is not one of the cuts: on Golem 1.6.1 (not re-tried
  on 1.6.4, whose binary still has the message below) it is ignored for an idle
  agent (the server logs "Attempted interrupting worker which is idle"), as
  these workers between their elements were (12 of them in the earlier test's
  runs) and the actor between its turns (6); and an actor crashed while it
  computed (a spin with no host call) finished that turn on schedule, with
  nothing in its oplog and none of the server's agent-stop counters moved. A
  crash does stop an agent waiting on a host call inside an invocation (the
  server's restart count rises), but it leaves nothing on that agent to prove it
  (`evidence/crash/`), and no agent here waits so at a point the stream can
  name; `trigger-at-crash` now interrupts instead. Before, the crash cases
  passed on timestamps alone.
  A fresh key a turn draws (`freshKey`, from `generateIdempotencyKey`) is the
  same when the turn is replayed: `scripts/fresh-key-replay.mjs` (in
  `test.sh`) interrupts `ShemLog`'s traced `keyProbe` in its sleep,
  after it has said its first key, resumes it, and checks the key it
  kept is the one it said. Before the probe it bumps a counter kept in
  the instance's memory three times (`keyBump`); mutant
  `fresh-unrecorded` draws keys from it, which differs once recovery
  starts from a snapshot, and the check says which recovery it saw and
  whether Golem records `performance.now()`, `Date.now()` and
  `crypto.randomUUID()`.
- A turn cut short runs again, and its caller hears the run that was
  kept, its state applied once (decision 481, on every provider). Golem
  has no Shem store write a turn could be refused by: an actor's state is
  its agent's, kept in its oplog, and Golem retries an invocation cut
  short. `scripts/rerun-turn.mjs` (in `test.sh`) interrupts an actor's
  turn while it computes (`turnonce.bump`, which spins in its first turn of
  an instance) and resumes it 2 s later. It cuts once the turn is seen
  running: the agent `Running` and its oplog's `deliver` started, not
  finished (`scripts/turn-running.mjs`, checked with its mutants by
  `turn-running-check.mjs`). The status alone is also `Running` while
  Golem initializes the agent, and an interrupt then finds it idle and
  records nothing (ticket 495). Its caller over the router hears
  1, a later `count` is 1, and the agent's oplog holds an `Interrupted`
  and a `Resumed` entry made during the cut, inside one invocation. Its
  bound is measured beside it: three times an uncut control turn of a
  fresh actor, plus the cut.
- A wire an actor agent cannot handle is a defect: it is logged and
  dropped, and the agent keeps its state and callers (the `bad-wire`
  check).
- A running function that receives polls its input slot every 50 ms while elements
  arrive, backing off to once a second when none do. Each poll is a
  durable host call in the worker's oplog.
- A stream's elements are heard in order, each once, and its end after
  the last, as on every provider (decision 462, which supersedes 307's
  drop of an element that arrives after its end). The actor's host and
  a function's executor number each element toward its caller (`i`,
  from 0; a function call's per run) and count them on the end
  (`count`). An actor caller's host puts them in order itself. An
  outside caller's inbox (a call's own, a pool inbox's call, a
  receipt's record) keeps its elements by index, without a gap: one
  that comes ahead of a gap waits for it, and one it already has is
  dropped. An end that comes before some of the elements it counts is
  held until they are in, so a router's poll, a worker's `take`, a
  waiter's read and a receipt's look are given the elements in order
  and the end only after the last of them. An element that comes after
  that end, while the end still waits for it, is placed by its index.
  An end nobody counts (a fence's, an interruption for a wire that
  could not be sent) is the end at once. Nothing is heard after the
  end. Golem does not reorder these: an actor's elements and its end
  are triggers from one agent, sent in its oplog's order and replayed,
  not sent again, after a restart. So `router-stream-late-element`
  (an actor) and `router-fn-stream-late-element` (a function run) make
  the order with a test hook, traced only
  (`x-shem-test-late-element`: the producer sends the element of that
  index after its end), and `router-stream-late-element-untraced`
  checks that a producer whose card grants no read of the trace
  ignores it. An
  element pushed to a call's input slot after it is freed is refused as
  stale (decision 591), named in the pool inbox's log. One arriving
  after an agent is deleted would make it again (Golem makes an agent
  at its first invocation), which is why deletions wait until the
  call's last wires are in.
- Keys from outside are respelled canonically, using the definition for
  actor types hosted here and the key's JSON for types hosted by
  another component.
- Golem 1.6.4 can stop creating agents altogether (Golem bug report
  G34). In run r12, one call's creation of a new agent never finished.
  For 300 s no other agent was created, while calls into running
  agents went on. It ended when the request behind that call was
  dropped. Ticket 81's bound on a started call cannot help here,
  because the agents that would answer cannot be created. A client's
  own timeout ends its wait, and a restart of Golem's server is the
  remedy.
  - `scripts/stall-repro.mjs` runs probe agents with no Shem code
    (`src/stall-probe.ts`): parents create new children two at a time
    in one invocation. Its arguments set whether some parents' clients
    abort and whether some parents are interrupted. It made 7,680 new
    agents without a hang. Five runs with half the clients aborted
    made 640 agents each, and three runs with interrupts sent to half
    the parents made 1,280 each (whether each interrupt landed
    mid-spawn was not checked). None hung.
  - So concurrent creation is not the trigger, and no Shem-side
    avoidance is known.
- A REST request whose client goes away during the first resolution of
  an agent type makes every later REST invocation of that type hang
  until Golem's server restarts (Golem bug report G36). This is
  reproduced on demand by `scripts/type-cache-repro.mjs`. It covers
  `invoke-agent`, `create-agent` and `golem agent invoke`.
  - Shem's routers go through Golem's HTTP API, whose caches are safe
    against it.
  - The provider's own REST calls resolve no agent type.
  - Only scripts that invoke agents through the CLI or REST can meet
    it.
- On a Golem plan with a finite per-executor agent limit
  (`max_concurrent_agents_per_executor`), Shem's chains of awaited calls
  can deadlock (a bug, ticket 82; Golem bug report G37). An agent that
  awaits another keeps its slot, so once the slots are full, the agents
  it awaits wait for a slot for ever. A router awaiting an actor or its
  inbox is one such chain, and a function's worker awaiting its input
  agent is another.
  - `scripts/stall-repro.mjs` with
    `GOLEM__REGISTRY_SERVICE__INITIAL_PLANS__DEFAULT__MAX_CONCURRENT_AGENTS_PER_EXECUTOR=16`
    hangs all 16 parents; at 64 it does not.
  - The local server's plan is unlimited, so it does not occur there.

- A first invocation that Golem does not answer ends, heard by its
  caller, who is told whether the call ran. Golem 1.6.4 once held two
  first calls to one new inbox before the agent started, and never
  answered either (the worker's read of its call's inbox and the
  creator's; not reproduced in 750 rounds). Nothing else ended that
  wait: Golem does not end a router waiting in an awaited call (one
  waiting 120 s answered 200 at 121 s), an actor's turn holds its agent
  (its interrupt is a wire queued behind the turn), and a worker's wait
  lasts while its caller polls. So each call that starts an agent a
  caller waits on before its call is sent is bounded: a call's inbox's
  first read, the creator's making of an actor's agent or of an inbox
  and a function call's run on its new worker. Each is an awaited call,
  whose dispatch Golem runs aside, so ending the wait ends it. A trigger
  cannot be bounded so: Golem's host holds the agent that sends it until
  it has dispatched it (`run_invoke` awaits the same validation inline),
  so no timeout of the sender's runs meanwhile. A function call's run, a
  router's or an actor's, is sent by its component's sender for the
  worker (`Sender`'s `run`): the caller awaits the sender, bounded
  (`FIRST_START` for an actor, the request's deadline for a router), and
  the sender sends the run by trigger, so a dispatch Golem does not end
  holds the sender, not the caller. Sent from an actor's turn, it held
  the turn for good, every later invocation of the actor behind it, its
  interrupts included. The run is never an awaited call to the worker
  itself: the worker has itself deleted once its run has answered, and
  Golem retries an awaited call whose callee is deleted during it,
  making the deleted agent again and running the method from its start,
  and a retry that meets the deletion under way aborts the server (G38).
  The sender is never deleted. (For a while the router awaited the
  worker's run directly, and before that an actor's run went through its
  creator, which deleted itself in that call.) The turn still waits for
  the sender's answer (a few ms; at most `FIRST_START`, after which the
  call ends interrupted, logged, as may-have-run): an invocation that
  ended before its awaited call returned would have Golem drop that
  call. A send that fails otherwise ends the call interrupted too, as a
  failed send used to leave its caller with no end. It costs one
  ephemeral invocation a call: 40 of desk's `quote` (an actor calling
  `price`, through the creator then), 320 ms at the median against 318
  ms before, p90 810 ms against 599 ms, on one machine.
  `actor-fn-dispatch-stall` holds the sender (traced) and gets the
  call's end ("no price") in 61.8 s, and the actor's next call answered;
  with the bound taken out, no end came within 105 s. Golem's interrupt
  does not end such a wait either: it races an awaited call's dispatch
  against the sender's interrupt, but not a trigger's, so an interrupt
  takes effect only once the dispatch returns. So a wire to an actor
  sent from outside it (`sendWire`: a router's invocations, elements and
  ends, a worker's and an inbox's ends, and a poller's
  `~room`) goes through one of its component's senders
  (`ShemSender("pool-2-<n>")`, 16 of them), chosen by
  the target agent's hash: a durable agent that triggers the target's
  `deliver` for it. The sender of the wire awaits it, bounded by the
  request's budget (`REQUEST_BUDGET`, 40 s) for a router's invocation and
  by `FIRST_START` otherwise; a router whose send passes it answers 500
  Unavailable `Unconfirmed`, `ran: true`, as the sender may still send
  it (decision 635: a call that may have run is 500). A durable
  agent runs one invocation at a time, so every wire to one agent from
  one component reaches it in the order its senders handed it over, and
  a send costs one invocation of an agent that exists, no new one. The
  senders are made and moved to each deployed revision by the reaper's
  `pool`, once the deployment is current (`deploy-senders-current`),
  and kept by the test's sweep. They are not moved before it, as an
  earlier provider's pool inboxes were (by the deploy): a sender calls
  actors' agents, and Golem refuses a call by type from an agent on a
  revision no current deployment has ("invalid-type"). Moved early, a
  sender failed a router's send mid-deploy: 500 for an actor of its
  component, 404 "no actor" for another's
  (`deploy-router-within-golem-hold`). Their card
  lets them read no variable but their id (and the component's test
  trace), as the creator's. A scheduled wire is a request to Golem's
  scheduler, not a dispatch, and is sent as before. A dispatch Golem
  never ends holds its sender's slot, every later wire to the agents of
  that slot (one sixteenth of them) failing at its bound, until Golem
  ends it; an ephemeral helper a wire, as before, held only that wire,
  at the cost below.
- The senders are never reclaimed. Golem 1.6.4 never trims a live
  agent's oplog (G33: about 0.85 to 1.1 KiB an invocation), and a
  sender is never deleted, so each of the 16 grows by one invocation a
  wire it sends, for as long as the component runs, as the pool
  inboxes do. The follow-up that removes this is the rotating sender:
  one per sending agent, replaced after `SENDER_ROTATE` (256) sends
  and deleted under Invariant Q (no relays, the owner the deleter, a
  given-up sender deleting itself once its owner is gone), which
  waits on the receipt-retention branch's helpers
  (`research/shem-stream-end-waits.md`).
- Known issue: sender growth per call until rotation. Every
  invocation of a sender grows its oplog for good (G33), and the
  senders are never deleted. A new actor's agent costs one (`create`),
  which grows with the live state; but a call's run (`run`), a
  late push's inbox (`makeInbox`) and each wire (`deliver`) cost one
  for every call, so the senders grow with the requests served. That
  is accepted only because the rotating sender (sender-gates, after
  receipt-retention) reclaims them. `sender-invocations-per-call`
  (`scripts/creator-checks.mjs`) counts them, the rotation's baseline:
  a router's call to a new counter costs its sender 2
  (`create`, `deliver`), to the same counter again 1 (`deliver`); a
  function call (`desk.quote`) 3 over all 32 senders; a call across
  components to a new relay and a new counter 4.
- The creator is only triggered, and deletes nothing (above, Each
  agent's environment is its own component's): no awaited call to it,
  no scheduled self-deletion, so neither G38's retry nor G32's abort
  nor G30's hang can reach it. The sender's bound on seeing what it
  made, `CREATE_VISIBLE`, is from trigger-to-visible times measured
  under the Golem suite's own load (`creation-under-load`, the
  creations of a `npm run test:parallel` server's shared part; each
  sender logs a creation's time, naming the agent made, with its
  component's creation times on, `SHEM_GOLEM_TEST_TIMES` and
  `SHEM_GOLEM_TEST_TIMES_OTHER` in `golem.yaml`, apart from the trace,
  and the check requires its own 72 creations by name):
  over the 150 creations of the shared part's server in a full
  parallel run (2026-12-17), median 74 ms, p99 1,082 ms, p99.9 and
  longest 1,109 ms. A creation in a deploy waits longer, behind Golem's
  creation hold (7.9 s in `deploy-check-1797185648574`), so the bound is
  the longer of the two plus a quarter, as for `FIRST_START`: 9.9 s,
  rounded to 10 s. `creator-bound-below-p50` is its mutant: half the
  median refuses creations, each answered 503 `NotStarted`,
  `ran: false`, and nothing else. `creator-deletes-nothing` finds no
  creator's deletion in Golem's server log.
- A send given up on ends its call, and nothing of the call overtakes
  it. The call's caller hears it at once: a router answers 500 (its
  invocation) or ends its response interrupted (an element: it writes
  the interrupted end to the call's inbox, as a fence does); a worker's
  call ends interrupted. Nothing more of the call is sent but its
  interrupt, which goes to the same sender after the wire given up on
  (asked of Golem's scheduler, so it is never cancelled with an awaited
  send left queued), so the actor hears the wire, if the sender still
  sends it, and then the interrupt, never the reverse: an end before
  its invocation is ignored, and the invocation then ran unended. So a
  call's later elements cannot leave a gap (its receiver would wait for
  good on the missing index, decision 462), and an end cannot come
  before the elements it ends. `scripts/deliver-stall.mjs` (test.sh's
  deploy part, about 3.5 minutes) checks it, with the sender held
  (traced only): `router-deliver-stall` (a send never answered: 503 in
  40.4 s before decision 635, 500 since, then the next quote answered;
  with the bound taken out, no answer within 85 s),
  `router-deliver-late-invoke` (an invocation held 50 s: answered at
  40 s, 500 since decision 635; the gate's oplog must show the
  invocation, then its interrupt, and it must not be left parked) and
  `router-deliver-late-element` (an element held 65 s: the caller hears
  the element before it, then `{"interrupted":true}` at 60.6 s, and no
  element after it is answered; once the held element is in the
  echoer's oplog, a new call is answered). The held element reaches
  the actor after its call's inbox is gone or going, and an inbox being
  deleted refuses a push ("Cannot enqueue invocation to a deleting
  worker"): that refusal is the element's loss, as an undeliverable
  end's is, not the actor's trap. Before, it left the echoer's agent
  Failed for good, so every later deploy failed to update it (seen once
  in a run of the deploy part). In `router-deliver-late-invoke`'s
  run, the 503 came at 40.1 s, and the gate's oplog held the
  invocation (entry 60), then its interrupt (entry 66). With the
  interrupt left out, no interrupt reached the gate within 120 s; with
  it scheduled to the actor's agent directly, not through the sender,
  it reached the gate (entry 58) before the invocation (entry 62).
  Each ran alone on its own throwaway server.
- A sender must not be failed for good by Golem. Golem 1.6.4 fails a
  durable agent for good when it replays a call to another agent whose
  activation it recorded and whose result it did not, if that agent's
  incarnation changed since ("RPC target activation fingerprint
  changed during replay", `activate_rpc_target`). For a trigger, the
  target is activated as Golem dispatches it (`run_invoke`), not when
  the client is made: a sender is exposed while a dispatch is under
  way, and a sender so failed holds a sixteenth of all routing. So a
  sender is to call an actor's agent itself only when it is there (an
  actor's agent there is not deleted) and to have a relay send any
  other wire, never activating an id that is absent. A sender waits
  for its relay at most `FIRST_START`; past it, it answers that it may
  have sent the wire, so its caller ends the call as for any send
  given up on. So it does for a relay that fails otherwise (Golem
  traps an ephemeral agent whose one wait asks for 60 s or more,
  `ephemeral_max_sleep`, and one whose event loop has nothing left to
  wait for), as it may have sent first: only an answered "absent" or
  "late" means not sent. The relay carries a deadline (`until`, the sender's
  start plus `FIRST_START` less `DISPATCH_ALLOWANCE`): it checks it as
  its last step before it sends, and past it answers "late" and sends
  nothing, so the call's interrupt, which the sender sends only once
  it has given up, cannot reach the actor before the wire.
  `DISPATCH_ALLOWANCE` must cover the relay's time from that check to
  the send queued at the actor: activating the actor's agent and
  dispatching the trigger, the same two host calls a sender makes to
  send directly. Measured as a sender makes them (traced only, the
  sender logs `x-shem-test-dispatch-ms`), over 1,835 sends on one
  machine (the first sends after a deploy, 16 concurrent calls of 100
  elements each, 40 quotes and the router checks): median 17 ms, p99
  98 ms, p99.9 137 ms, at most 149 ms. As for `FIRST_START`, the
  allowance is that longest plus a quarter, rounded up: 200 ms. What
  is left is a send that takes longer from that check to the queue
  than the allowance, none of those measured, or a relay whose clock
  runs ahead of its sender's by more than what is left of the
  allowance (one clock on one server; executors' clocks on a cluster).
  In that window, the interrupt can reach the actor first; the call's
  caller has already heard that it may have run (500, `ran: true`).
  `sender-relay-never` holds a relay for good (traced only) and needs
  the sender's answer within `FIRST_START` and 15 s. A sender never
  awaits its relay's invocation itself: a durable agent stopped while
  it awaits an ephemeral one (`invoke_and_await`), resumed after that
  one finished, hangs for good on Golem 1.6.4, Running and silent, its
  own timeouts never firing (G30). It triggers the relay and awaits a
  Golem promise the relay completes (the receipt-retention branch's
  shared helper). `sender-relay-done-while-stopped` stops a sender
  while its relay holds (traced only, `x-shem-test-relay-hold: <ms>`),
  lets the relay finish, resumes the sender, and needs it to answer;
  not run yet, as the sender takes the helper when main has it.
  `relay-late-sends-nothing` asks a relay to send a wire to an echoer
  that is there, past its deadline: it must answer "late", and the
  echoer's oplog must never show the wire, while a control sent with
  its deadline ahead shows within the same look. Run alone on the
  receipt-retention branch's relay (9031abf7) on a throwaway server,
  it passed; with the relay made to send a wire it answered "late"
  for, it failed (the wire reached the echoer).
  `scripts/sender-replay.mjs`'s `sender-replay-absent-target` sends a
  sender a wire for an id never created and fails if the sender's
  oplog records `golem::rpc::wasm-rpc::activate` for it. The sender as
  it is fails the first two checks (it sends to the absent id itself),
  and the third tests the relay alone; they are not in test.sh until the
  relay (the receipt-retention branch's `forward`, answering "",
  "absent" or "late"; `relayWithin` failing `RelayTimedOut`, which the
  sender answers as "may have sent") is in. Holding a sender in its
  own code between making the client and the trigger, then
  interrupting it, deleting or making the target and resuming it, did
  not fail it (two cases, the sender replayed each time): nothing was
  activated yet. A dispatch held inside Golem could not be made.
- The cost, on one machine: a call that receives 100 elements through
  the router (echoer's `talk`, one body) took 1,038 ms at the median of
  5 with the senders, 2 fresh ephemeral invocations a call, against
  7,496 ms and 104 with an ephemeral helper a wire; 40 of desk's
  `quote`, 339 ms at the median (p90 853 ms), 3 ephemeral invocations
  a call, against 405 ms (p90 950 ms) and 4. On a quiet server a
  trigger's dispatch is fast whatever its target (27 ms to a new agent
  of a just-deployed revision, 7 ms to one busy in its code), so a
  real stall could not be made; that the interrupt does not end one is
  from Golem's source. Golem's side is in its report.
  - The bound, `FIRST_START`, 60 s in all (decision 706), comes from the agent starts
    measured on 1.6.4: about 0.3 ms from a call's arrival to the
    agent's start in the executor's log, none of 1,106 creations over
    0.53 s through three deploys of an aged server, and at most 46.4 s
    for an agent of a just-deployed revision waiting for its load
    (Golem's slow load, Deploy). 60 s is that longest wait plus a
    quarter, so a call that would start after a slow load still does.
    It is a total: an ephemeral agent never waits more than `ROUTER_WAIT`
    (50 s, 10 s under Golem's 60 s ephemeral wait, `EPHEMERAL_MARGIN`)
    at once, so its timer never races Golem's own. It asks again, in such
    waits, where its call may be asked again. Decision 705 set the bound
    to 50 s, one wait for every agent. A router's own wait ends sooner if
    its request's deadline (40 s from its start, `REQUEST_BUDGET`) comes
    first.
  - Whether the call ran: the router sends an actor's invocation only
    after its inbox and the actor's agent are there, so one that runs
    out is answered 503 `Unavailable` with `ran: false` (`Unavailable:
    the actor region (Golem did not start an agent the call needs in
    time; it did not run)`). A function's run is the call itself, and
    Golem may start it after the router gave up, so the router fences
    it (`runFenced`). It makes the call's inbox first (its first read),
    sends the run as an awaited call aside, and looks in the inbox until
    the worker has begun it, until 5 s before its deadline
    (`FENCE_RESERVE`). Not begun by then, it ends its wait (Golem then
    aborts the dispatch, and cancels the invocation if it is queued, best
    effort), and refuses the run in the inbox (`fence`). The worker asks
    the inbox before it runs anything, its Layer included, and the
    inbox's order decides. A run begun first goes on as any other and
    is answered as usual. A run refused first never runs (`ran:
    false`), and the inbox is deleted like any other: a worker that
    still starts asks it, and its ask either finds the refusal or
    remakes an inbox that no reader has opened, which refuses it too;
    the worker then deletes that inbox and itself. Nothing is kept for
    a refused run. A fence that does not answer may have run (`ran:
    true`). Golem's own cancel of a queued invocation
    (`DELETE .../invocations/{key}`) is not used: it confirms only an
    invocation still pending on an agent that exists, and a first
    invocation that stalls has neither. In a worker, or an actor's wire
    to a function, a call so ended ends interrupted, logged, as an
    actor's wire that cannot be sent ends its invocation.
  - Racing an awaited call against a timeout traps no agent on 1.6.4, a
    router included (the race repro's `run-timeout.sh`, in the Golem
    report).
  - `router-first-call-stall` proves each end, with
    `x-shem-test-stall-first` (traced only). Held inboxes (`1`: each
    call's inbox held 120 s by a trigger sent before its first read;
    since decision 591 its claim waits 120 s in the router instead, as a
    held pool inbox stalled the other calls in it, the late run's
    refusing fence among them):
    the router's call to another component's actor was answered 503
    `ran: false` in 40.1 s, and a function's call through its worker
    `{"interrupted":true}` in 60.5 s. A run started late (`late`: not
    sent; the check starts it itself, triggered as every sender triggers
    a run, after the 503; awaited, the start was answered "Worker is
    being deleted", the run itself deleting its worker once its router
    had ended, so the check judges by the stamp log and the worker's
    going, each within 30 s): 503
    `ran: false` in 35.1 s; the late run ran nothing, and its inbox was
    deleted, and so was the inbox a second late start remade, which ran
    nothing either. A run begun but not looked for (`sent`): 200 with
    its result in 35.1 s, its begin found by the refusal. With the
    bound taken out, neither held call was answered within 60 s.
    Mutants each fail it: the actor path reporting `ran: true`; the
    worker ignoring a refusal (both late starts ran); a remade inbox
    letting a run begin (the second late start ran, and its inbox was
    left behind); and the refusal overriding a begun run (the begun run
    answered 503 `ran: false`).
  - `router-unconfirmed` (decision 596; the latency part, alone on its
    server) reaches the case the fence cannot settle: with
    `x-shem-test-stall-first: fence-held` the router holds the call's
    pool inbox past its deadline before it sends the refusing fence, so
    the fence is not answered in time. The router cannot tell whether
    the run began, so it answers 500 `Unavailable` `Unconfirmed`,
    `ran: true` (before, `NotStarted` with `ran: true`, a reason that
    contradicts its `ran`). The check then starts the run itself while
    the hold lasts: it runs at most once, and its slot is freed within
    30 s of the hold's end. Its judge refuses the old answer and an
    `Unconfirmed` with `ran: false` offline (setup), and the server
    mutant `fence-unanswered-not-started` fails it.
  - A pool inbox trades isolation between calls for a bounded agent
    count (decision 591). One invocation of it that does not end stalls
    every call holding a slot in it, up to its S slots, until that
    invocation's own bound: a fence, a read or a claim waits behind it.
    The stall test above once held a shared pool inbox and so stalled
    another check's late run; its claim now waits in the router
    (decision 595), and `router-unconfirmed`'s hold runs on a server of
    its own.
  - The fence's cost, 40 `fnregion` calls each, fenced and not,
    interleaved, on one throwaway server: median 357 ms fenced, 413 ms
    not; p90 674 ms and 738 ms; one fresh ephemeral invocation a call
    either way, and no more agents made (8.6 creations a call fenced,
    11.4 not: without the first read, the inbox is made later by a
    push). Within this machine's noise, no cost.

## Not yet

- Golem's CLI cannot stream through the ephemeral waiter (G39, above):
  `invoke` works, and a stream from outside takes one of the supported
  paths (`stream-paths`).
- Golem's CLI callers (`ShemCall`'s `invoke` and `stream`) are a
  debugging surface, not a client: they cannot interrupt or send
  elements (a retry with the same idempotency key does run its call
  once, through the actor's table of calls by key, if the waiter can read its
  own oplog over the REST API, as a call through the router with the
  key does),
  and a bad key or argument is answered as `{"error": ...}`, a created
  id never created as interruption. Shem's clients on Golem are Effect
  code: a function's implementation in its worker, and `Http.provider`
  over the router, which does all of it.
- Two actor types whose agent names are one cannot be hosted by one app.
  Golem compares agent names in kebab-case, a run of capitals one word, so
  `counter` and `Counter`, `my-x` and `myX`, and `abc`, `ABC` and `a-b-c`
  are each one name. `host` refuses them in one component, and refuses an
  actor type whose agent name is a helper agent's (`call`, `function`,
  `inbox`, `function-input`, `reaper`, `log`, `waker`, `watcher`,
  `creator`, `http`, `timer`;
  `other-call` under
  `scope: "other"`).
  The router answers 404 for a name it does not serve whose agent name is
  a hosted type's or a helper's. `scripts/names-check.ts` checks these
  when `test.sh` runs, before deploying. Across components, nothing checks.
- Golem takes agent ids of at most 512 bytes. An actor whose key would make
  a longer one (a constructor argument of a few hundred characters, such as
  a harness's instructions) is hosted by an agent keyed `h:` and the key's
  SHA-256; every wire to it carries the whole key, which the agent keeps in
  its state. Shorter keys are agent keys as they are (the `long-key` checks).
  A wire Golem still refuses is logged and dropped, and an invocation it
  carried ends interrupted, rather than trapping the agent that sent it.
