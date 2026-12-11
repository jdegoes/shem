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

Deploy with `scripts/deploy.mjs`, not with `golem deploy` alone: it
holds no caller's request for the new code's load. It runs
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
   loads the new code, waits until it is there, and deletes it.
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
would. Interrupted after step 1, the script switches forward before it
exits.

`deploy-holds-nothing` checks it: one request every 200 ms through the
router, from before the deploy to its end, to one of eight actors of one
component or the other (made before the deploy, so moved to the new
revision after it, as a user's agents are), each answered within 15 s.
On a freshly started server, in four full test runs, 37 to 49 requests
came during each 7.4 s to 9.7 s deploy, and all answered; the longest
took 2.5 s, 2.8 s, 2.9 s and 6.3 s. The 6.3 s one, and two others over 5
s, came while `golem deploy` uploaded, before any switch: the server
compiles the new code then, and requests to the earlier code slow down
meanwhile, which is why the bound is 15 s. A request held for the load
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
server keeps one oplog database per agent in its data directory, keyed
by the agent's full id. Golem keeps every agent, and an idle one in
memory for 8 hours, so runs that left theirs filled the server's memory
(see Behaviour worth knowing). A full run makes about 143 agents (121
actors and 19 receipt records, among others); after it, none of them is
left. `scripts/server-stats.mjs` prints the server's resident memory and
its agents by type, counted the same way.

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
  - a router gives the move 40 s from when it asks, and the move ends by
    then: each REST call is bounded to 10 s and to the time left (an
    awaited call raced against a timeout traps a Golem router, so the
    bound is the mover's);
  - a request that asked while an earlier move was under way learns that
    move's outcome when its turn comes, instead of making the move again,
    so each waits at most for the move under way when it asked; one that
    asks after a failed move ended makes a move of its own;
  - a mover is deleted only by itself, in its own `retire` invocation
    (scheduled two seconds after each move, so run between moves, never
    during one), and only if no move came since and none is queued. A
    request that reaches a mover being deleted (Golem refuses it: "Worker
    is being deleted") asks a new one, up to three times, while its time
    lasts.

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
  - waits for the update's outcome until the request's 40 s are up; any
    failure ends the move with its reason (an agent it interrupted is
    resumed first), and the router answers 503 with it.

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
  component, the router asks that component's latest revision of a new
  phantom of its `ShemReaper` (`revision`: a new agent runs its
  component's latest revision, and Golem's host API gives no component's
  revision otherwise), or else reads it with one bounded REST GET; an
  agent whose component's revision can be read neither way is answered
  503, not sent the request. The first request to an old agent after a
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
  so the settler's own deletion is scheduled first, ten seconds after it
  starts: a settler left waiting in `complete_promise` is deleted then
  (`settler-hung-deleted` builds that race, with a test-only pause,
  `SHEM_GOLEM_TEST_SETTLE_PAUSE_MS`, between the check and the
  completion). The settler is durable, one per promise (its id the
  promise's hash), so not a phantom (an ephemeral agent always is): Golem
  matches a card's type pattern (`ShemSettler(*)`) only to a name that
  ends with the constructor's arguments, never a phantom's `…()[uuid]`
  (golem-common's `AgentOwnerLeafPattern`; a trigger to a phantom was
  denied). An earlier revision's caller addresses are read as
  theirs: an inbox `http-` (a router's) gets its end by the inbox, an
  `rc-` (a record's keeper) its interrupted end.
  `scripts/old-agents.mjs` checks it: `test.sh` deploys the provider from
  before tickets 20 and 26 (`scripts/old-revision/shem-golem.ts`, with its
  cards), makes agents on it, builds the current code, starts a 50 s call
  through the old router, deploys, and moves that call's actor at once;
  at the end it checks that a hung agent, interrupted and sent an
  invocation (so it failed), answers after one revert and one update,
  snapshot-assisted (`old-agent-hung-recovers`), and runs that invocation
  after the revert (`old-agent-queued-invocation-kept`), that a call left
  by its caller no longer hangs an idle one
  (`old-agent-caller-gone-then-end`), that a re-attached receipt ends
  interrupted (`old-receipt-reattach-interrupted`), that another
  component's agent is moved (`old-agent-other-component`), that twelve
  requests to a hung agent (four at once, eight more every 250 ms) all
  answer after one revert and one update, none failed
  (`old-agent-concurrent-move`), that an agent a dead router left
  interrupted, then a request whose caller goes mid-move, leave it moved
  and idle (`old-agent-router-gone-mid-move`), that eight requests to an
  agent that cannot be moved (four at once, four more over 25 s), its
  mover's REST API answering each call 8 s late, are all answered 503
  within 60 s (`old-agent-unmovable-503`; before, they waited for each
  other's moves and for movers deleted under them, up to 66 s), that
  requests just after a failed move, and one during the next move, hear
  that move's own outcome, not a mover's deletion
  (`old-agent-move-after-failed-move`), that the old router's call ends
  after its actor was moved (`old-router-end-after-move`; tried once
  more, with an old revision deployed again, if the move came after that
  call's end because Golem held the first request), that a settler left
  in `complete_promise` is deleted (`settler-hung-deleted`), and that a
  REST call to an API that never answers ends within its 10 s bound in
  Golem's JavaScript runtime (`rest-call-bounded`: a mover whose own
  `SHEM_GOLEM_API_URL` is a port that accepts and never answers).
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
itself (`retire`) once it has had no move for two seconds and none is
queued; a `ShemSettler` is deleted ten seconds after it starts, even
left waiting in `complete_promise`. A reaper probed for its component's
revision (`revision`) is deleted once it has answered. The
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
  (`golem agent simulate-crash`) or interrupting and resuming it; each
  caller hears each element once, in order, then the one end. A worker's
  oplog shows the interruption inside its one invocation (`Interrupted`,
  `Resumed`), and no second one.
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
