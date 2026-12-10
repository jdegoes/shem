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
| a function call | run in the calling actor's object, answering it |
| a call from outside | the Worker's `POST /call`, waiting in the object |
| a streaming method, from outside | NDJSON: each element, then the exit |
| recovery | a restored object re-runs unanswered function calls |
| function implementations | built once per object |

Sends happen after the actor's one-wire-at-a-time lock is released, so two
actors calling each other do not deadlock. What a wire sends is stored
with its snapshot, in one write: its timers, and its sends to other
actors, numbered, so an object evicted before they went sends them again
when restored and the receiver applies each once. A stream element that
arrives after its stream's end (a lower number than one already applied,
or a request the actor no longer holds) is dropped (decision 307). The
elements it sends a function call it runs are stored too, until the call
ends: a restored object re-runs the call from the start, then sends
them again (a call still running in the object's memory, the actor
restored after a refused write rather than an eviction, is left running,
not run twice). The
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
created actor. It also serves Shem's `Http.handler` routes
(`POST /<actor>/<key>/<method>`, answered as `Http.handler` answers), so
Effect code anywhere calls these actors with Shem's client API through
`Http.provider(workerUrl)` (CF9). Either form honours `Idempotency-Key`,
answers non-POST with 405 and an argument for a method without one with
400 (CF10), and interrupts the invocation when its caller cancels the
body or aborts the request. That is implemented but unproven: Miniflare
does not deliver the abort, and a deployed Worker sees a client's
disconnect only with the `enable_request_signal` compatibility flag.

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

## Not yet

- Function calls run in the calling actor's object; a Workflow or a queue
  would let long calls outlive it without waiting for its next wire.
- An evicted object sends its stored outbox again when a wire, or its
  alarm, next wakes it, not at once.
