---
title: Cloudflare
description: Run Shem actors as Durable Objects behind a Worker, with alarms for timers and NDJSON streams for callers outside.
---

The Cloudflare provider runs each Shem actor as a Durable Object, behind a
Worker that serves Shem's HTTP routes. It lives in `shem-cloudflare`
and is tested on Miniflare (workerd, locally).

```ts title="src/worker.ts"
import { host } from "./shem-cloudflare.js"
import { counter, desk, price } from "./app.js"

const { ShemActor, worker } = host({
  actors: [counter, desk], functions: price })
export { ShemActor }
export default worker
```

Bind the Durable Object namespace as `SHEM` with class `ShemActor`.

## How Shem maps onto Cloudflare

| Shem | Cloudflare |
| --- | --- |
| an actor (definition `D`, key `k`) | Durable Object `ShemActor` named `D/k` |
| one input to an actor | a `/deliver` fetch, one at a time per object |
| the actor's state and routes | the object's storage, every wire |
| a request to another actor | a fetch to its object, sent outside the lock |
| a timer (`Timer.Sleep`) | the object's alarm (a stored list of due wires) |
| a function call | run in the calling actor's object, answering it |
| a call from outside | the Worker's `POST /call`, waiting in the object |
| a streaming method, from outside | NDJSON: each element, then the exit |
| recovery | a restored object re-runs unanswered function calls |
| function implementations | built once per object |

## Sends and recovery

Sends happen after the actor's one-wire-at-a-time lock is released, so two
actors calling each other do not deadlock. What a wire sends (its timers,
and its numbered sends to other actors) is stored with its snapshot in one
write. An object evicted before they went sends them again when restored,
and the receiver applies each once.

A function call runs in the calling actor's object. A restored object
re-runs an unanswered call from the start, at least once, with the same
idempotency key.

## Hosting

`host` takes `actors` and `functions`, and refuses any other key. It
returns the Durable Object class `ShemActor` and the `worker` to export.

Its types check that the program is whole: `functions` implements every
function the actors call, and every actor type they create or call is
among `actors`, since every actor type lives in this Worker's one
namespace.

:::caution[Calls the types cannot see]
A handler's trigger (`trigger.<call>(…)`) names a declared call, so it is
checked as a request is. A call triggered through the foundation (`Core`'s
`request(id).m(…).trigger()`, with no call to await it) leaves no trace in the
actor's types, and neither does a harness's workspace. Host the actor types
such calls reach yourself: `Workspace.files` beside a harness whose instances
have a workspace.
:::

## Callers outside

The Worker answers two forms:

- `POST /call` with `{ actor, key, method, argument }`.
- Shem's `Http.handler` routes, `POST /<actor>/<key>/<method>`, answered as
  `Http.handler` answers them.

So Effect code anywhere calls these actors through
`Http.provider(workerUrl)`, and the routes answer `Prefer: respond-async`.
Either form honors `Idempotency-Key`, answers non-POST with 405, and
answers 400 for a body, argument or key that does not decode and 404 for
an unknown actor, method or created actor. Functions are not served at `/fn/<name>`.

A caller that cancels the body or aborts the request interrupts the
invocation. That is implemented but unproven: Miniflare does not deliver
the abort, and a deployed Worker sees a client's disconnect only with the
`enable_request_signal` compatibility flag.

## Workspaces and harnesses

A harness runs here: its model steps are streaming function calls. A
Worker has no shell, so a harness with a workspace uses `Workspace.files`,
whose files are the workspace object's storage. For a real shell, reach a
sandbox with `WorkspaceRemote`; see [Workspaces](/docs/guides/workspaces/).

## Limits

Some of these are platform limits, which stay; the rest are bugs being
fixed. [What differs between providers](/docs/providers/#what-differs-between-providers)
says which.

- Function calls run in the calling actor's object, so a long call cannot
  outlive it.
- An evicted object sends its stored outbox again when a wire, or its
  alarm, next wakes it, not at once.
- A snapshot, or a large wire, is stored in chunks of at most 60,000
  characters; a write the storage still refuses drops the wire, and its
  caller hears interruption.
- A sleep that would end past the start of 2189, as far as Cloudflare's
  alarms reach, never ends.

## Test

```sh
npm install && npm test   # type-check, esbuild bundle, then Miniflare
npm run properties        # the property suites
```

## See also

- [Providers](/docs/providers/)
- [HTTP](/docs/guides/http/)
