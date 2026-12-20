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
| a timer (`Timer.Sleep`) | a waker's sleep; a scheduled `deliver` backs it |
| a call from outside | a `ShemCall` waiter agent awaiting a Golem promise |
| a streaming method, from outside | `ShemCall.stream`, live |
| a call through the HTTP router | a pool `ShemInbox`, keyed by call, polled |
| a submitted call (its receipt) | a kept `ShemInbox`: its elements and end |
| a function's `triggerAt` | a scheduled `run` of a new `ShemFunction` |
| a timed call through the router | a `ShemTimer` agent; its `fire` scheduled |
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
stops, and sends each request to the router.
Checked by `scripts/cli-local.mjs` (CLI-GL1 to GL5, with stand-ins for
the server, the generator and the deploy), `scripts/cli-init.mjs`
(CLI-INIT-GL4: the standalone component built with `golem build`) and,
on a server, `scripts/cli-local-golem.mjs` (CLI-GLS1 to GLS3 with
`--golem-server`, in the deploy part on its run's server; CLI-GLS4, a
throwaway server, when the script is run alone).

## Permission cards

Each actor agent type runs under a least-privilege card derived from the
whole application (`src/cards.ts`): it may read `GOLEM_AGENT_ID` and its
own metadata (restoring an agent from its snapshot with `Snapshot.ref`
reads both, as the effect-golem README says), invoke
`deliver` on exactly the actor types it requests, creates or is requested
by (and itself, for timers), invoke the function worker only if it calls
functions, push to inboxes only if it streams, finish any inbox, invoke
the reaper (`reap`, for an agent that holds no actor), invoke the waker
(`wake`, which brings a timer's wake-up when it is due), and invoke the
settler (`settle`, to complete an earlier revision's router's promise),
invoke its component's sender's `create` (which has the creator make an
actor's agent: Each agent's environment is its own component's, below),
and read the
variables its component lists (`env` in `scripts/cards.ts`).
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
the main one only. `npm run
cards` prints the cards for `golem.yaml`; `test.sh` fails if they are
stale. Verified on a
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
finishes hangs for good. `scripts/creator-gate.mjs` refuses, from the
source, any use of the creator's client but a trigger and any deletion
in the creator (with mutants of each, each caught only by its own
rule's refusal after a control, as in `scripts/inspection-gate.mjs`;
ticket 114). The sender's card views every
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
actors' agents and inboxes. Every other helper (worker, reaper, mover,
settler, waker, watcher, call keeper, record) is of the component that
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
is made before its call is sent and never deleted. A call so costs no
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
  actor makes for a call (inbox, reaper, waker, settler) run no
  application code. An inbox is made by its reader, of its own
  component, or by a creator (above), and reads only its own
  component's trace (below).
- `GOLEM_AGENT_ID` and `GOLEM_COMPONENT_ID`: Golem sets them for each
  agent.
- The test trace: read by actors (their cards permitting), routers,
  inboxes and function workers. It is named by the component's `scope`
  (`traceVariable`): `SHEM_GOLEM_TRACE` for a host with none,
  `SHEM_GOLEM_TRACE_Other` for `other`. The components of an
  application have different scopes (their helper agent types are named
  by them), so no other component's agent has the variable an agent
  reads, even an inbox made by another component's actor.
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
passes the wire to the agent so named (`other-component-key`). Its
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
answers, behind a router of its own, `ShemOtherHttp` at `/shem-other`.
That router runs without its trace (`SHEM_GOLEM_TRACE_Other`), so
`router-cancel-untraced` checks that a router that is not traced
ignores the test headers. Its `region` reads a variable both components
set (`router-own-environment`, Each agent's environment is its own
component's, above). A multi-component Golem app keeps one source
directory and `tsconfig.json` per component and shares the root
`package.json`.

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
caller's agent was deleted; `trigger-at-crash`: a run whose worker is
interrupted while it waits inside its invocation, and then resumed, is
carried on to its end, the interruption proven on that worker by the
`Interrupted` entry in its own oplog). Before, that check crashed the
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

A deploy also moves the component's Shem agents to the new revision
(ticket 13, decision 409; the guide's Deploys), as its step 5
(`update-agents.mjs`; `scripts/update-agents.mjs` runs it alone):
Golem keeps each agent on the revision it was made with until it is
updated, so without it an actor would run its
old code for ever. It lists each component's agents through Golem's REST
API (`POST /v1/components/{id}/workers/find`, paged): listing is an
admin and local-development API, fit for deploys, the Shem CLI's
inspection and tests, never for a runtime path (decision 502), and
the scripts use REST rather than the `golem agent list` command; and
for each Shem actor agent below the new revision asks for a
manual update (`.../workers/{name}/update`, `mode: "manual"`,
`disableWakeup`), which Golem applies from Shem's snapshot when the agent
next wakes, and for each idle or suspended function worker an automatic
one. A function worker that is running is left: its call finishes on the
code it began with (a platform limit). It waits up to 60 s for the agents
that are awake, names every agent whose update Golem refused or recorded
as failed, with the reason, and every one not yet moved, and the deploy
fails if one was refused or failed. A refused update's agent is read
back first: one already at the new revision, moved between the listing
and the update, is counted as moved, not refused (Golem answered 400
"Worker is already at the target version" so in a handover-prompt run,
2026-12-16, and the deploy failed).

To skip the step, deploy with `npm run deploy -- -L --skip-agent-updates`
(or `SHEM_GOLEM_SKIP_AGENT_UPDATES=1`; `SHEM_GOLEM_KEEP_AGENTS=1`, its
earlier name, still works). The deploy then says "agent updates skipped",
and every Shem agent stays on its revision until something moves it: the
router moves an actor's agent it addresses, so callers through the router
still reach the new code; an actor reached only by other actors, timers
or receipts keeps running its old code. `test.sh`'s old part deploys so,
so that the router's move of an old agent is still checked, and
`scripts/deploys.mjs` checks that the flag skips the step (DG8).

Shem's own helpers (an actor's wakers, and a caller's word that room has
come for what an actor holds) carry the version of Shem's Golem protocol
that sent them (`PROTOCOL` in `src/shem-golem.ts`). An actor refuses a
helper's wire of another protocol, as the Cluster provider refuses a
runner of another protocol: nothing of it is acted on, and the actor
logs the refusal at error level, naming both protocols and the fix (move
every agent to the current revision, which step 5 does). The actor
itself is not failed for it, since a failed invocation would fail its
agent, which did nothing wrong. Its own timers are armed again from its
own state, by helpers of its own protocol, so no work is lost (DG12).

The router never sends a request to an actor's agent left on a revision
earlier than both its component's current deployment's and the
router's own. When the router cannot read the current deployment through
Golem's REST API, it serves only an agent at or past its own revision. It
tries the read again, half a second apart, while 5 s of the request's
40 s are left, and then refuses the request: 503, carrying `Unavailable`
with the reason `NotMoved`, and the call did not run (`ran: false`),
which `Http.provider` reads back. A deploy's own record of its revision
cannot stand in for that read. Shem's deploy, and Golem's rollback, switch
the current deployment through Golem's REST API (step 1 above), so
anything Shem writes would lag or lead the switch. The current deployment
is Golem's alone, and no host call reads it (`move-guard.mjs` checks both
switches; DG13 checks the refusal through `scripts/rest-proxy.mjs`, a
proxy that fails the read).

