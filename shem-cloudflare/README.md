# Shem on Cloudflare

The Cloudflare provider for Shem: actors as Durable Objects, tested on
Miniflare (workerd, locally).

## How Shem maps onto Cloudflare

| Shem | Cloudflare |
| --- | --- |
| an actor (definition `D`, key `k`) | Durable Object `ShemActor` named `D/k` |
| one input to an actor | a `/deliver` fetch, one at a time per object |
| the actor's state and routes | the object's storage (`host#<n>`), every wire |
| a request to another actor | a fetch to its object, sent outside the lock |
| a timer (`Timer.Sleep`) | the object's alarm (a stored list of due wires) |
| a function call | run in the caller's function object, answering it |
| a call from outside | the Worker's routes, waiting in the object |
| a function call from outside | `/fn/<name>`, in its own function object |
| a streaming method, from outside | NDJSON: each element, then the exit |
| a receipt's record | the actor's object, with its snapshot |
| `triggerAt` in a function | the function object's storage and alarm |
| sends not yet gone | stored with the snapshot; an alarm sends them |
| recovery | a function object re-runs the calls it lost |
| function implementations | built once per function object |
| the `functions` Layer | built as the Worker starts, to check it |

Sends happen after the actor's one-wire-at-a-time lock is released, so two
actors calling each other do not deadlock. What a wire sends is stored
with its snapshot, in one write: its timers, and its sends to other
objects, numbered, so an object evicted before they went sends them again
and the receiver applies each once. While sends are stored, the object's
alarm is due within a second (`OUTBOX_WATCH`), so an evicted object sends
them from it, not only when a wire next wakes it (ticket 8). A stream
element that arrives after its stream's end (a lower number than one
already applied, or a request the actor no longer holds) is dropped
(decision 307). Function calls run in the caller's function object, a
Durable Object of their own (`shem.fn/<SHA-256 of the actor's name>`, in the same
namespace), so a long call outlives its caller's object (ticket 9). The
actor's call, the elements it sends the call, and its interruption go
there through its outbox, in order; the function object stores each call
and its elements until the call's end is delivered to the caller (by
`/deliver`, tried again while refused), keeps a watchdog alarm while it
holds any, and re-runs from the start, fed the stored elements, a call an
eviction lost. A restored actor asks again for the calls it waits on: the
function object ignores one it still runs. The
snapshot, and any large wire, is stored in chunks of at most 60,000
characters (under a value's 128 KiB limit), all in that one write; a
write the storage still refuses drops the wire (its caller hears
interruption) and leaves the actor as stored. A trigger from outside
(`Prefer: respond-async`, `.trigger`) is kept in the actor's object
(`ktrig:`) before its turn is tried, as memory and SQLite keep a
triggered request before queueing it, and is answered 202 once kept; a
turn of it the storage refuses is tried again from the alarm every
200 ms, as theirs is, and the snapshot that applies it deletes it, so it
is applied once, after an eviction too (`test/trigger-refused.mjs`).

## Use

```ts
// src/worker.ts
import { host } from "./shem-cloudflare.js"
import { counter, desk, price } from "./app.js"

const { ShemActor, worker } = host({
  actors: [counter, desk], functions: price })
export { ShemActor }
export default worker
```

Bind the Durable Object namespace as `SHEM` with class `ShemActor`.

`host`'s types check the program is whole: `functions` must implement
every function the actors call (and need nothing more), and every actor
type they create or call must be among `actors`, since every actor type
lives in this Worker's one namespace (`src/host-types.ts`,
`src/host2-types.ts` and `src/host3-types.ts` hold the checks). A
handler's trigger (`trigger.<call>(…)`) names a declared call, so it is
checked as a request is. A call triggered through the foundation
(`Core`'s `request(id).m(…).trigger()`, with no call to await it) leaves
no trace in the actor's types, and neither does a harness's workspace
(constructor data, an id or null), so host the actor types such calls
reach yourself: `Workspace.files` beside a harness whose instances have a
workspace.

`host` also builds the `functions` Layer once as the Worker starts (in
the module's global scope, where Cloudflare runs a Worker's startup), as
memory builds it when its program starts (ticket 22): a Layer that fails,
or a `ShemProvider.remote` naming a function or actor type nothing here
implements, throws there with the error memory reports, so the Worker
does not start and `wrangler deploy` refuses it. The build collects the
functions the Layer implements, which the Worker serves at `/fn/<name>`.
A Layer that cannot be built there (it waits on something asynchronous,
uses the provider beyond registering and naming, or calls an API a
Worker's global scope refuses, which workerd marks by throwing an `Error`
whose message starts "Disallowed operation called within global scope")
is built on the first `/fn/` request instead, and each `/fn/` request is
answered 500 with its error until it builds. Only `/fn/` routes wait for
it: actor routes and `/call` need no function (an actor's function calls
run in function objects, which build the Layer themselves), so they are
served at once, even while a Layer never finishes building. A `/fn/`
request waits for it at most 30 seconds (`FUNCTIONS_WAIT`), then is
answered 503 with `Retry-After: 5`, so no caller waits for ever
(`Http.provider`'s trigger waits for its 202, and reports the 503 as a
defect); the build goes on (`test/ticket22-startup.mjs`).

`POST /call` takes `{ actor, key, method, argument }`: the key is the
actor id's key (`arg:<argument as JSON>`, respelled canonically), the
argument the method's argument as JSON. It answers like Shem's
`Http.handler`: 400 for a body or argument that does not decode or a key
that does not match the constructor, 404 for an unknown actor, method or
created actor (and refuses a method that receives: one JSON request
cannot carry its elements). Every other request goes to Shem's
`Http.handler` itself, run over the actors' objects (ticket 15): calls
(`POST /<actor>/<key>/<method>`), creation (`POST /<actor>`), submission
and re-attachment (`.../<method>/receipts[/<handle>]`), and methods that
receive (NDJSON bodies), so Effect code anywhere uses these actors with
Shem's whole client API through `Http.provider(workerUrl)` (CF9,
`test/ticket15-http.mjs`). The Worker's provider for it creates an actor
with an `init` to a new object, opens a call in the actor's object
(`/call`, under a handle the Worker picks) and sends it the elements its
caller sends (`/feed`) and its interruption (`/interrupt`), and keeps a
submission in the actor's object (`/submit`), its record (elements and
end) written with the snapshot that applies it and with each that
answers it, so a receipt outlives an eviction; `/attach` reads what is
kept, then hears the rest. A re-attached caller that goes away
interrupts the invocation, and the record keeps that end (written with
the snapshot that applies the interruption), so every later attach ends
interrupted at once (ticket 20, `test/ticket15-http.mjs`'s CF5).
The routes serve functions too (ticket 23): `POST /fn/<name>` for every
function the `functions` Layer implements (not one implemented from
another definition than the actors call), each call run in a function
object of its own (`shem.fn/<digest of "http:<handle>">`), kept there as
an actor's function call is (one an eviction cuts off runs again, with
its key), its answers streamed back (`/fncall`), what its caller sends
it and its interruption sent there (`/fn`). A caller whose function
object is evicted mid-call reconnects (`/fnattach`, backing off for up to
about three minutes while the object is away): the call kept there runs
again from its start, with its key and what was sent it, and the caller
hears its real end, as a receipt re-attached would. The object names
each run (`{"run": id}`) and numbers its elements (`n`), and replays the
run under way to a caller that attaches; the Worker passes on exactly
one run's elements, each once, then that run's end, and where it cannot
(the run it had elements from was lost and another ran, or it missed an
element while away) its caller hears interruption, never two runs
spliced or a stream with a hole (`test/reconnect-streams.mjs`). The
caller of an actor's method whose object is evicted mid-call is
reconnected too (`/reattach`): the actor restored from its snapshot
goes on with the invocation, and what it answers reaches the caller; an
attach to a receipt cut off is attached again. An end answered while no
caller is connected is not lost: the end of every call or invocation a
caller waits on over a request is kept in its object's storage
(`cend:<handle>`), written with the end itself (an actor's snapshot, a
function object's forgetting the call), until the Worker has read it
(`/ackend`) or for 15 minutes, then collected by the object's alarm,
which reads only the due expiry marks (`cexp:<due>:<handle>`, sorted by
time). A caller stops reconnecting after 40 tries or 10
minutes, whichever comes first, so no reconnect outlives the end it
reads, even across further evictions. A caller that cannot reach its
object in that time hears interruption (409 over HTTP), as a caller of
an actor Golem cannot reach does; the call is not told to stop: it goes
on to its end (`test/ticket23-functions.mjs`'s CF5 and CF6,
`test/evicted-mid-call.mjs`, `test/reconnect-bounds.mjs`,
`test/reconnect-streams.mjs`).
With `Prefer: respond-async`
and `Trigger-At` (alone, now), the call goes to a function object that
keeps it in its storage with its alarm (`/fntrigger`) and is answered 202,
so `Fn.client(F).triggerAt` through `Http.provider` is kept by the Worker
(ticket 21): 400 for a time that is none, an argument that does not
decode, or a function that streams or receives.
Either form honours `Idempotency-Key`,
answers non-POST with 405 and an argument for a method without one with
400 (CF10), and interrupts the invocation when its caller cancels the
body or aborts the request. The runtime delivers the abort under the
`enable_request_signal` compatibility flag (on by default from
compatibility date 2026-11-17): set it with an earlier date.
`test/ticket4-abort.mjs` checks every route and both kinds of method
(and that without the flag the abort never reaches the object).

## Test

```sh
npm install && npm test   # type-check, esbuild bundle, then Miniflare
npm run properties        # the property suites
```

The Miniflare checks cover state, functions, actor-to-actor requests,
alarms, NDJSON streams, a harness (its model steps are streaming function
calls), recovery (a process killed mid-call; a new
one over the same storage re-runs the call, at least once, same key), and
the Worker's statuses, and a harness with a workspace (`Workspace.files`,
whose files are the workspace object's storage; a Worker has no shell).
`test/ticket4-abort.mjs`, `test/ticket8-outbox.mjs` and
`test/ticket9-functions.mjs` check that a caller's going away interrupts
its invocation, that an object evicted with sends still to go sends them
without another wire, and that a long function call completes, run once,
after its caller's object is evicted. `test/ticket14-trigger-at.mjs`
checks that a function's `triggerAt` made by a function's implementation
(Effect code in a function object) is kept there, its alarm set for its
time: it runs once, with its key, after its object is evicted or the
runtime restarts, and again if an eviction cuts it off mid-run (ticket
14). The function object builds its `functions` Layer over a provider
of its own, which keeps that `triggerAt` and offers the whole client API
(ticket 17): it reaches the actors' objects as the Worker does (a call
opens its invocation in the actor's object, a creation is an `init` to a
new one, a submission is kept there, a call triggered at a time is a
timer there), calls another function (`ShemProvider.remote`) through the
implementation the `functions` Layer built or registered, and runs the
function call again, with its key, when an object one of its operations
reached is lost mid-answer. `test/ticket17-implementation.mjs` checks an
implementation that calls an actor (the one awaiting it too), creates
one, calls another function, submits and attaches a receipt, streams,
sends elements, triggers calls and interrupts one, each answer compared
with the same implementation's on memory, and that its calls answer
after their actor's or its own function object is evicted mid-call.
`test/ticket15-http.mjs` runs `shem/test/http-receipts.ts`'s checks
against the Worker, by hand and through `Http.provider`;
`test/ticket23-functions.mjs` runs its `/fn/` checks and
`shem/test/http-trigger-at.ts`'s against the Worker: calls, keys,
errors, streams, functions that receive (both ways at once),
interruption, a call kept through an eviction, and a function's
`triggerAt` through `Http.provider` run once with its key after its
caller has gone and after a restart, and that a caller evicted mid-call
hears its call's real end. `test/evicted-mid-call.mjs` checks the same of
an actor's method, unary and streaming. `test/ticket22-startup.mjs`
checks that a missing remote function, a Layer that fails, one that dies
and one dying with its own error naming the global scope stop the Worker
starting with memory's error, that an asynchronous Layer's error answers
`/fn/` routes while actor routes and `/call` are served, and that a Layer
that never finishes leaves actor routes served and answers `/fn/` 503
after 30 seconds. `test/reconnect-streams.mjs` checks that a streaming
caller reconnecting after an eviction hears one run's elements, each
once, or interruption, and that an end its caller took is not kept.
