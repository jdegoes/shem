---
title: Golem
description: Run Shem actors and functions as Golem agents inside a component built with the Golem Effect SDK, recovered by Golem itself.
---

The Golem provider runs Shem actors and functions inside a Golem component
built with the Golem Effect SDK. Each actor becomes a Golem agent, and
Golem's own recovery and retries keep it durable. It lives in
`shem-golem`, as a Golem application.

```ts title="src/main.ts"
import { host } from "./shem-golem.js"
import { counter, desk, price } from "./app.js"

host({ actors: [counter, desk], functions: price })
```

## How Shem maps onto Golem

Golem runs one invocation per agent at a time and recovers agents itself:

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
| `Budget` | quota tokens |
| an actor in another component | the same agent shape, reached by name |
| recovery, retries | Golem's own |

## Hosting

`host` takes:

| Option | Meaning |
| --- | --- |
| `actors` | the actor implementations this component hosts |
| `functions` | a Layer implementing every function the actors call |
| `scope` | this component's name among several hosting Shem |
| `http` | a mount path (say `/shem`) for an HTTP router |

`host`'s types check that `functions` implements every function the
actors call and needs at most Golem's host services. Actors they create may
live in another component.

Each function call runs in its own `ShemFunction` worker agent, so the
`functions` Layer is built per call: keep state in actors or Golem
services, not in a function's Layer. Its build may not fail.

## Callers outside

Golem's CLI invokes actors through a `ShemCall` agent:

```sh
golem agent invoke -L 'ShemCall("c1")' \
  invoke counter 'arg:{"start":5}' next ''
# "{\"_tag\":\"Success\",\"value\":6}"
golem agent invoke -L 'ShemCall("c2")' \
  stream ticker 'arg:' count '{"to":3}'
# one line per element as it arrives, then the exit
```

With `host({ ..., http: "/shem" })`, the `ShemHttp` router serves Shem's
HTTP routes (`POST /shem/<actor>/<key>/<method>`). Deploy it in
`golem.yaml`. Effect code anywhere then calls the actors through
`Http.provider(url)`.

:::caution[Through the router]
A durable agent's stream does not pass to the router, so a streaming
method's elements arrive with its end. Outside callers cannot pass their
own idempotency key, interrupt, or send elements.
:::

## Permission cards

Each actor agent type runs under a least-privilege card derived from the
whole application: it may invoke `deliver` only on the actor types it
requests, creates or is requested by, invoke the function worker only if
it calls functions, and push to inboxes only if it streams. `npm run
cards` prints the cards for `golem.yaml`.

A handler's trigger (`trigger.<call>(…)`) names a declared call, so the actor
type it reaches is among the actor's permissions. A call triggered through the
foundation (`Core`'s `request(id).m(…).trigger()`, with no call to await it) is
not, so a component lists the types such calls reach, or Golem denies them.

## Policies and budgets

Shem's own policies (`Policy.retry`, timeouts) run inside the function
worker. A function definition may also name a Golem host retry policy in
its `meta`:

```ts
const Price = Fn.define("price", {
  argument: { item: Schema.String }, result: Schema.Number,
  meta: { golem: { retry: Retry.NamedPolicy.named("price-transient",
    Retry.Policy.exponential(Duration.millis(100), 2).maxRetries(3)) } }
})
```

That policy governs what Golem retries, such as traps. An implementation's
own failure is the call's outcome; to retry it, use `Policy.retry`.

`budget` provides Shem's `Budget` over Golem quota tokens: give it to
function implementations and declare the resource in `golem.yaml`.

## Several components

Every Shem actor agent has the same shape, so a component reaches actors
hosted by another by name, and ids stay location transparent. Each
component names its helper agents with a `scope`:
`host({ actors, scope: "other" })` gives `ShemOtherCall`,
`ShemOtherFunction` and `ShemOtherInbox`.

## Workspaces and harnesses

A harness runs here: its model steps are streaming function calls. No shell
runs in a component, so a harness with a workspace uses `Workspace.files`,
whose files are the workspace agent's state. For a real shell, reach a
sandbox with `WorkspaceRemote`; see [Workspaces](/docs/guides/workspaces/).

## Limits

Some of these are platform limits, which stay; the rest are bugs being
fixed. [What differs between providers](/docs/providers/#what-differs-between-providers)
says which.

- Golem compares agent names in kebab-case, so `counter` and `Counter` are
  one name; `host` refuses two such actor types in one component.
- An actor whose key would make an agent id over 512 bytes is hosted by an
  agent keyed by the key's SHA-256.
- A receiving function polls its input agent every 50 ms while elements
  arrive, backing off to once a second.
- Each call leaves its helper agents behind; nothing deletes them yet.
- `effect` is pinned to the Golem Effect SDK's version, 4.0.0.

## See also

- [Providers](/docs/providers/)
- [Policies](/docs/guides/policies/)