On the new revision an actor whose snapshot does not decode is not
hosted, its snapshot left as it was: the callers of its open invocations,
and every later call, hear `Unavailable` naming it and why. The router
answers a method the definition no longer has with 404 and
`unavailable` (read back by `Http.provider` as `Unavailable`), and an end
or element that does not decode ends its call `Unavailable`.
`scripts/deploys.mjs` (test.sh's `deploys` part, S12 in a parallel run)
builds and deploys four versions of ticket 13's actors
(`src/deploys-app.ts`, the version in `src/deploys-version.ts`) in turn
with work in flight, and then v1 again.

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
`npm run deploy` (`scripts/deploy.mjs`) is a thin wrapper over it, and
`shem deploy golem` calls it in process; `scripts/deployment.mjs`
(test.sh's) wraps `currentDeployment`. A component whose application
does not start (`hostApp`'s error says `the application did not start`,
which Golem passes on in the error of an agent's creation or
invocation, or of the build) ends the deploy with 3 at once instead of
at the load's bound; if it had switched back, the earlier deployment
stays current and the `golem deploy --revision` that switches forward
is said. Checked without a server by `scripts/deploy-lib.mjs` (setup
part; a stand-in `golem` and REST API) and on a server by
`scripts/cli-deploy-generated.mjs` (CLI-DG4).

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
component's Shem mover (a durable agent type each Shem host has, with
nothing in its constructor), made on the current revision, is updated to
the staged one (`golem agent update ... automatic <revision>`; Golem
updates an agent to a staged revision not yet deployed), which loads its
code. Then the call goes on, and the deployment becomes current with its
code loaded. The script checks that the deployment made current holds
the revisions it loaded, and otherwise falls back to the steps below.
The CLI's own HTTP bounds (60 s for an answer) are lengthened for the
held call to the script's (`GOLEM_HTTP_TIMEOUT`,
`GOLEM_HTTP_READ_TIMEOUT`).

Otherwise (another server's environment, whose CLI calls do not go
through the proxy, or a staged revision that could not be loaded so),
after `golem deploy`:

1. The moment the environment's current deployment changes, it switches
   it back to the one before, through Golem's REST API
   (`PUT /v1/envs/{env}/current-deployment`, Golem's rollback). That
   loads nothing and takes milliseconds.
2. While the earlier deployment serves traffic, it loads each changed
   component's new revision: it makes a throwaway agent of the
   component's Shem mover (a durable agent type each Shem host has, with
   nothing in its constructor) on the earlier revision, through the REST
   API (`POST /v1/components/{id}/workers`), updates it to the new one
   (`POST .../workers/{name}/update`, automatic, to that revision),
   which loads the new code, and waits until it is there (at most ten
   minutes).
3. It switches forward to the new deployment, which loads nothing, and
   then deletes the throwaway movers through the REST API.
4. It invokes `revision` on a new phantom of each component's
   `ShemReaper` and returns once each answers with the deployed
   revision (an earlier provider's reaper, which has no `revision`, is
   invoked with `reap` of no agents, which deletes only itself).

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

So a router now never moves an actor ahead of its component's current
deployment, and only a router of that deployment moves one at all.
Before moving an actor, it reads the environment's current deployment
through the REST API (bounded by the 40 s move budget), and with it the
revision there of the actor's component and of its own. A router whose
own revision is not its component's there (one made on the new
revision while the earlier deployment is current, or one of the earlier
deployment that reads the new one as current) moves nothing, and serves
the actor where it is; so does one that cannot read the deployment, for
an actor of its own component (another component's is answered 503, as
before). `move-guard.mjs` puts a router in each of those two places on
purpose (a request whose body arrives slowly, the environment switched
under it); both cases failed before this guard (the actor was moved to
the newer revision) and pass with it. Once, on 2026-12-13, on a server
of about 220 revisions, `move-guard-old-router-reads-new` failed
before its case was made. The actor it made while the earlier
deployment was current was already on the newer revision (219, not
218) before the router saw it, and it stayed there; the check reported
that as a move. Golem's log shows the cause: Golem made it so, three
seconds after the switch back, looking its component up by id as it
made it, with no update of it logged (`evidence/logged/`). So each case
now puts its actor on the earlier deployment's revision with Golem's
automatic update when Golem made it elsewhere, and prints that it did;
an update Golem refuses, or that does not land in 30 s, fails the case.
In the same run `move-guard-new-router` failed too, on its own
mistake: its actor's key (`run * 10 + 1`) was one of
`watch-held.mjs`'s actors, made earlier in the run on an earlier
revision, so the case did not make it; each case now has a key of its
own and fails if its actor is there before it. Without `cleanup`, the deployment
is not read: an actor of the router's own component is moved to the
router's revision, as before.

That read is on the request's path: for an actor of the router's own
component when the actor is behind the router (its first request after
a deploy), and for every request to another component's actor. Golem's
REST API took 1.1 s to 2.1 s to answer it in a deploy's switch window
(`deploy-check-1797185007851`, `-1797185648574`), and it counts in
Shem's part below. It cannot be replaced by the pool inboxes' revision,
which `npm run deploy` moves forward once a revision is loaded: that
says a revision is loaded, not that it is current, and a router across
a rollback would then move the actor ahead of its deployment, which
`move-guard-new-router` fails. Another component's pool inbox cannot be
named without listing every agent type, which took Golem's registry
2.3 s in a deploy (`deploy-check-1797186833680`).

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

