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
| a function call | a `ShemFunction` worker agent, answering by trigger |
| a timer (`Timer.Sleep`) | a scheduled `deliver` (ties kept in order) |
| a call from outside | a `ShemCall` waiter agent awaiting a Golem promise |
| a streaming method, from outside | `ShemCall.stream`, live |
| a call through the HTTP router | a `ShemInbox` it polls |
| a submitted call (its receipt) | a kept `ShemInbox`: its elements and end |
| a function's `triggerAt` | a scheduled `run` of a new `ShemFunction` |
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

## Permission cards

Each actor agent type runs under a least-privilege card derived from the
whole application (`src/cards.ts`): it may read `GOLEM_AGENT_ID` and its
own metadata (restoring an agent from its snapshot with `Snapshot.ref`
reads both, as the effect-golem README says), invoke
`deliver` on exactly the actor types it requests, creates or is requested
by (and itself, for timers), invoke the function worker only if it calls
functions, push to inboxes only if it streams, finish any inbox, invoke
the reaper (`reap`, for an agent that holds no actor), and invoke the
settler (`settle`, to complete an earlier revision's router's promise).
One actor cannot know who will call it, but the application can: its
callers are the
implementations that request or create it. A handler's trigger
(`trigger.<call>(…)`) names a declared call, so it is among the
permissions; a call triggered through the foundation (`Core`'s
`request(id).m(…).trigger()`, with no call to await it) is not: a
component lists the types such calls reach (`reaches` in
`scripts/cards.ts`), or Golem denies them. `npm run cards` prints the
cards for `golem.yaml`; `test.sh` fails if they are stale. Verified on a
local server: with the cards, every check passes; with the meter's
function grant removed, Golem denies its call to the worker (`Denied` in
the agent's oplog). Helper agents keep Golem's default card. That
includes `ShemFunction`, which runs function implementations: model calls
and tools do their I/O there, so restricting it is the application's
call (a card per worker, in `golem.yaml`), not one Shem can derive.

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
passes the wire to the agent so named (`other-component-key`). Its
`otick` streams: the main component's router answers it as NDJSON, as it
does its own (`other-component-stream`), and answers 404 for an actor
type no component hosts (`unknown-actor-type`). A component names the
definitions of actor types other components host in `host`'s `remote`
(`main.ts` lists `relay`, `poker` and `otick`): its router serves them
as `Http.handler` serves the definitions it is given, checking method,
argument and key (an actor type a component neither hosts nor lists is
404 there, as one `Http.handler` is not given), and its function
implementations resolve them. A
multi-component Golem app keeps one source directory and `tsconfig.json`
per component and shares the root `package.json`.

## Functions

Each function call runs in its own `ShemFunction` worker agent (Effects and
streaming functions alike, through Shem's `executeCall`), so its `functions`
Layer is built per call: keep state in actors or Golem services, not in a
function's Layer. It may need Golem's host services and Shem's provider
(`ShemProvider.remote` over it), and its build may fail, as Cloudflare's
and Cluster's may: a call whose Layer fails runs nothing, and ends
interrupted, the failure logged. Through a helper generic over the whole actor
list (`<As extends ReadonlyArray<AnyActorImpl>>`) `host`'s checks read
nothing (TypeScript reads the list's requirements through its constraint): call
`host` with the list itself (Cloudflare's and Cluster's refuse such a
helper outright). A harness runs here: its model steps are streaming
function calls (the `harness` check). A harness with a workspace uses
`Workspace.files`, whose files are the workspace agent's state (no shell
runs in a component): the `scribe` and `workspace` checks.

What a caller sends a running function (its `receives`) goes to a
`ShemFunctionInput` agent per call (`push`, `cancel`, `read`): the worker
polls it every 50 ms for new elements and for interruption, since an agent
cannot be called while it is busy (the `receives` check).

A function implementation running in a worker uses the whole client API,
as on every other provider (ticket 17), through a provider of the
worker's own. A call sends its invocation with a Golem promise the
worker makes as its reply-to, which the actor (or a called function's
worker) completes at the end; a stream's elements are read from the
call's inbox as they come, and what the caller sends goes to the actor
as wires, or to a function call's input agent, as interruption does. A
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

A function's `triggerAt` (`Fn.client(F).triggerAt`) made there becomes a
Golem scheduled invocation of a new
`ShemFunction` agent (`run`), kept by Golem until it has ended, as memory
and SQLite keep it in their store (ticket 14). That worker builds the
same Layer and runs the implementation the caller saw (its place among
those built, so one built only inside another implementation's Layer, or
intercepted, runs as the caller saw it), with the caller's idempotency
key; a failure is logged. `scripts/trigger-at.mjs` checks it
(`trigger-at-kept`: it runs once, with its key, at its time, after its
caller's agent was deleted; `trigger-at-crash`: a run whose worker
crashes is carried on to its end). Before, it ran in the caller's agent,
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

Deploy with `scripts/deploy.mjs`, not with `golem deploy` alone: no
caller's request waits for a load after it (one can wait while the
server compiles or loads, see below). It runs
`golem deploy` (its arguments passed on) and then:

1. The moment the environment's current deployment changes, it switches
   it back to the one before, through Golem's REST API
   (`PUT /v1/envs/{env}/current-deployment`, Golem's rollback). That
   loads nothing and takes milliseconds.
2. While the earlier deployment serves traffic, it loads each changed
   component's new revision: it makes a throwaway agent of the
   component's Shem mover (a durable agent type each Shem host has, with
   nothing in its constructor) on the earlier revision, updates it to
   the new one (`golem agent update ... automatic <revision>`), which
   loads the new code, waits until it is there (at most ten minutes),
   and deletes it.
3. It switches forward to the new deployment, which loads nothing.
4. It invokes `revision` on a new phantom of each component's
   `ShemReaper` and returns once each answers with the deployed
   revision (an earlier provider's reaper, which has no `revision`, is
   invoked with `reap` of no agents, which deletes only itself).

A request that comes in the window between the deploy's switch and the
switch back can still wait for the load; the script prints the window
(2 to 4 ms measured, by polling the environment every 5 ms). A component
without a mover on both revisions (an earlier provider's), a first
deploy, or no access to the REST API (`SHEM_GOLEM_API_URL` and
`SHEM_GOLEM_API_TOKEN`, by default the local server's) loads at step 4
instead, after traffic has switched to it, as `golem deploy` alone
would.

Once it has switched back, every way out of the script switches
forward first and deletes the throwaway mover: a failure (each REST call
is bounded to 30 s, each `golem` command to 5 minutes, the deploy and
the loads to ten minutes) and SIGINT, SIGTERM or SIGHUP, which it
handles between steps (a `golem` command running then gets the signal
too, or runs to its bound). It tries the switch three times; if Golem's
REST API still refuses it, it prints the `golem deploy --revision`
command that switches forward and exits non-zero. SIGKILL cannot be
handled, so a script killed so leaves the earlier deployment current.
`deploy-fails-forward` (the REST API, behind a proxy, refusing the
deployment's agent types after the switch back), `deploy-rest-bounded`
(that call never answered) and `deploy-signal-forward` (SIGTERM while a
mover loads a revision) check it: each leaves the new deployment
current and no mover behind. Before, the first two left the earlier
deployment current (the second waited for ever), and the third left
the mover.

`deploy-answers-by-its-end` checks it: one request every 200 ms
through the router, from before the deploy to its end, to one of eight
actors of one component or the other (made before the deploy, so moved
to the new revision after it, as a user's agents are), each answered,
and none later than 5 s after the script returns. On a freshly started
server, in four full test runs, 37 to 49 requests came during each 7.4 s
to 9.7 s deploy, and all answered; the longest took 2.5 s, 2.8 s, 2.9 s
and 6.3 s, the slowest while the server compiled the upload.

Golem itself holds requests during a deploy on a server that has run
for hours (its executor's component cache full: 32 compiled revisions
by default, kept until idle for 12 hours, two a deploy of this app).
While the server compiles an uploaded revision or loads one into the
executor, agent creation can stall: `create_worker` calls wait until
that compile or load ends. Every request through the router creates an
agent (the router is an ephemeral one), so every request in that time
can wait, to either component, though the earlier deployment serves it
and its actor is loaded. Measured on 2026-12-12, on a server that had run
for about five hours (68 to 76 revisions of each component), in nine
deploys of about 200 requests each, 36 s to 39 s long:

- each deploy did the same work: the upload's compile (main 1.0 s to
  1.6 s, the other component 4.2 s to 16.6 s, both started by
  `golem deploy`'s upload), then the main component's load by its mover
  (15.8 s to 21.3 s), then the other's (9.7 s to 15.9 s);
- the server's log shows only `create_worker` slow (up to 16 s; agent
  invocations, metadata reads and deletions all under 3 s), and the slow
  calls ended together, within 0.1 s after the other component's compile
  ended, or in the second before the script saw a mover's load done (it
  looks once a second);
- in six deploys the longest request took 3.2 s to 11.9 s; in three,
  18.7 s, 31.1 s (a request held through a compile and a load) and
  22.4 s, with 22 to 35 requests over 15 s each. Their compiles took
  14.9 s to 15.1 s; three that held nothing over 11.0 s had compiles of
  16.4 s to 16.6 s, and the three with compiles of 4.2 s to 5.8 s held
  nothing over 12 s, so how long a request waits is not the compile's
  length alone. Requests sent right after the switch back waited for the
  compile, as did those during a load;
- all 1,811 requests answered 200, and the last answer of each deploy
  came 1.3 s to 3.1 s after the script returned (1.2 s to 4.3 s over
  six more deploys in full test runs). A request sent in the deploy's
  last moments takes the server's usual time (up to 2.7 s here before
  any upload) and its actor's move to the new revision.

What makes compiling and loading slow, and creation wait for it, is
inside the server. On macOS, Wasmtime registers and unregisters each
compiled function's unwind information with the system unwinder, one
call each, under one process-wide lock. Samples of the server (macOS's
`sample`, taken during held requests) show its runtime's threads waiting
for that lock (`__psynch_rw_wrlock` under `__register_frame` and
`__deregister_frame`): the compile service publishing and dropping
compiled code, and the executor dropping the revision its component
cache evicts, least recently used, when a load overfills it (Golem
1.6.1's source: the eviction runs in the lookup that inserted the new
revision). Which lock or queue the stalled `create_worker` calls wait in
is not visible (an awaiting task leaves no stack to sample); the timing
ties them to these compiles and loads. The cost grows with the code
loaded: the other component's compile took 1.0 s to 1.3 s for its first
five revisions, and 4.2 s to 24.4 s (15 s typically) from revision 16,
by when the cache of 32 was full. Nothing in a deploy avoids it: waiting
for the compile to end before loading (tried in four deploys) did not,
as the upload's compile held requests by itself for 22 s in one;
throttling cannot split one compile or load; and the upload's compile is
`golem deploy`'s own. A freshly started server held requests for at most
the 6.3 s above; a larger cache (`component_cache.max_capacity` in the
executor's configuration) is untried. So `deploy-answers-by-its-end`
asserts what the script promises: every request answered, none waiting
for a load after the deploy.

Existing agents are not held. In four more deploys (2026-12-12), four
loops invoked `exists` on two existing durable actors through Golem's
REST API (`golem agent invoke`, which creates no agent) alongside the
router's stream. Of the 3,056 invocations, all answered within 0.44 s,
including the 903 made while a router request was held for 5 s to
25.7 s. So only a router path that creates no agent could avoid the
hold, and Golem 1.6.1's HTTP gateway allows none that keeps the router's
guarantees:

- An HTTP mount reaches a durable agent only through identity fields in
  its path (`Http.mount("/x/{id}")`); otherwise it makes a new instance
  per request (ephemeral, or `phantomAgent`). A pool of durable routers
  would put a slot in every URL, chosen by the client.
- A durable agent runs one invocation at a time. A router keyed by
  actor and key would queue a second request behind the first until it
  ends, past the 60 s cut-off that the router's 503 now beats. A router
  keyed by function would queue every call to that function.
- Routing straight to the actor agents would skip what the router does
  before and around a call: the Trigger-At check first, the move of an
  agent on an earlier revision, the 503 within 60 s, and the watch on a
  caller that goes away.
- A request to an actor not yet made creates its agent anyway, and is
  held as before.

So the router stays ephemeral, and the hold stays Golem's.

A request held for the load
waits 30 s to minutes: with the script before this one (which loaded the
code only after `golem deploy` had switched traffic), 171 of 178
requests waited 38 to 40 s, on a server with many revisions loaded (a
new actor for each request then; on a full test run that made about
1,300 agents, which filled the executor's memory: see Behaviour worth
knowing). `deploy-loads` checks that the first requests after it answer
within Golem's 60 s.

The load is what held requests, before any of Shem's code runs.
Observed on Golem 1.6.1 on macOS, the local server:

- `golem deploy` switches traffic to the new revisions at once; the
  first agent of a revision (the router's own, for a request through it)
  is created only once the executor has loaded that revision's code. The
  server's log shows the executor's `create_worker` taking 30 to 80 s
  (once 108 s), and requests waiting that long (167 s once, under load),
  then answered 200: Golem's 60 s cut-off does not end them. Loading the
  main component's new revision has taken 3 s to 138 s (97 s to 138 s in
  four full test runs) on a server that had taken about 150 deployments
  of this application, and 0.5 s to 5.5 s on a freshly started one.
- A stack sample of the server during such a wait (`sample`) shows why:
  the load (`Engine::load_code`, `CodeMemory::publish`) waits in
  libunwind's `__register_frame` for its lock, held by another thread
  unloading code (`CodeMemory::drop` in `__deregister_frame`): the
  compilation service dropping the copy it compiled and uploaded, or the
  executor dropping a revision from its cache. That unloading takes tens
  of seconds while the server holds many revisions' code (each about
  90 MB compiled); compiling itself takes about a second
  (`compilation_time_ms`).
- `golem deploy` has no option to stage a deployment without making it
  current, which would close the window. Invoking an agent through the
  REST API with a `deploymentRevision` does not reach that deployment's
  code either: it checks the call against that deployment's agent types,
  but the agent runs the current one's revision. Updating an agent to a
  named revision does reach it, which step 2 relies on.

Users can hit this, not only a test server. The time grows with the
code the executor holds loaded, and that is bounded only by its cache:
up to 32 revisions, each kept until idle for 12 hours. A server deployed
to a dozen or more times within half a day, as in active development or
frequent releases, holds that much. On a freshly started server the
loads took 0.5 s to 5.5 s.

Switching to a deployment whose code is still loaded
(`golem deploy --revision N`, or the REST call above) loads nothing: it
took about 40 ms, and the next request through the router answered in
about 2 s. `test.sh` also relies on it to put an old router's call in
flight while the current code is already loaded
(`old-router-end-after-move`).

The script loads each revision in the executor that serves its mover: on
a server with several executors, an agent placed on another may still
load the code at its first request. Whether the unloading is as slow on
Linux, whose unwinder registers frames differently, is not established.

## Test

```sh
golem server run --clean -Y   # in another terminal
npm test                      # build, deploy, and check each mapping (test.sh)
npm run properties            # generated timer properties on the server
```

`test.sh` needs the other packages' dependencies installed
(`../shem-cloudflare` for the `esbuild` the cards
script uses). It forces a full build (the copied Shem changes without the
components' sources changing). Start the server with `--clean` after
changing the application: an agent keeps the component revision it was
created at, so a singleton (`arg:`) from an earlier run would keep
running old code. Agents keyed by the run (counters, relays, harness
sessions) are fresh every run.

Each run deletes the agents it made (`run-agents-deleted`;
`scripts/run-agents.mjs`, which `npm run properties` uses too). It notes
this app's agents before the run and deletes, by name through the REST
API, each one there afterwards that was not, looking again until none is
left. It finds them without listing them through Golem: the local
server keeps one oplog database per durable agent in its data
directory, keyed by the agent's full id. A look that cannot see them
fails rather than finding nothing: both components must resolve,
`sqlite3` must run, the data directory (`SHEM_GOLEM_DATA`) must have a
`kv-store`, and each database still there must read (one in WAL mode
that the server has closed has no `-wal` file, and a read-only
connection cannot make the `-shm` file it needs, so it is read as
immutable: everything is in the database file; the first strict sweep
found such a database, which the earlier one skipped). The sweep fails
unless its first look finds agents the run made, among them those
`test.sh` names as made and left by the run (a counter of this
component and a relay of the other); before, a wrong data directory, no
`sqlite3` or a changed layout read as "deleted: 0; left: 0" and passed.
On an early exit `test.sh` sweeps too, prints the outcome, and fails
the run if the sweep fails (before, that outcome was discarded). Golem
keeps every agent, and an idle one in memory for 8 hours, so runs that
left theirs filled the server's memory (see Behaviour worth knowing). A
full run makes about 143 agents (121 actors and 19 receipt records,
among others); after it, none of them is left.
`scripts/server-stats.mjs` prints the server's resident memory and its
agents by type, counted the same way.

```sh
golem agent invoke -L 'ShemCall("c1")' \
  invoke counter 'arg:{"start":5}' next ''
# "{\"_tag\":\"Success\",\"value\":6}"
golem agent invoke -L 'ShemCall("c2")' \
  stream ticker 'arg:' count '{"to":3}'
# one line per element as it arrives, then the exit
```

## Calls from outside, over HTTP

`host({ ..., http: "/shem" })` adds the `ShemHttp` router, serving
Shem's `Http.handler` routes (`POST /shem/<actor>/<key>/<method>`). A
literal mount path is checked when compiled, as Golem's `Http.mount`
checks it, without `{variable}` segments, which a router cannot mount; a
`string` path (as a helper over paths takes) is checked when the
component loads. This
app deploys it at `localhost:9006` (`httpApi` in `golem.yaml`). Effect
code anywhere then calls these actors with Shem's client API through
`Http.provider("http://localhost:9006/shem")`; the `http-client` check
runs `scripts/http-client.mjs` against it.

The router sends each invocation itself, as `Http.handler` does
(`scripts/router-checks.mjs`, run by `test.sh`):

- An `Idempotency-Key` header becomes the invocation's key (`router-key`).
- Its elements and its end go to a `ShemInbox` agent the router polls
  (every 25 ms while they arrive, backing off to 250 ms), written as
  NDJSON lines as they come (`router-stream-live`,
  `router-stream-live-ndjson`). Golem does not pass a durable agent's
  stream to a router, but the router itself streams both ways (probed).
  No actor completes the router's Golem promise: its agent is ephemeral,
  a caller that goes away ends its invocation, and Golem's
  `complete_promise` on a promise it owned then never returns, so an
  actor answering such a call hung for good. The end goes to the inbox
  by a fire-and-forget trigger instead
  (`router-caller-gone-then-end`: a call left at 0.7 s that ends
  at 2 s, then a new call answered promptly; ticket 26). The reply-to
  still carries a promise, which the router also awaits, for an actor
  agent made by an earlier revision (Golem keeps an agent on the
  revision it was made with).
- The router moves an actor's agent made by an earlier revision to the
  current one before addressing it, and answers 503 if it cannot: a
  request is never sent to an agent left on an earlier revision, of this
  component or of another. Such an agent completes a router's promise
  and hung once that request's caller had gone (from before ticket 26),
  and left a receipt interrupted by its attach without an end (from
  before ticket 20). This is decision 409's backstop; a deploy step that
  moves every agent is ticket 13's. The router asks the agent's
  `ShemMover`, a durable helper (one per agent): Golem runs its
  invocations one at a time, so concurrent requests wait for one move,
  and a router whose caller goes mid-move leaves the move to finish.
  Every request gets its answer, 200 after a move or 503, within Golem's
  60 s, however many come at once:
  - a router has 40 s from when its request began for all of it:
    reading another component's revision (below) and the move. The move
    ends by then: each REST call is bounded to 10 s and to the time
    left, its steps end 5 s before the deadline, and resuming an agent
    it interrupted is its last call, made by the deadline (an awaited
    call raced against a timeout traps a Golem router, so the bound is
    the mover's);
  - a request that asked while an earlier move was under way learns that
    move's outcome when its turn comes, instead of making the move again,
    so each waits at most for the move under way when it asked; one that
    asks after a failed move ended makes a move of its own;
  - a mover is deleted only by itself, in its own `retire` invocation
    (scheduled two seconds after each move, so run between moves, never
    during one), and only if no move came since, none is queued and it
    has no resume left to make (below). A request queued to a mover in
    the instant it is deleted is lost with it, or Golem refuses it while
    the deletion goes on ("Worker is being deleted"): its router asks a
    new mover again, a second apart, at most three more times, while at
    least 5 s of its time is left. A `retire` that Golem's REST API
    refuses is tried again, five times in all (2 s, 4 s, ... apart), and
    then logged; the mover then stays. `movers-deleted` checks that
    every mover the old-agent checks used has deleted itself before the
    run's final sweep.

  Through the REST API (`cleanup`), each step checked, the mover:
  - updates an idle agent by snapshot (`manual`: the earlier revision
    saves its state, this one loads it). An automatic update of such an
    agent made under the earlier cards was refused its snapshot
    (`permission-denied`, observed on Golem 1.6.1; likely, not confirmed
    in Golem's source, because that card has no self-view, which
    restoring with `Snapshot.ref` needs), and then replayed the whole
    history, which diverged on the new code;
  - interrupts a running (or retrying, suspended or interrupted) agent,
    and reads the end of its oplog, page by page back from its last entry
    (100 entries a page, at most 20 pages), to the last entry of its
    history (outside regions a `Revert` dropped or a `Jump` skipped, whose
    entries come after their regions, and not a control entry such as an
    interruption, a pending invocation, an error or a log). The agent is
    stuck when that entry is the `Start` of a `complete_promise`, closed
    by neither an `End` nor a `Cancelled`. A failed agent is read the same
    way, not interrupted: a hung agent that is resumed (an invocation sent
    to an interrupted agent resumes it) calls `complete_promise` again,
    which then errs, and Golem gives up on it. The mover checks that the
    oplog has not grown since it was read (its last index, and only the
    entries after it, which may be only invocations queued to it), reverts
    the agent to just before that start, checks that the revert dropped
    only those entries, interrupts it again (a revert resumes it), asks for
    an automatic update unless one is pending, and resumes it. The revert
    drops only the stuck call's start and control entries; an invocation
    queued to the agent in the dropped region stays queued and runs after
    the update (`old-agent-queued-invocation-kept`). Golem then loads the
    agent's snapshot (observed: the update is recorded as
    snapshot-assisted, which `old-agent-hung-recovers` checks; why this
    automatic update loads it and an idle agent's does not is not
    established) and replays the stuck invocation's history after it on
    the new code, which must make the same host calls as the old up to
    that `complete_promise` (`deliver`'s clock reads), and the invocation
    goes on on the new code, which sends its end to the inbox. One with a
    `Revert` or `Jump` after that start is not reverted (reverting it
    would undo them);
  - resumes a running agent that is not stuck, and asks for its update by
    snapshot only once it is idle, so no update is left pending behind a
    call that never ends (Golem queues an update by snapshot as an
    invocation, and refuses one to an agent hung in a host call: 500);
  - waits for the update's outcome until 5 s before the request's 40 s
    are up; any failure ends the move with its reason, and the router
    answers 503 with it;
  - resumes an agent it interrupted before the move ends, whatever the
    outcome, as its last REST call, by the deadline. If that call fails,
    the mover tries again by a scheduled invocation of its own
    (`resume`, five times in all, 2 s, 4 s, ... apart), which resumes
    the agent if it is still interrupted, and logs if it could not; the
    agent's next move resumes it too (`old-agent-resume-retried`: a
    hung agent the move interrupts and cannot move, the REST API
    refusing the first two resumes, is resumed 2 s later; before, the
    one resume's failure was ignored and the agent stayed interrupted.
    An agent that is reverted and updated is resumed by Golem's update
    itself, so a refused resume leaves nothing interrupted then).

  The revert is checked, then made. Golem's revert takes the index to
  keep (`RevertToOplogIndex`) or a count of invocations
  (`RevertLastInvocations`), never the index it expects to be last
  (golem:api's `revert-agent-target`, and its REST API alike), so the
  check and the revert cannot be one step. Nothing from Shem comes
  between them (only an agent's mover interrupts, resumes, reverts or
  updates it, one move at a time), and nothing from the agent, which is
  interrupted; what can come is an invocation queued to it, which the
  revert keeps, or an operator acting on the agent through Golem. If the
  revert then shows it dropped anything else, the move fails saying so,
  logs it, and leaves the agent to its operator.

  Without `cleanup`, an idle agent is updated by snapshot through Golem's
  host API (asked for once by its mover, when the agent is idle), and a
  running one is not interrupted: its request waits for it to be idle
  within its 40 s, else is answered 503. For an actor type of another
  component, the router reads that component's current revision (what a
  new agent of it runs: its revision in the environment's current
  deployment) within the same 40 s. With `cleanup` it reads it through
  the REST API: the component's environment, that environment's current
  deployment, and the component's revision in it, three calls each
  bounded to 10 s and to the time left, making no agent
  (`other-component-no-helper-agents` counts the server's fresh
  ephemeral invocations: a request to another component's actor makes
  as many as one to this component's; before, it invoked a new phantom
  of that component's `ShemReaper`, outside the 40 s and unbounded, and
  had another reaper delete it). Without `cleanup`, or if those calls
  fail, it triggers `revision` on a new phantom of that component's
  reaper (Golem's host API gives no component's revision otherwise) and
  reads the revision that agent was made on from its metadata, every
  250 ms until the deadline; that agent deletes itself with `cleanup`
  and stays without it, as every helper does. An agent whose component's
  revision cannot be read by the deadline is answered 503, not sent the
  request. The first request to an old agent after a
  deploy waits for the move (a few seconds; on a revision Golem has not
  yet started, up to about 50 s observed, which is then answered 503
  while the update goes on; after `golem deploy` alone, Golem has held
  the first request up to about 80 s before any router got it, the
  agent's own move taking 16 ms: the load of the new code, which
  `npm run deploy` makes before traffic reaches it, see
  [Deploy](#deploy)) and
  interrupts a running
  invocation. A router an
  earlier revision began (it awaits its promise) still hears its call's
  end after the actor is moved: the new code hands it to the inbox and
  has a `ShemSettler` complete the promise (`settle`), only while that
  router's agent is running or suspended, so an actor never waits in
  `complete_promise`. The router can still end between that check and
  the completion, and Golem has no completion conditional on its owner,
  so before it completes, the settler has a reaper look at it (`watch`)
  every 10 s. The reaper deletes it once it is done (idle, failed or
  exited), or once that router is neither running nor suspended (a
  completion under way then never returns), and never while it is busy
  and the router still waits; after 60 looks (ten minutes) it deletes
  it all the same, and logs that. A settler whose router has already
  ended completes nothing and has itself deleted two seconds later.
  This needs `cleanup`: without it nothing deletes a settler, which
  stays, as every helper agent does, and one left waiting in
  `complete_promise` waits there, holding up nothing (actors trigger
  it, nothing awaits it). `settler-watch-hung-deleted` has `watch` look
  at an agent of the earlier revision left in `complete_promise` by a
  router that ended, which it deletes at once; `settler-watch-busy-kept`
  at a function's worker in the middle of a 9 s call for a router that
  waits, which it leaves, the call ending with every element. Before,
  the settler was deleted ten seconds after it started, done or not, and
  the race was built with a pause the provider read from a test-only
  variable. The settler is durable, one per promise (its id the
  promise's hash), so not a phantom (an ephemeral agent always is): Golem
  matches a card's type pattern (`ShemSettler(*)`) only to a name that
  ends with the constructor's arguments, never a phantom's `…()[uuid]`
  (golem-common's `AgentOwnerLeafPattern`; a trigger to a phantom was
  denied). An earlier revision's caller addresses are read as
  theirs: an inbox `http-` (a router's) gets its end by the inbox, an
  `rc-` (a record's keeper) its interrupted end.
  `scripts/old-agents.mjs` checks it: `test.sh` deploys the provider from
  before tickets 20 and 26 (`scripts/old-revision/shem-golem.ts`, with its
  cards), makes agents on it, builds and deploys the current code, rolls
  traffic back to the old deployment, starts a 50 s call through the old
  router, waits until that call's invocation is in its actor's oplog
  (`long-seen`, at most 60 s), rolls forward, and moves that call's actor
  at once; at the end it checks that a hung agent, interrupted and sent an
  invocation (so it failed), answers after one revert and one update,
  snapshot-assisted (`old-agent-hung-recovers`), and runs that invocation
  after the revert (`old-agent-queued-invocation-kept`), that a call left
  by its caller no longer hangs an idle one, which one update by
  snapshot moved (`old-agent-caller-gone-then-end`), that a re-attached
  receipt ends interrupted (`old-receipt-reattach-interrupted`), that
  another component's agent is moved (`old-agent-other-component`), that
  twelve requests to a hung agent (four at once, eight more every
  250 ms) all answer after one revert and one update, none failed
  (`old-agent-concurrent-move`), that an agent a dead router left
  interrupted, then a request whose caller goes mid-move, leave it moved
  and idle (`old-agent-router-gone-mid-move`), that fifty requests to an
  agent that cannot be moved (forty at once, ten more over 35 s), its
  mover's REST API answering each call 8 s late, are all answered 503
  within 60 s (`old-agent-unmovable-503`; before decision 412's fix,
  eight such requests waited for each other's moves and for movers
  deleted under them, up to 66 s), and fifty to another component's such
  agent, its mover's REST API answering past the 10 s bound
  (`old-agent-other-component-unmovable-503`), that requests just after
  a failed move, and one during the next move, hear that move's own
  outcome, not a mover's deletion, and that those moves asked no update
  of the agent, which can be neither reverted nor made idle
  (`old-agent-move-after-failed-move`, its mover made anew once the
  earlier one has deleted itself, so no move is under way), that an
  agent a move interrupted, whose resumes the REST API refused (the
  move's, and its last call's), is resumed by its mover
  (`old-agent-resume-retried`),
  that the old router's call ends after its actor was moved
  (`old-router-end-after-move`: the call's invocation came from the old
  router, whose reply-to has no `endTo` as the current router's has, the
  update came after it began and before its timer's end, the old router
  answered, and the call's settler is deleted), that `watch` deletes an
  agent left in `complete_promise` and leaves a busy one whose router
  waits (`settler-watch-hung-deleted`, `settler-watch-busy-kept`), that a
  REST call to an API that never answers ends within its 10 s bound in
  Golem's JavaScript runtime (`rest-call-bounded`: a mover whose own
  `SHEM_GOLEM_API_URL` is a port that accepts and never answers), and
  that every mover used has deleted itself (`movers-deleted`, and the
  slow-API checks' own movers once their API answers again).
- A caller that goes away interrupts the invocation: a dropped stream at
  once; a request awaiting its answer ends the router's invocation
  without a finalizer, so each poll tells the inbox the caller is there,
  and after three seconds without one the inbox interrupts the invocation
  (`router-interrupt`, `router-interrupt-stream`).
- A method that receives takes an NDJSON body read as it arrives: a first
  line `{"argument": ...}` (left out for none), then `{"element": ...}`
  lines, sent to the invocation in order (`router-receives`, which sends
  each element only after the previous one's answer). It answers NDJSON,
  as `Http.handler` does, a method that only receives too.
- `POST /shem/<actor>` creates an actor (a `create:` key; its agent starts
  it from its first wire) and answers `{"key": ...}`.
- `POST /shem/<actor>/<key>/<method>/receipts` submits a call: its record
  is the call's `ShemInbox`, made first and kept (never deleted, as memory
  keeps a receipt's record), and a `ShemCall` agent (`open`, then `keep`)
  awaits its end, a promise of its own, and hands it to the record. It
  answers 202 with the receipt once the record and the invocation are in.
- `POST .../receipts/<handle>` re-attaches: it polls the record for the
  elements and the end, answered as the call is, as often as asked (a
  method that receives takes element lines). A handle never submitted, or
  another method's, ends interrupted. Each poll says the caller is there,
  and a re-attached caller that goes away interrupts the invocation, as on
  memory. `scripts/http-receipts.mjs` checks all of it by hand and through
  `Http.provider`, as `code/shem/test/http-receipts.ts` checks
  `Http.handler` (`router-hr1-routes`, `router-hr2-provider`,
  `router-receipt-interrupt`; ticket 15). An interrupted attach ends the
  invocation interrupted, and its record keeps that end: the actor's
  agent, given a caller's end of an invocation it still serves whose
  caller is a record's keeper (`ActorHost.callerOf`), completes the
  keeper's promise interrupted, so the keeper hands the end over and
  every later attach ends at once (`router-receipt-reattach-interrupted`,
  twice; ticket 20: the record never got an end, and a later attach
  waited for ever).
- `POST /shem/fn/<name>` calls a function the component serves (its
  `functions`, at the Layer's top), in a `ShemFunction` worker agent as an
  actor's call of it runs, answered as `Http.handler` answers (ticket 18):
  JSON, or NDJSON for one that streams or receives (its body NDJSON then);
  a name it does not serve is 404, an argument its Schema refuses 400; the
  caller's idempotency key is the call's; a caller that goes away
  interrupts it, through the call's input agent (`router-fn-routes`,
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
  `triggerAt` is kept, a scheduled `run` of a new `ShemFunction` through
  the implementation the component serves (ticket 21); an actor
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
  its time; `router-fn-trigger-at-routes` and
  `router-actor-trigger-at-routes`, the refusals and respond-async
  alone; `router-trigger-at-protocol`, the 202's headers, the strict
  times and the order of checks, also on `/nosuch`, a receipts route, an
  over-long path and a creation). Before, the router read neither header:
  it ran each call at once and answered at its end; then it took any time
  `new Date` reads, sent no `Preference-Applied`, and answered 404 for an
  unknown method with `Trigger-At: soon`, and then for `/nosuch`, a
  receipts route or an over-long path with it.

## Deleting helper agents

Each call makes Golem agents: a `ShemCall` waiter, a `ShemInbox`, a
function call's `ShemFunction` and `ShemFunctionInput`, and each router
request's own ephemeral agent (`ShemHttp()[phantom]`: Golem keeps an
ephemeral agent's record too). A submitted call's `ShemInbox` is its
receipt's record and stays, for good: a receipt re-attaches any number
of times, and nothing says when it no longer will (one full test run
leaves 19, its submitted calls'; each is a whole Golem agent, kept in
memory up to 8 hours once used); its keeper `ShemCall` deletes itself once it
has handed the end over. Golem has no host call that deletes an
agent, so `host({ ..., cleanup })` deletes them through Golem's REST API
(`DELETE /v1/components/{id}/workers/{agent}`), given its URL and a token;
`cleanupFromEnv` reads `SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN`,
which this app's `golem.yaml` sets per component to the local server and
its well-known local admin token (public; elsewhere, a token from a
secret). An ephemeral `ShemReaper` agent does each deletion two seconds
after the call ends, once the helper's last invocation has returned, then
deletes itself. The worker has itself and its input agent deleted once it
has answered; the waiter, itself and its inbox; the router, its own agent
(when its request's scope closes) and its inbox (when it has the end; its
caller gone, once the invocation is interrupted). A `ShemMover` deletes
itself (`retire`) once it has had no move for two seconds, none is
queued and it has no resume left to make (five tries, then logged); a
`ShemSettler` is deleted once it is done, or once the router whose
promise it completes has ended, even left waiting in
`complete_promise` (a reaper's `watch`, every 10 s). A reaper asked
for its component's revision (`revision`: by a router without
`cleanup`, and by `npm run deploy`) is deleted once it has answered. The
`helpers-deleted` check (`scripts/helpers-gone.mjs`) asks the REST API
for each.

Golem makes an agent to address any id, so a lookup (`exists`) or a wire
to an id never created made an empty actor agent, which stayed; on
every other provider such a lookup stores nothing. An actor agent that
holds no actor (a created id never created, or a key spelled otherwise
than its definition spells it, whose wires go on to the agent that is)
now has itself deleted the same way (ticket 24). A created id's creation
is the first wire sent to its fresh key, before the id is given to
anyone, so no creation can come after. Each actor agent's permission
card lets it invoke the reaper. The `never-created-leaves-nothing`
check asks the REST API for the agents of the ids the other checks
looked up or called (through a waiter, the router, a function's worker,
and another component's actor type).

## Behaviour worth knowing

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
  it never runs again. Golem recovers a crashed or interrupted agent by
  replaying its oplog, so a call's worker goes on from where it was, what
  it had done (each element sent, each poll of its input, each sleep)
  replayed, not done again. `scripts/rerun-once.mjs` (in `test.sh`) cuts
  off mid-stream a streaming call through the router (`paced`), one that
  receives (`pacedin`, its input sent a number at a time), and one an actor
  forwards (`pacer.relay`), crashing its worker or the actor's agent
  (`golem agent simulate-crash`), or interrupting and resuming the
  worker; each caller hears each element once, in order, then the one
  end. The script reads the worker's oplog through the REST API when the
  end arrives (the worker is deleted two seconds after it answers): it holds one
  method invocation (`run`), which started before the cut began and
  finished after it was made (the entries' timestamps; the server runs on
  the same machine), so the cut landed mid-call and the call ran once;
  an interruption is in the interrupted worker's oplog inside that
  invocation (`Interrupted`, `Resumed`, made during the cut). From the
  stream, at least two elements, a pause apart, were still to come when
  the cut had been made. A simulated crash leaves no entry: the oplog
  is the same as a call's never cut. The actor's agent is idle between
  its turns (`deliver` never blocks), so interrupting it finds nothing
  running and does nothing (no oplog entry, its status Idle); only a
  crash cuts it, and that case is not run with an interruption.
- A wire an actor agent cannot handle is a defect: it is logged and
  dropped, and the agent keeps its state and callers (the `bad-wire`
  check).
- A running function polls its input agent every 50 ms while elements
  arrive, backing off to once a second when none do. Each poll is a
  durable host call in the worker's oplog.
- A stream element that arrives after its stream's end is dropped, as on
  every provider (decision 307): the actor's host no longer holds the
  request, and an outside caller has stopped reading its inbox. Here
  none is known to arrive so: an actor's elements and its end are
  triggers from one agent, sent in its oplog's order and replayed, not
  sent again, after a restart; an outside caller reads its inbox only
  after the end, behind the pushes that preceded it. An element pushed
  to a call's input or inbox agent after the end stays in that agent's
  state, unread; one arriving after the agent is deleted would make it
  again (Golem makes an agent at its first invocation), which is why
  deletions wait until the call's last wires are in.
- Keys from outside are respelled canonically, using the definition for
  actor types hosted here and the key's JSON for types hosted by
  another component.

## Not yet

- Golem's CLI callers (`ShemCall`'s `invoke` and `stream`) are a
  debugging surface, not a client: they cannot pass their own idempotency
  key, interrupt, or send elements, and a bad key or argument is answered
  as `{"error": ...}`, a created id never created as interruption. Shem's
  clients on Golem are Effect code: a function's implementation in its
  worker, and `Http.provider` over the router, which does all of it.
- Two actor types whose agent names are one cannot be hosted by one app.
  Golem compares agent names in kebab-case, a run of capitals one word, so
  `counter` and `Counter`, `my-x` and `myX`, and `abc`, `ABC` and `a-b-c`
  are each one name. `host` refuses them in one component, and refuses an
  actor type whose agent name is a helper agent's (`call`, `function`,
  `inbox`, `function-input`, `reaper`, `mover`, `settler`, `http`;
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
