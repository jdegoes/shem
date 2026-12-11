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
| a streaming method, from outside | NDJSON: each element, then the exit |
| a receipt's record | the actor's object, with its snapshot |
| `triggerAt` in a function | the function object's storage and alarm |
| sends not yet gone | stored with the snapshot; an alarm sends them |
| recovery | a function object re-runs the calls it lost |
| function implementations | built once per function object |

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
interruption) and leaves the actor as stored.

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
against the Worker, by hand and through `Http.provider`.