A component without a mover on both revisions (an earlier
provider's), a first
deploy, or no access to the REST API (`SHEM_GOLEM_API_URL` and
`SHEM_GOLEM_API_TOKEN`, by default the local server's) loads at step 4
instead, after traffic has switched to it, as `golem deploy` alone
would.

Every step is bounded: each REST call to 30 s, each `golem` command to
5 minutes, `golem deploy` and each load to ten minutes (the bounds'
measured grounds are next to them in the script). A mover's creation is
part of its load and has the load's bound, not a REST call's, because
Golem holds an agent's creation while it compiles a revision. On
2026-12-13, on the main server after about 150 revisions, Golem held
two movers' creations past 30 s. Bounded as REST calls, they were given
up, the new revisions were loaded only after the switch, and the deploy
failed (`deploy-signal-when-current` failed on it twice).
`deploy-mover-creation-held` (in `deploy-check.mjs`) holds each mover's
creation 35 s in a proxy before it reaches Golem. Bounded as a REST
call, all three creations were given up and the deploy exited 1. With
the load's bound it loaded every new revision before its deployment and
exited 0 (`evidence/deploy/`). After a signal, the creation is still
awaited, but for at most 30 s. The signal checks hold the script to 3 s
after the signal, or after a mover's creation was answered. They take
off the time Golem's server log shows it creating or deleting one of
the deploy's movers. Golem once took 9,914 ms to delete a mover whose
creation its compilation was holding, and the script waits for that
delete so that it leaves no mover behind. The script's own part was
14 ms. SIGINT, SIGTERM and
SIGHUP are acted on at once: the `golem` command running then, `golem
deploy` included, gets SIGTERM, a wait is cut short, and the script
exits 130; a signal while the deployment is held leaves the earlier
deployment current (the held call is refused) and deletes the movers.
A REST call already sent when the signal comes is let finish (each is
bounded), so the script knows its outcome: a mover whose creation was
asked for is deleted once that is answered, and a deployment call
already on its way to Golem is awaited, and the deployment then current
read back. Every exit after a signal or a failure says which deployment
is current and whether its new revisions were loaded before it.
Before, a mover was made with `golem agent new`, which a signal killed
even after its request had reached Golem, leaving the mover made and
unknown to the script; and a signal while the deployment call was on
its way exited saying nothing of which deployment was current.
Once it has switched back, every way out of the script (a
failure, a bound reached, a signal) switches forward first, and only
then deletes the throwaway movers. It tries the switch three times; if
Golem's REST API still refuses it, it prints the `golem deploy
--revision` command that switches forward and exits non-zero. A mover
it cannot delete is named, and left. SIGKILL cannot be handled, so a
script killed so leaves the earlier deployment current.
`scripts/deploy-check.mjs` checks each way out, and that no mover is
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
- `deploy-signal-while-loading`: SIGTERM while a mover loads a staged
  revision: the earlier deployment stays current.
- `deploy-signal-during-deploy`: SIGTERM the moment the script has
  switched back (the load before the deployment refused by a proxy):
  the new deployment current.
- `deploy-signal-when-current`: SIGTERM the moment the deployment,
  loaded, is current: the new deployment current, its movers deleted.
- `deploy-signal-in-golem-deploy`: SIGTERM while `golem deploy` runs,
  before any deployment is current: the script stops it and exits,
  loading nothing, the earlier deployment still current.
- `deploy-forward-before-delete`: the movers' deletion is never
  answered; the new deployment is current when the deletion is asked
  for, and the script exits 1 naming the movers left (the check
  deletes them).
- `deploy-signal-held-call-sent`: SIGTERM after `golem deploy` has
  sent its deployment call, which a proxy holds 1.5 s more before it
  reaches Golem: the script exits 130 naming the deployment that is
  current then.
- `deploy-signal-mover-made`: SIGTERM after a mover's creation was
  asked for, which a proxy holds 3 s more before it reaches Golem: the
  mover is made, and then deleted; none is left.

Each signalled run exits within 3 s of the signal, or of the answer to
a REST call already sent when it came. Measured on 2026-12-12, in one
test run on the main server and five check runs on the second: 11 ms
to 34 ms after the signal in the 24 signalled exits that waited on no
call (15 ms to 34 ms on the main server); 19 ms (main) and 32 ms to
39 ms (second) after the answer to a mover's creation; and 1,554 ms
after the signal when the proxy held the deployment call 1.5 s.
Before, a failure or a signal deleted the mover before it
switched forward, and a signal during `golem deploy` waited for the
deploy to end.

### Golem's hold on agent creation

Golem holds the creation of agents while its server compiles an
uploaded revision or loads one into its executor, once the executor's
component cache is full. Every request through Shem's router creates an
agent (the router itself is an ephemeral agent, made per request), so
every request in that time can wait, to either component, though the
earlier deployment serves it; a request that creates its actor waits
for that creation too. Until the pool inboxes (below), each call also
made an inbox of its own, and waited a second time for that. Invocations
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
  ended, or in the second before the script saw a mover's load done (it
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

### Pool inboxes

A call through the router used to make an inbox of its own, a durable
`ShemInbox` agent its actor sends its elements and end to and the
router polls. Its creation was held as the router's was. Traced on the
main server (`SHEM_GOLEM_TRACE=1`, below), request #44 of a deploy
check: its actor had its answer 4.72 s into the deploy, but the
router's first poll of the call's new inbox, asked at +3.27 s, was
answered at +20.59 s, when Golem released the creations it held (a
probe sent at +3.19 s answered in 49 ms; the ones sent from +3.40 s were
answered at +20.43 s to +20.58 s). The call waited 17.3 s for an agent
it had made for itself.

So a call now answers through one of a fixed pool of durable inboxes
that exist before any request comes:

- Each router component has 16, `ShemInbox("pool-2-0")` to
  `ShemInbox("pool-2-15")` (`ShemOtherInbox(...)` for this app's other
  component). `npm run deploy` makes them after each deploy (the
  reaper's `pool`, which asks each for its calls), so none is made on a
  request's path during a deploy. Deployed otherwise (`golem deploy`
  alone), the first call to each slot makes it, as any first call to an
  agent does.
- The pool stays on the current code: `npm run deploy`, once its new
  revisions are loaded and before their deployment serves traffic,
  updates every inbox on an earlier revision to the new one (Golem's
  manual update, which carries the inbox's state over by its snapshot)
  and waits, up to 60 s, until each is there; the reaper's `pool`
  then updates any still behind. An update stops its inbox while it
  runs: made first by the reaper's `pool`, after the deployment had
  become current, one took 13.4 s on the second server, and every call
  of that pool slot waited behind it (`deploy-router-shem-strict` failed
  on four requests); made before the switch, nothing but the deploy's
  own loads has run, and those are over. Each inbox snapshots its
  state after every invocation, so its history stays bounded: Golem
  replays it from the last snapshot, not from its first call. Before,
  the inboxes had no snapshot policy and stayed on the revision they
  were made on: on the main server one, on revision 228 of the
  component, had 20,422 oplog entries. `deploy-check.mjs` checks both
  after its deploy (`deploy-pool-current`: each inbox on the deployed
  revision; `deploy-pool-history-bounded`: a snapshot after each
  inbox's last invocation). The first pool, `pool-1-*`, had neither, so
  this one is `pool-2-*`: the reaper's `pool` deletes each `pool-1`
  inbox that holds no call. A snapshot is a step of Golem's after each
  invocation, and the next one waits for it: on the second server (run
  with `-vvv` logging), one inbox's snapshot was saved at once during a
  deploy but Golem wrote its status checkpoint only 16.1 s later
  (`evidence/snapshot-g2/`), and the requests of that slot waited for
  it; the check failed on them. Not shown: why Golem's write waited.
  Over the kept checks on the main server, no actor's
  snapshot after an invocation took over 1 s (18,508 of them; actors
  snapshot after every invocation too).
- A call's slot is a hash of its handle, so calls spread over the pool.
  Inside the inbox, each call's elements, end, polls and caller watch
  are kept by its handle (`pushCall`, `pushCallAll`, `finishCall`, `pollCall`, `waitRoom`,
  `closeCall`, `checkCall`), so calls that share an inbox never mix.
- An inbox's methods each change its state and return, calling no other
  agent and scheduling nothing, so a call waits behind another only for
  those few map operations (a durable agent runs one invocation at a
  time). The watch on its callers is its watchers'
  (`ShemWatcher("pool-2-<n>")` and `ShemWatcher("pool-2-<n>+")`, two per
  slot, durable helpers made with the pool and, like the inboxes, never
  deleted but updated to each new revision by snapshot): the router
  whose poll finds no watch under way triggers its `watch`, which asks
  the inbox for what to do (`sweep`, itself only a state change),
  interrupts the invocations whose callers went away and deletes their
  call agents, and sweeps again every 500 ms while the inbox has calls
  to watch; between two sweeps, every 100 ms, it reads the status of
  every watched call's router through Golem's host API, and sweeps at once
  with those Golem has ended (see [Disconnects](#disconnects)). The
  watch used to run on a phantom reaper scheduled by the router, which
  Golem made only when it ran, so nothing was made on the router's path;
  but that making was held by Golem's creation hold in a deploy (a first
  sweep 11 s late, `deploy-check-1797185007851`), and so was a watcher
  deleted and made again for each revision (7.9 s,
  `deploy-check-1797185648574`). Each sweep used to be a new scheduled
  invocation, and Golem's scheduler (it looks for due invocations every
  2 s) ran them late, once 10.4 s late during a deploy check's deploy,
  so a gone caller's invocation was interrupted a median 5.9 s and at
  most 14.9 s after it went (63 dropped calls,
  `deploy-check-1797090711796`), and in the run before two were still
  open 15 s after the last one went. Only the watch's first sweep is
  scheduled now. One watch runs per inbox: the poll that starts it names
  it (`watchId`), and a poll starts another only when no sweep has come
  for 6 s; a watch replaced so sweeps once and stops. A deploy can end
  that one invocation: in `deploy-check-1797091450658` the switch ended
  pool-2-10's watch after its sweep at 16:05:19.1, no sweep came again,
  and two gone callers' invocations were never interrupted
  (`evidence/watch/`). So while the inbox watches a call, every 3 s a
  sweep also asks for a scheduled watch (a backstop, which Golem keeps
  through a deploy); it sweeps, and carries the watch on if it has
  lapsed. Before, the inbox did this itself: `checkCall` interrupted
  invocations and scheduled deletions, and `pollCall` and `arrived`
  scheduled checks, each a call to another agent inside the inbox's
  invocation, which Golem's hold during a deploy could stall with every
  call of that slot behind it. `deploy-pool-calls-nothing`
  (`deploy-check.mjs`) reads every pool inbox's oplog from the deploy's
  start and fails on any of Golem's RPC host calls (`golem::rpc::...`)
  in it; the code before fails it. One `watch` invocation watches for
  about 5 s (`WATCH_SLICE`), so that what Golem queued for its watcher
  meanwhile runs: the deploy's `pool` (the watcher's `ready`) and the
  update the deploy asks for. With calls still watched, it then triggers
  the slot's other watcher's `watch` with an id prefixed `takeover:`
  (`TAKEOVER`), and goes on watching. That watch's first sweep makes it
  the inbox's watch at once, and the next sweep of the one before is
  told to stop. So a turn ends only once the next is watching: no moment
  has no live watch, and nothing is made on the way from one turn to the
  next (the other watcher exists, made with the pool). If the other has
  not taken over within 5 s more, it is asked again. Before, a turn let
  the watch go (its id prefixed `release:`) and, with calls still
  watched, a new phantom reaper carried it on 500 ms later. That put an
  agent's making on the way from a router's end to its call's: a router
  Golem interrupted 12 ms before a release had its call interrupted
  1,337 ms after, and in a parallel run one interrupted 30 ms before a
  release 2,071 ms after, Golem having started the phantom 1.6 s after
  its trigger while the deploy's `pool` made reapers
  (`deploy-disconnect-prompt`, bound 1,000 ms). `handover-prompt` forces
  that case: a router interrupted within 100 ms of its watcher's turn's
  end during a deploy has its call ended by the watch's own steps: by a
  watcher of its slot, in the look under way or the next, with at most
  two sweeps between, the end wire in the first sweep after the read
  that found the router ended (see [Disconnects](#disconnects)). Its
  time is said beside what those steps take on a quiet machine (200 ms
  of Shem's), not judged by it: at load 27.4, Shem's part was 219 ms
  with every step in order (2026-12-15). The hand-over before slept
  500 ms alone. An inbox still takes a `release:` sweep, from a watcher of
  an earlier revision during a deploy. A watch that went on as long as
  calls kept coming held both. In a parallel run (the machine's load
  about 28, 2026-12-14), deploy-check's streams kept `pool-2-1`'s watch
  running for over 4 minutes. The deploy's `pool` waited in that
  watcher's `ready` from 23:04:16 on, and the check was stopped as hung.
  The watcher cannot trigger its own `watch` instead: Golem 1.6.4
  refuses an RPC call to the same agent, and the watcher, trapped on it,
  is left failed; so the slot has a second watcher. The take-over is in
  the id, not a field of its own, so an inbox of an earlier revision
  takes it for another watch's id: it tells the new watch to stop, and
  the one under way asks again 5 s later, until the deploy has updated
  that inbox. Each watch's first sweep judges no call gone for want of
  polls; the next, 500 ms later, does.
- A call's entry is dropped when the router has its end (`closeCall`),
  and otherwise by that watch: once Golem has ended its router, at once;
  else once its caller's lease has lapsed, 10 s without a poll
  ([Leases](#leases)), when it is fenced (the watch's first sweep,
  before any look, judges no call gone so); and an end no one polls for
  a minute is dropped. `pool-calls-dropped` (test.sh) asks every pool
  inbox for its calls after the router checks and finds none of theirs.
- The 10 s are counted to when the reaper asked for the sweep,
  not to when the sweep runs. Golem runs an inbox's invocations in the
  order they came, so a caller still there has a poll queued before
  that sweep (it polls every 250 ms or sooner). Counted to when the
  sweep ran, a caller whose poll was queued just behind it while Golem
  held the inbox (16.1 s, above) was taken for gone: its invocation
  was interrupted and its router's agent deleted, so a live request
  was cut off. A deploy check on the second server lost one request
  that way (`TypeError: terminated` after 30.9 s; Golem's log shows
  the router agent deleted at that moment); that router ran the earlier
  code (it polled `pool-1` inboxes), whose watch counted the same way.
  A call's own inbox (`check`) counts to the time its
  check was due, for the same reason. `watch-held-slot` (test.sh,
  `scripts/watch-held.mjs`) proves it: six router calls of 40 s each
  are under way while a reaper's `hold` (a test method, which does
  nothing unless `SHEM_GOLEM_TRACE` is `"1"`) holds every pool inbox
  5 s, four times, and runs each one's watch at once, so the sweep is
  queued just behind the hold; it reads each call's inbox oplog to show
  that a sweep was queued before that call's next poll, and fails
  unless every call is answered. On the second server, with the sweep
  counted to when it ran, both runs cut off all six calls (`502`, `Raw
  HTTP upstream failed`); with the fix, all three runs answered every
  call.
- The pool's 16 agents per component stay; `npm run properties` and the
  test's sweep keep them (`kept: 16 pool inboxes`) and fail if a
  component has more. So do its 16 senders (`ShemSender("pool-2-<n>")`,
  each component's: Behaviour worth knowing).

Only an actor whose agent runs code that answers a pool inbox gets one:
one of the router's own component on its revision or later, one of
another component on its current deployment's revision while the router
is of that deployment, and otherwise one whose component revision's
metadata (read through the REST API, one call) lists `pushCall` on its
inbox type. An actor on code from before the pool, a function call,
and a submitted call (its receipt's record is its own inbox, kept) get
an inbox of their own, as before.

A router request is traced for tests only: with the component's trace
setting `"1"` in its environment (`SHEM_GOLEM_TRACE` for a host with no
scope, `SHEM_GOLEM_TRACE_<Scope>` for one with a scope: this app's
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
its answer (its actor's move, if any, apart), within 5 s, and through a
pool inbox. The kept checks are in `evidence/`, whose README says how
to recompute each figure here. Before the pool, in the two traced
deploys, that part took up to 17.7 s (8 and 2 requests over 5 s). With
it, over the 19 kept checks of 2026-12-12 (4,119 such requests), it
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
read from the actor's oplog. With the wake-up only scheduled, all 24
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
  and its pool inbox, each time one of them had an invocation queued,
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
- `deploy-router-pooled`: each of those answered through a pool inbox.
- `deploy-disconnect-interrupted` and `deploy-disconnect-slot-unheld`:
  once a second, a router request to a method that never answers, its
  caller gone 1.5 s later (a fourth stream): each such invocation is
  interrupted, and each router request whose call shares a pool inbox
  with a gone caller, after it went during the deploy, keeps within
  5 s of Shem's part (each dropped call's inbox read from its wire in
  the actor's oplog). Before, the inbox interrupted the invocation
  itself, a call to another agent inside its own invocation.
- `deploy-disconnect-prompt`: each of those invocations' end wire within
  1 s, plus twice the machine's lag measured beside it in the same run
  (how far the overlapping `existing` invocations ran over their
  median), of Golem's logged interrupt of its router (read from Golem's
  server log after the last one ended; see
  [Disconnects](#disconnects)). One later than that passes only on
  Golem's own record of the rest, from the oplogs of its slot's watcher
  and pool inbox. That record is the time the watcher waited inside
  Golem's host call that reads a router's status, the time it had an
  invocation queued and ran none, and the time the inbox did so while
  the watcher waited on it, with the times Golem's DEBUG log shows
  either not running its code while it had work (as for
  `deploy-router-shem-strict`). What is left is held to 1 s. In
  `deploy-check-1797195895497`, during a deploy in which Golem took up
  to 1,620 ms to answer one status read, three end wires came 1,172 ms
  to 2,842 ms after Golem's interrupt. That run's check, without this
  proof, failed on them. Replayed with it, 989 ms to 2,563 ms of each
  is Golem's and 168 ms to 279 ms is left
  (`evidence/watch/disconnect-prompt-proof.txt`).
- `deploy-nothing-held-after`: each request sent after the deploy
  returned answered within the reference plus twice its own lag. Its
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
  median.
- `deploy-existing-unheld`: each invocation of an existing actor
  answered within 1.5 s (0.56 s at most over 7,169 in the kept checks).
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
1.6.4, where `deploy-mover-creation-held` still sees new revisions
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

The script loads each revision in the executor that serves its mover: on
a server with several executors, an agent placed on another may still
load the code at its first request. Whether the unloading is as slow on
Linux, whose unwinder registers frames differently, is not established.

## Test

```sh
npm test                      # build, deploy, and check each mapping (test.sh)
npm run properties            # generated timer properties
npm run properties:delivery   # the shared delivery properties (a copy of this app)
npm run properties:restarts   # the same, each case's agent interrupted or crashed
npm run test:parallel         # all four at once, on about ten servers (scripts/parallel.mjs)
```

Each starts a Golem server of its own (`scripts/golem-server.mjs`) and
never touches the one on the default ports (9881, 9006), which is left
for manual use. The server runs fresh, `golem -vvv server run --clean`,
with ports Golem picks (`--router-port 0` and the others, read from its
`--ports-file`), its data directory and log under a new
`/private/tmp/shem-golem-server-*` directory. Its HTTP API is reached at
`shem.localhost:<port>`: the `httpApi` deployment names a `subdomain`,
and `golem.yaml` includes `golem-server-ports.yaml`, written with the
server's ports (`localServer`), so that Golem expands it to that port.
The run's commands get the server through `GOLEM_BUILTIN_LOCAL_URL` (the
CLI), `SHEM_GOLEM_API_URL` and `SHEM_GOLEM_HTTP` (the scripts), and the
agents through `SHEM_GOLEM_AGENT_API_URL`, which `golem.yaml` passes to
them as their `SHEM_GOLEM_API_URL`. At the end, on failure or on a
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
`EADDRNOTAVAIL`, in `golemRest`'s text, in the deletions of
`run-agents-deleted` and in `old-agents`'s answers, which are no longer
cut at 120 characters. Scripts that trigger an invocation through the
CLI pass `--no-stream` and are bounded: in one run Golem never answered
a reaper's `hold`, and the CLI's live stream, which reconnects every
10 ms until it sees its invocation's result (never, for a trigger) and
does not stop on "agent not found", sent 366,348 requests in 15
minutes, while every other client's requests stopped reaching the
server. The server logs at DEBUG (`-vvv`, about 600 MB a run):
the records the deploy checks read to prove Golem's part of a request's
time (`scripts/golem-log.mjs`). Set `SHEM_GOLEM_KEEP_LOG` to a path to
keep that log. A run that fails keeps its evidence whatever that says,
in a folder of its own under `/private/tmp/shem-golem-failed/`: the
server's log, gzipped, and the records its checks wrote in
`golem-temp/` (deploy-check's, each request's times and its twin's), so
a failure in `code/test-all.mjs`, whose run directories are deleted,
can still be read. The run says where (`failed run kept: <dir>`).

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

Each run deletes the agents it made (`run-agents-deleted`;
`scripts/run-agents.mjs`, which `npm run properties` uses too). It notes
this app's agents before the run and deletes, by name through the REST
API, each one there afterwards that was not, looking again until none is
left. It finds them without listing them through Golem: the local
server keeps one oplog database per durable agent in its data
directory, keyed by the agent's full id. A look reads every layer of
each agent's oplog, as Golem's own scan of a component's agents does
(golemcloud/golem v1.6.4, `MultiLayerOplogService::scan_for_component`):
the primary (`kv-store/durable-oplog-<hash>.db`, namespace
`durable-worker-oplog`) and the archives below it
(`durable-compressed-oplog-l<n>-<hash>.db` and
`durable-blob-oplog-l<n>-<hash>.db`, namespaces
`durable-worker-c<n>-oplog` and `durable-worker-b<n>-oplog`), each
with its `-present` marker. Before, it read the primary's entries
only, and missed an agent whose entries Golem had just moved down:
once an agent has 1,024 committed entries not yet archived
(`entry_count_limit`), Golem copies all of them to the compressed layer
and deletes them from the primary, leaving only a presence marker
(`durable-worker-oplog-present`) until the agent's next entry. Every
pool agent is moved so in a full run (in one, all 32 had the marker and
1 to 34 compressed chunks), and one looked at in the instant after its
move was not seen: `ShemInbox("pool-2-0")` in one full run, which
Golem reported Idle, and 31 pool agents counted of 32 in another.
Looking both ways at once, over and over, beside a full `npm test` on
a busy machine (about 200 looks), the old look missed one or two pool
watchers (`ShemWatcher("pool-2-0")`, `-4`, `-8`, `-12`) in 7 looks
that the new one saw, and the new one missed none the old saw. The
marker is written in the same transaction that deletes the entries, so
a look that reads both cannot miss an agent between the two. Golem has
no supported way to name an agent without knowing its name other than
listing agents, which these tests do not do. A look that cannot see them
fails rather than finding nothing: both components must resolve,
`sqlite3` must run, the data directory (`SHEM_GOLEM_DATA`) must have a
`kv-store`, and each database still there must read (one in WAL mode
that the server has closed has no `-wal` file, and a read-only
connection cannot make the `-shm` file it needs, so it is read as
immutable: everything is in the database file; the first strict sweep
found such a database, which the earlier one skipped). With no `-wal`
file before or after it, the immutable read decides: a database Golem
has just made, in WAL mode with no table committed yet, fails a
read-only open with SQLITE_CANTOPEN (14) and an immutable one with "no
such table", and holds no agent. A combined run's sweep failed on one,
asking both reads to say "no such table"; a `-wal` file that appears
meanwhile is read read-only again. `scripts/oplog-read.mjs` reads each
database, and `scripts/oplog-read-check.mjs` (in the setup part) checks
it on such a database, a closed one with agents, and a file that is no
database. The sweep fails
unless its first look finds agents the run made, among them those
`test.sh` names as made and left by the run (a counter of this
component and a relay of the other); before, a wrong data directory, no
`sqlite3` or a changed layout read as "deleted: 0; left: 0" and passed.
On an early exit `test.sh` sweeps too, prints the outcome, and fails
the run if the sweep fails (before, that outcome was discarded). Not
after a signal: `golem-server.mjs` then stops the server and deletes
its data, so a sweep would delete nothing that stays, and one after a
deploy cut short failed for pool agents that deploy never made. Golem
keeps every agent, and an idle one in memory for 8 hours, so runs that
left theirs filled the server's memory (see Behaviour worth knowing). A
full run makes about 143 agents (121 actors and 19 receipt records,
among others); after it, none of them is left.
`scripts/server-stats.mjs` prints the server's resident memory and its
agents by type, counted the same way.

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
checks. `npm test` and `npm run properties…` still run them one by one.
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
| S4 | `watch-held`, which holds every pool inbox | `watch-held` |
| S5 | `leases`, `timer-prompt`, `interrupt-prompt` | `latency` |
| S6 | `throughput` | `throughput` |
| S7 | the checks that can share a server | `shared` |
| S8 to S10 | `properties`, `:delivery`, `:restarts` | (`scripts/swept.sh`) |
| S11 | `handover-prompt`, then `move-guard` | `guard` |
| S12 | `deploys` (ticket 13: four versions deployed in turn) | `deploys` |

`test.sh` runs only the parts `SHEM_GOLEM_PARTS` names, in its own
order, and each part ends with its own sweep of the agents it made.
Servers start under a CPU budget of 28 (`--budget=<cores>` gives
another), or of the cores the machine's other processes leave, if fewer,
and one server always runs: S2, S11, S12, S1, S3, S7, S9, S10, S8 and S4
first, then S6 and S5. A server weighs 5 while it starts and deploys,
and 2 to 4 after (S1, S2, S11 and S12, which deploy throughout, always 5):
alone, a server's start, deploy and stop took 81.9 s of CPU over 17.6 s,
4.7 cores (2026-12-15). The three builds weigh 8 (one
`golem build --force-build` took 51.1 s of CPU over 20.8 s, 2.5 cores).
S2 runs `deploy-check` alone, and is the long pole: in a combined run
it took 7m11s, the last 4.5 minutes alone, with `move-guard` and
`handover-prompt` after it. Those two need only two loaded deployments
of their own, not `deploy-check`'s, so S11 runs them beside it
(`handover-prompt` deploys one, `move-guard` then switches between it
and the one before), and S2 and S11 start first. The bounds of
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
`/private/tmp/shem-golem-artifacts-<golem version>`, which later runs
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

Measured on that machine (32 cores, macOS, Golem 1.6.4), quiet but for
the system's own work: `npm test` took 1,311 s and the three suites 40
s, 147 s and 126 s, 1,624 s (27 min) one after another. Parallel runs
took 500 s to 536 s (8.3 to 8.9 min), at a load average of 20 to 35,
every check passing.

Each server's output is printed whole when it ends, with its wall time
and the load average. At the end the run lists every `not ok` line, and every server
that failed without one. It also checks the `ok` names, and how many
times each is said, against a sequential run's
(`scripts/parallel-names.txt`, made with `--names-from` from the logs
of `npm test` and the three suites). `run-agents-deleted` is said once
per swept server, so only its presence is compared.

The scripts reach a server only through the environment that
`golem-server.mjs` sets (`scripts/env.mjs`). A script run without it
fails at once instead of falling back to the main server's ports or
macOS's default data directory. A run's directory,
`/private/tmp/shem-golem-parallel-*`, holds the builds, the clones and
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

- An `Idempotency-Key` header becomes the invocation's key (`router-key`).
- Its elements and its end go to a `ShemInbox` agent the router polls
  (one of the pool inboxes, keyed by the call's handle: see Deploy;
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
  at 2 s, then a new call answered promptly; ticket 26). The reply-to
  still carries a promise, which the router also awaits, for an actor
  agent made by an earlier revision (Golem keeps an agent on the
  revision it was made with).
- A defect of the router itself (as one whose call to an agent of its
  own fails) is answered 500 with `{"defect":"the router failed"}`, as
  `Http.handler` answers a defect, and logged with its cause; an
  interruption, its caller gone, is left as it is
  (`router-defect`, which makes a router die by a traced test header,
  `x-shem-test-die`). Before, effect-golem's router failed its own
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
    call raced against a timeout trapped a Golem 1.6.1 router, so the
    bound is the mover's; on 1.6.4 it traps none, see Behaviour worth
    knowing);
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
    (`permission-denied`, observed on Golem 1.6.1, not re-tried on
    1.6.4; likely, not confirmed in Golem's source, because that card has no
    self-view, which restoring with `Snapshot.ref` needs), and then replayed the
    whole history, which diverged on the new code;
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
    an automatic update unless one is pending, and resumes it (one that
    the update has already set running is taken as resumed: Golem
    refuses to resume a running agent, and in one test run on the main
    server the update re-instantiated the agent between the two calls,
    so the move failed and the router answered 503). The revert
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
  as many as one to this component's, and to one not yet made, one
  more, its creator; before, it invoked a new phantom
  of that component's `ShemReaper`, outside the 40 s and unbounded, and
  had another reaper delete it). If those calls fail, the revision is
  not read and the request is answered 503: a new agent of that
  component, which would run its revision, could be deleted only
  through the same REST API (before, such an agent was made, and stayed).
  The revision is read only for an agent that exists; a request to one
  not yet made makes it on the current revision. Without `cleanup`, where
  no helper is ever deleted (each request's own router agent and its
  call's inbox stay too), Golem's host API gives no component's revision,
  so the router triggers `revision` on a new phantom of that component's
  reaper and reads the revision that agent was made on from its
  metadata, every 250 ms until the deadline; that agent stays, as every
  helper does without `cleanup`. An agent whose component's revision
  cannot be read by the deadline is answered 503, not sent the request.
  The first request to an old agent after a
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
  waits, which it leaves, the call ending with every element; and
  `settler-watch-unread-router-kept` at the same, given a router whose
  metadata cannot be read, which may still wait, so it leaves the worker
  too and looks again (a settler likewise completes the promise of a
  router it cannot read). Before, a failed read counted as the router
  having ended, and the busy agent was deleted. Before that,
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
  and idle (`old-agent-router-gone-mid-move`; its caller goes once the
  request's mover is made, not after a fixed 300 ms, which on a busy
  machine can come before Golem has run the router, so no move begins;
  it failed so once, the agent left interrupted), that fifty requests to an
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
  once; a request awaiting its answer as soon as Golem ends its router
  (see [Disconnects](#disconnects)), and in any case once its lease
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
- A timed call through the router (ticket 71: either route with a
  `Trigger-At`) is kept by a `ShemTimer` agent of its own, named by the
  timer's id (`t-` and a UUID, unguessable; never the idempotency key):
  the router checks the call as above, arms the agent with the call and
  its target (`arm`, awaited), and has Golem schedule its `fire` at the
  time; the 202's body is the timer's reference
  (`{"actor":{...},"method":...,"timer":...}` or
  `{"function":...,"timer":...}`) and its `Shem-Timer` header the id. At
  its time `fire` forwards the call, as the routes above did: an actor
  method's invoke scheduled to its agent's `deliver`, a function's run to
  a new `ShemFunction`, each now (so a timed call comes up to two of
  Golem's scheduler rounds, about 4 s, after its time). `POST
  /shem/<actor>/<key>/<method>/timers/<id>/cancel` and `POST
  /shem/fn/<name>/timers/<id>/cancel` ask the timer's agent to `cancel`:
  Golem runs one agent's invocations one at a time, so `cancel` and
  `fire` are exclusive, and exactly one finds the timer pending.
  `{"cancelled":true}` marks it cancelled in the agent's durable state
  (its oplog and a snapshot after each invocation), so its `fire` forwards
  nothing, after any restart, a `fire` delivered twice included;
  `{"cancelled":false}` when it fired, was cancelled before, never
  existed, or is another target's (the agent compares the target it was
  armed with, the key canonical). 400, 404 and 405 as `Http.handler`
  answers them; no actor is looked up or started. A `fire` has the agent
  deleted after it (`reap`). An id with no agent (never made, or deleted
  after its `fire`) is answered `{"cancelled":false}` without asking:
  Golem's metadata says it is not there, so no agent is made for an id
  from outside and none is deleted (decision 503). Held, each needing an
  edit of code ticket 32 rewrites: an actor's own `triggerAt` and a function's
  (`trigger` with a time, `triggerFunction`, in a provider's Effect code)
  keep their scheduled `deliver` and `run` and return no id, so the
  reference `Actor.client(A).m.triggerAt` makes inside a Golem actor or
  worker cancels nothing (`{"cancelled":false}`) and is not listed by
  `shem calls`. A router's timer is listed by `shem calls` (ticket 67:
  its `ShemTimer` agents, found by `workers/find`, each asked its new
  read-only `look`) but not shown by `shem inspect` (its timers are the
  actor's own). A timer armed before a deploy fires
  with its revision's code (it only forwards the call, which runs on the
  current code). `scripts/timers.mjs` checks it (`golem-timers-actor`,
  `golem-timers-fn`, `golem-timers-fired`, `golem-timers-refusals`,
  `golem-timers-race`, generated, and `golem-timers-cli-url`).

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
  trigger (`pushAll`, `pushCallAll`), in order: one trigger per element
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
  `room`, once per wait, and the poller wakes the producer: an actor by
  a `~room` wire to its agent, which tries its waiting wires again in
  order; a function's worker by completing its promise. The inbox
  itself calls no agent, so a pool inbox's invocations wait on nothing
  (decision 415).
- A caller that goes away has its invocation interrupted by the
  router's watch ([Disconnects](#disconnects)), which releases the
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
  its end within 60 s was cut off. A router now never awaits a promise:
  its call's end comes from the inbox (an actor's agent of an earlier
  revision, which would complete the promise instead, is moved to the
  current one before the router sends it anything). Golem also ends
  any HTTP exchange after 300 s (`exchange_timeout`).
- Not bounded: a submitted invocation's receipt (its record keeps every
  element for whoever attaches), the CLI's `ShemCall` waiter, and an
  actor's own calls (an actor's call is answered in its turns).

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

From Golem's interrupt on, the invocation is Shem's to end. Each pool
inbox's watcher reads, every 100 ms through Golem's host API, the
status of the routers of the calls it watches, and sweeps at once with
any that Golem has ended (interrupted, failed, exited, idle or gone).
The sweep interrupts that call's invocation. Each look reads every
watched router, whether or not it has polled, starting from the one
after the last router the previous look read, and stops at the first
one ended. Each read is a host call, made one at a time: Golem's
metadata read is synchronous, and its enumeration (`getAgents`, which
Shem never calls: listing agents is an administration API, decision
502) scans every agent of the component. So the look under way at an interrupt,
or else the next, reads that router. From Golem's interrupt to the end
wire, the watcher adds one 100 ms sleep between two looks and at most
two sweeps (one due before the look that finds the router, and the one
that sweeps it), besides Golem's reads and queues. `handover-prompt`
holds each case to those steps, read in order from Golem's server log,
and says Shem's part of its time beside what they take on a quiet
machine: 100 ms plus 50 ms for each sweep's run (a sweep's inbox run
took 40.7 ms at most, in a deploy on a quiet machine). A timer fires
late and a run takes longer on a loaded machine, so the time is not
the judge. Which read found the router ended is taken from the sender's
own account, not from Golem's log: in a traced component each end wire
a sweep sends says why it was sent (`told`, by the watcher's look, or
`lapsed`, by the lease; `interrupt`'s `why`), and each case must have
ended `told`, by a sweep whose gone list names it, made between the
router's last poll and the end wire. Golem's log does not always show
that read's answer: it logs the status it had cached ("Writing cached
agent status"), and the metadata read then replays the oplog on from
there, so a read that answered Interrupted can be logged as Running.
Judged by that log, 5 of 10 runs failed with 7 ms ends on 2026-12-15,
the same on main; judged by the sender's account, every case of 3 runs
ended `told` (39 cases, 2 of which that log shows only as Running).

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
(`deploy-check-1797189110404`). A router of a re-attached receipt is
watched the same way, by a reaper's `attachWatch`. Before this change
the invocation was interrupted only after three seconds without a poll:
about 3.3 s after Golem's interrupt, 5 s to 6 s after the caller went.

A call is watched from a poll its router makes before it sends the
invocation. Until its first poll after the send, missing polls do not
count against it, because the send may wait seconds on Golem's creation
hold; only Golem ending its router does. When the first poll came only
after the send, a router that Golem interrupted between the two left
its invocation unwatched, and it never ended (`http-1a717ac2` in
`deploy-check-1797189110404`). The watcher sends the interrupt only
after Golem has ended the router. So the router's send, if it made one,
is already in the actor's queue, and the interrupt comes after it.

`interrupt-prompt` (in `npm test`, `scripts/interrupt-prompt.mjs`)
drops six callers 1.5 s into a request to a method that never answers.
The sixth call's router waits 6 s between the send and its first poll
(the traced-only `x-shem-test-unpolled` header), so Golem ends it
there. The check reads each router from its wire in the actor's oplog
and Golem's interrupt of it from the server log, and holds each end
wire to 1 s after that interrupt. With the router watch the end wires
came 12 ms to 113 ms after Golem's interrupts. With the watch's look at
the routers disabled, they came 3,311 ms to 3,403 ms after, and the
check failed. Without the poll before the send, the sixth invocation
was still open 15 s later, and the check failed
(`evidence/watch/interrupt-prompt.txt`).
The 1 s holds on a server running nothing else. The sweep that ends a
call is an invocation of its pool inbox, queued behind whatever that
inbox runs. Beside `watch-held` on one server, whose holds keep every
pool inbox 5 s, end wires came up to 4,789 ms after Golem's interrupt,
and one call never reached the actor. With each server running
`test.sh` alone, on a machine busy with four of them, they came 15 ms
to 143 ms after.
`deploy-disconnect-prompt` (`deploy-check.mjs`) checks the same during
a deploy, once a second: 30 ms to 416 ms after Golem's interrupt, the
end wire at most 2,333 ms after its caller went
(`deploy-check-1797187728597`). At the earlier 1.5 s between sweeps, a
call that came just after a sweep was missed by the watcher until the
next one: 1,642 ms (`deploy-check-1797186833680`). So the watch now
sweeps every 500 ms.

Its bound is derived from the run itself, not fixed for a quiet
machine: each end wire is allowed 1 s plus twice the lag measured
beside it, which is the most that the `existing` invocations
overlapping its wait took over their median in the same run. From
Golem's interrupt to the end wire are two Golem round trips, one after
the other: the watcher's read of the router's status, then its end wire
to the pool inbox. Each is slowed at least as much as one `existing`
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
`SHEM_GOLEM_TRACE_Other`, which that component does not set: it reads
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
a caller's in a function's worker (`take`, which names the invocation
so the inbox watches it as a router's call; a call that does not stream
touches every `CALLER_RENEW`). A call whose caller has not polled for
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

`scripts/leases.mjs` (run by `test.sh`) checks it. LS-1 to LS-3 stall a
router (the traced-only `x-shem-test-stall` header: neither polling nor
touching for that long once a poll has given it elements): 12 s while
its call runs (fenced 10 s to 12.5 s after its last poll before the
fence, by the inbox's `held`, then the router answers interruption), 5 s
(kept, the call goes on), and 12 s after its call ended (fenced and kept
15 minutes, then the router reads every element and the end). LS-4 and
LS-5 stall `hbreader`, a caller in a function's worker, in its own code
(`spin`) while an actor's turn waits on it for room: gone for 25 s, its
call is fenced 10 s after its last poll and the turn goes on; busy for 5
s, it keeps its call and the turn is applied once it reads. They
interrupted the worker's agent before, but Golem resumes an interrupted
worker when anything awaits it (within 0.1 s while the router awaited
its run directly), and it polls again: both failed so (never fenced, and
the resume refused because the agent was running). A stall in the
worker's own code holds however its run was sent. The bound on how late
a fence comes (10 s to 12.5 s, `SLACK` in `scripts/leases.mjs`) is for a
server running nothing else (`npm test` runs its checks one at a time; a
parallel layout must run this one alone on its server). A single call's
inbox (a call that receives, as LS-1's, and a worker's caller's, LS-4's)
looks at its caller by a `check` it schedules 1.5 s after its last,
which Golem's scheduler runs at its next round (it sleeps 2 s, then
processes what is due), judged as of when it was due; a pool inbox's
watch is a reaper's sleep and a call to the inbox. Under load each waits
for the server. Sharing a server with nine other checks (2026-12-14,
Golem 1.6.4), LS-1's inbox's checks ran 2.3 s to 3.1 s apart, so none
was judged as of a time between the lease's lapse and the router's poll
12 s after its last: the call was never fenced. So a single call's inbox
also judges the lease at each poll or take: one that comes
`CALLER_LEASE` or more after its caller's last finds the lease lapsed,
and the call is fenced as of the lapse, before the poll is answered. A
running call's invocation is then interrupted by a `check` asked for at
once, and the router hears interruption. With it, LS-1 passed in a
parallel run at a load of 73 on 32 cores (2026-12-14). Under more load
LS-3's call was fenced 12,715 ms and LS-4's 14,606 ms after the last
poll. That a caller is never fenced before its lease has lapsed (LS-2,
LS-5) holds under any load. On the code before, which has no stall
header, LS-1 and LS-3 find nothing fenced, and LS-4 fails as the rule is
meant: a worker caller that went away had its call never fenced, its
turn waiting for good (so LS-5 then found two turns waiting).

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

## Deleting helper agents

Each call makes Golem agents: a `ShemCall` waiter, a `ShemInbox` (not
for a router call answered through a pool inbox, whose 16 agents per
component stay and drop each call's entry instead), a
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
`complete_promise` (a reaper's `watch`, every 10 s). A `ShemWaker`
(one per timer wake-up, keyed by a hash, so its card pattern matches
it, as the settler's does) has itself deleted once it has delivered
the wake-up. A reaper asked
for its component's revision (`revision`: by `npm run deploy`, and by
a router without `cleanup`, where it stays) is deleted once it has
answered. The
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
  is the agent cut, its oplog, read when the end arrives (it is deleted
  two seconds after it answers), holds one method invocation, which
  started before the cut began and finished after it was made, so the
  call ran once. The actor's agent is idle between its turns (`deliver`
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
- A turn cut short runs again, and its caller hears the run that was
  kept, its state applied once (decision 481, on every provider). Golem
  has no Shem store write a turn could be refused by: an actor's state is
  its agent's, kept in its oplog, and Golem retries an invocation cut
  short. `scripts/rerun-turn.mjs` (in `test.sh`) interrupts an actor's
  turn while it computes (`turnonce.bump`, which spins in its first turn of
  an instance) and resumes it 2 s later: its caller over the router hears
  1, a later `count` is 1, and the agent's oplog holds an `Interrupted`
  and a `Resumed` entry made during the cut, inside one invocation. Its
  bound is measured beside it: three times an uncut control turn of a
  fresh actor, plus the cut.
- A wire an actor agent cannot handle is a defect: it is logged and
  dropped, and the agent keeps its state and callers (the `bad-wire`
  check).
- A running function polls its input agent every 50 ms while elements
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
  element pushed to a call's input agent after its end stays in that
  agent's state, unread. One arriving after an agent is deleted would
  make it again (Golem makes an agent at its first invocation), which
  is why deletions wait until the call's last wires are in.
- Keys from outside are respelled canonically, using the definition for
  actor types hosted here and the key's JSON for types hosted by
  another component.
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
  ends, a worker's, a watcher's and an inbox's ends, and a poller's
  `~room`) goes through one of its component's senders
  (`ShemSender("pool-2-<n>")`, 16, the pool inboxes' slots), chosen by
  the target agent's hash: a durable agent that triggers the target's
  `deliver` for it. The sender of the wire awaits it, bounded by the
  request's budget (`MOVE_BUDGET`, 40 s) for a router's invocation and
  by `FIRST_START` otherwise; a router whose send passes it answers 503
  Unavailable, `ran: true`, as the sender may still send it. A durable
  agent runs one invocation at a time, so every wire to one agent from
  one component reaches it in the order its senders handed it over, and
  a send costs one invocation of an agent that exists, no new one. The
  senders are made and moved to each deployed revision by the reaper's
  `pool`, once the deployment is current (`deploy-senders-current`),
  and kept by the test's sweep. They are not moved before it, as the
  pool inboxes are (`scripts/deploy.mjs`'s `movePool`): a sender calls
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
  creations of a `npm run test:parallel` server's shared part):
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
  it. The call's caller hears it at once: a router answers 503 (its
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
  40.4 s, then the next quote answered; with the bound taken out, no
  answer within 85 s), `router-deliver-late-invoke` (an invocation
  held 50 s: 503 at 40 s; the gate's oplog must show the invocation,
  then its interrupt, and it must not be left parked) and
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
  caller has already heard that it may have run (503, `ran: true`).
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
  - The bound, `FIRST_START`, 60 s, comes from the agent starts
    measured on 1.6.4: about 0.3 ms from a call's arrival to the
    agent's start in the executor's log, none of 1,106 creations over
    0.53 s through three deploys of an aged server, and at most 46.4 s
    for an agent of a just-deployed revision waiting for its load
    (Golem's slow load, Deploy). 60 s is that longest wait plus a
    quarter, so a call that would start after a slow load still does.
    A router's own wait ends sooner if its request's deadline (40 s
    from its start, `MOVE_BUDGET`) comes first.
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
    call's inbox held 120 s by a trigger sent before its first read):
    the router's call to another component's actor was answered 503
    `ran: false` in 40.1 s, and a function's call through its worker
    `{"interrupted":true}` in 60.5 s. A run started late (`late`: not
    sent; the check starts it itself, awaited, after the 503): 503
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
  - The fence's cost, 40 `fnregion` calls each, fenced and not,
    interleaved, on one throwaway server: median 357 ms fenced, 413 ms
    not; p90 674 ms and 738 ms; one fresh ephemeral invocation a call
    either way, and no more agents made (8.6 creations a call fenced,
    11.4 not: without the first read, the inbox is made later by a
    push). Within this machine's noise, no cost.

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
  `inbox`, `function-input`, `reaper`, `mover`, `settler`, `http`, `timer`;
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
