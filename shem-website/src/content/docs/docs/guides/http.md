---
title: HTTP
description: Serve actors and functions over HTTP with Http.handler, call them from anywhere with Http.provider, verify webhooks, and watch every wire.
---

`Http.handler` turns actor and function definitions into a fetch handler,
so any HTTP client can call them. `Http.provider` is the other side: a
client-only provider that lets Effect code elsewhere use the ordinary
client API over HTTP. An HTTP call means exactly what the same call means
in Effect code.

```ts
const handle = yield* Http.handler(Counter, Harness.Harness, Price)
// POST /counter/<key>/next   -> JSON
// POST /harness/<key>/prompt -> NDJSON (it streams)
// POST /fn/price             -> JSON
```

`handle` is a plain `(request: Request) => Promise<Response>`, so you can
serve it with any server that speaks the Fetch API. `Http.handler`
requires the provider, and an implementation behind each definition.

## Routes and keys

| Route | Does |
| --- | --- |
| `POST /<actor>/<key>/<method>` | calls an actor's method |
| `POST /<actor>/<key>/<method>` with `Trigger-At` | triggers it at a time |
| `POST /fn/<name>` | calls a function |
| `POST /fn/<name>` with `Trigger-At` | triggers a function call at a time |
| `POST /<actor>/<key>/<method>/timers/<id>/cancel` | drops a timed trigger ([timers](#timed-triggers-cancelled)) |
| `POST /fn/<name>/timers/<id>/cancel` | drops a function's timed trigger |
| `POST /<actor>` | creates an actor, answering its key |
| `POST /<actor>/<key>/<method>/receipts` | submits a call: its receipt |
| `POST /<actor>/<key>/<method>/receipts/<handle>` | re-attaches to it |
| `GET /<actor>?limit=&after=` | lists the type's live actors ([inspection](#inspection-routes)) |
| `GET /<actor>?methods` | lists the type's methods and their Schemas ([inspection](#an-actor-types-methods)) |
| `GET /<actor>?modes` | lists the hosted implementation's modes and transitions ([inspection](#an-actor-types-modes)) |
| `GET /<actor>?permissions` | lists what the hosted implementation may call and create ([inspection](#an-actor-types-static-graph)) |
| `GET /<actor>/<key>` | shows one actor ([inspection](#one-actor)) |
| `GET /?calls&...` | lists the calls kept for later ([inspection](#kept-calls)) |
| `GET /?events&...` | follows calls as they are delivered ([inspection](#following-events)) |

The body is the argument as JSON, or no body for a method that takes none.

The key is the actor id's key, URI-encoded. For an actor found by its
constructor argument it is `arg:` followed by that argument as JSON, or
just `arg:` for a singleton:

```ts
const key = encodeURIComponent(Actor.idOf(c).key) // arg:{"start":0}
```

Keys are respelled canonically, so equal arguments name the same actor
however their JSON is spelled. A key holding `/`, `\` or a control
character may instead travel as `~` followed by its UTF-8 in base64url;
`Http.provider` sends it so, and every router reads both forms.

## Creating and receipts

`POST /<actor>` creates an actor, as `Actor.create` does. The body is the
constructor's argument; the answer is the new actor's key, which the
other routes take:

```sh
curl -X POST localhost:8080/counter -d '{"start":0}'
# {"key":"create:1f0c..."}
```

`POST /<actor>/<key>/<method>/receipts` submits a call, as `.submit` does:
the body is the argument, and an `Idempotency-Key` header becomes the
invocation's key. It answers 202 once the invocation is kept, with the
receipt, the same data `Invocation.receiptSchema` decodes:

```json
{ "actor": { "actor": "counter", "key": "create:1f0c..." },
  "method": "next", "handle": "c-8a2e..." }
```

`POST /<actor>/<key>/<method>/receipts/<handle>` re-attaches to it, as
`Invocation.attach` does, from any process: no body, answered as the
call would have been (JSON, or NDJSON if it streams). Attach as often as
you like, until the record's retention after the end has passed (a
submission's `Receipt-Retention` header, whole milliseconds, asks for
its own, up to the provider's maximum; one that is no whole number is
400); then, and for a handle never submitted or another method's, it
answers 404
with `{"error":{"_tag":"ReceiptNotFound","actor":...,"method":...,"handle":...}}`
(a stream's too), which `Http.provider` turns back into
`ReceiptNotFound`. A stream whose record goes under it after it began
(its caller's lease lapsed past the deadline) ends with that same body
as its last line, and `Http.provider` fails the call with
`ReceiptNotFound` after the elements it had. When a server restart
cuts off a function call the invocation made, the call runs again, and
the invocation hears one run only, on memory and SQLite as on Effect
Cluster and Cloudflare (on Golem the call is not run again: Golem
replays its agent's oplog, and the call goes on). So an attach to an
invocation that forwards the function's stream answers one run's
element lines, then that run's end or, when a later run began after it
had an element, an interrupted end, never elements of two runs (see
[Durability](/docs/guides/durability/)).

### Long calls: "still running"

One attach request waits at most 50 s for its end (`ATTACH_BOUND`, the
same on every provider). Past that it lets go, the invocation running
on, and answers "still running": 202 for a call that neither streams
nor receives, or as the stream's last line after the elements it wrote.

```text
POST /desk/arg:/count/receipts/c-8a2e...
202 {"running":{"elements":0,"received":0}}

POST /desk/arg:/count/receipts/c-8a2e...      (a stream)
{"element":1}
{"element":2}
{"running":{"elements":2,"received":0}}
```

Attach again until the end. Each attach gives every element again from
the first, so skip the `elements` you heard; for a method that
receives, send again what you sent after the first `received`.
`Http.provider`, `shem attach` and the MCP server's `attach` do this for
you, so a caller sees one call and never a proxy's or a provider's own
timeout. 50 s sits below the smallest common request limit (nginx's and
AWS's load balancer's 60 s; Golem cuts a handler at 300 s). The bound is
provisional.

An attached request is the invocation's call: a client that goes away
from it interrupts the invocation, as from any call. Leaving at the
bound is not going away: nothing is interrupted. The invocation then
ends interrupted, and its record keeps that end, so every later attach
answers 409 at once, never waiting.

### Cancelling a submitted call

`POST /<actor>/<key>/<method>/receipts/<handle>/cancel` interrupts the
submitted call without attaching to it, as `Invocation.cancel` does,
waits for it to end, and answers 200 with how it ended:

```sh
curl -X POST "localhost:8080/counter/$KEY/hold/receipts/$HANDLE/cancel"
# {"cancelled":true,"end":{"interrupted":true}}
```

`end` is the call's end as the wire spells it (`{"result": ...}`,
`{"error": ...}`, `{"interrupted":true}` or `{"defect": ...}`), and
`cancelled` says whether this request ended it. The law it keeps: once
it has answered, every attach of the receipt, and every attachment
still waiting, ends as `end` says. A call still running (before its
turn, mid-turn, mid-stream, parked on a request, across a restart) ends
interrupted: an attachment waiting gets 409 (a stream's, the elements it
had, then `{"interrupted":true}`), and the actor serves it no more. A
call that had ended answers its end, `cancelled: false`, and is not
changed; so does a second cancel. A handle never submitted, a receipt
rebuilt with another method or actor type, or one whose record is past
its retention, answers `{"cancelled":false,"end":{"interrupted":true}}`
and interrupts nothing (its attach answers 404, `ReceiptNotFound`).
Statuses: 400 a key that does not decode, 404 an unknown actor or
method, 405 any other HTTP method, 401 or 403 from a verifier, 501 where
the provider cannot cancel. Every router has it (`Http.handler`, an
Effect Cluster runner's port, the Cloudflare Worker, the Golem router,
which uses Shem's own interruption, not Golem's `cancel-invocation`),
and `Http.provider` sends it. From a shell:
[`shem cancel`](/docs/guides/cli/#cancelling-a-submitted-call-shem-cancel).

## Statuses

| Status | Meaning |
| --- | --- |
| 200 | result (the body is the result as JSON), or a creation's key |
| 202 | kept (`Prefer: respond-async`, `Trigger-At`), or submitted |
| 400 | a bad body or key, or a body for no argument |
| 404 | no such actor, method or function |
| 401 | an inspection route's verifier refused the request |
| 403 | an inspection route, and the router has no inspection verifier |
| 405 | not a `POST`, nor a `GET` of an inspection route |
| 409 | interrupted, or the implementation crashed (logged on the host) |
| 422 | error (the body is `{ "error": ... }`) |
| 500 | the server's own defect, or `Unavailable` and the call may have run |
| 501 | the provider cannot serve the route: `error`, `unsupported`, `instead` |
| 503 | `Unavailable` and the call did not run (`ran: false`) |

An `Unavailable` end is answered by whether the call ran, not by its
reason, on every provider, so the status alone says whether making the
call again is safe: `NotStarted` and `Exhausted` are 503, `Unconfirmed`
and anything a call it made met (`via: "callee"`) are 500. Its body is
`{ "defect": ..., "unavailable": { "kind", "name", "reason", "ran" } }`,
from which `Http.provider` rebuilds it. A 503 for `Exhausted` (the
provider's pool for calls in flight is all in use) carries
`Retry-After`, and so does one for `Deploying` (a Golem deploy across
Shem's protocol has its gate shut, [Deploys](/docs/guides/deploys/#on-golem-the-deploy-drains-first)).

A 404 names what is not there: `no actor "nosuch"`,
`counter has no method "nosuch"`, `no function "nosuch"`, or, for a path
of no route's shape, the routes there are. A 400 for an argument or key
that does not decode carries `issues` beside `error`, in Standard
Schema's shape, one per problem:

```json
{ "error": "the argument does not match the method's Schema",
  "issues": [{ "message": "Expected number, got \"x\"", "path": ["by"] }] }
```

Every Shem server, Cloudflare's and Golem's routers too, answers with
the same words. A 400 is a body that is not JSON or does not decode, a
key that does not decode, a body for a method that takes no argument, or a `Trigger-At`
that is not an RFC 3339 date-time or is sent to a method or function
that streams or receives.

The order is fixed, and every Shem server keeps it: a `GET` of an
inspection route goes to the [inspection gate](#inspection-routes); any
other request that is not a `POST` is 405; then, on any `POST`, a
`Trigger-At` header that is not an RFC 3339 date-time is 400, before the
path is read or anything is looked up, whatever the path (`POST /nosuch`
with `Trigger-At: soon` is 400, not 404). A valid `Trigger-At` is read
only on `POST /<actor>/<key>/<method>` and `POST /fn/<name>`, and
ignored on every other route.

A 202 answering `Prefer: respond-async` carries
`Preference-Applied: respond-async`, and, when the request had
`Trigger-At`, a `Trigger-At` header with the time kept, as
`Date.prototype.toISOString()` prints it. A submission's 202 carries
neither.

## Streaming

A method that emits answers with NDJSON: one line per element as it is
yielded, `{ "element": ... }`, then one line for the end, such as
`{ "result": ... }` or `{ "error": ... }`.

A client that goes away, by cancelling the stream or aborting the request,
interrupts the invocation.

### A stream on a lapsed receipt

A re-attach (`POST .../receipts/<handle>`) to a stream answers 404 when
no record is kept as it starts. Once it has answered 200, its record can
still go under it: its reader stopped reading for longer than its lease
past the record's deadline, or its provider lost the reader's place and
found the record past its deadline on reconnecting. The status has gone
out, so the stream ends with the 404's body as its last line, after the
elements it had:

```text
{"element":1}
{"element":2}
{"error":{"_tag":"ReceiptNotFound","actor":{"actor":"desk","key":"arg:"},"method":"count","handle":"c-8a2e..."}}
```

The invocation is not interrupted by this: only this reader's view of it
ended. `Http.provider` fails the attached call with `ReceiptNotFound`
after handing on those elements, as `Invocation.attach` does on every
provider (memory, SQLite, Effect Cluster, Cloudflare and Golem). Any
other client reads the last line's `_tag`: `ReceiptNotFound` there
means the record is gone, so attaching again answers 404.

## Sending elements

A method or function that receives takes its request's body as NDJSON,
read as it arrives while the answer streams back as NDJSON. The first
line is the argument, `{ "argument": ... }`, left out for a call with
none; each further line is one element, `{ "element": ... }`. To a
receipt's call, send element lines only.

```sh
printf '{"argument":{"scale":10}}\n{"element":1}\n{"element":0}\n' |
  curl -X POST --data-binary @- localhost:8080/counter/<key>/feed
# {"element":10}
# {"result":1}
```

A line that is no element ends the call with a `{ "defect": ... }` line
that says which. When the body ends, the method simply hears nothing
more: no end of input is sent, as from Effect code. Such a body streams,
so `Http.verified`, which reads a whole body before answering, cannot
check one; protect it with a fixed header instead.

## Keys and fire-and-forget

An `Idempotency-Key` header becomes the invocation's key; see
[Idempotency](/docs/guides/idempotency/).

A request with `Prefer: respond-async` to a method that does not stream is
fire and forget: it answers 202 once the server's provider has kept the
call. A client that goes away after the 202 does not interrupt it.

A method that does not stream or receive is triggered at a time with a
`Trigger-At` header on its route. The server's
provider keeps the call until it has run, as `c.add.triggerAt(...)`
keeps it there: a restart of the server before its time runs it after,
at least once, with the `Idempotency-Key`. The answer is 202 once the
call is kept. Without `Trigger-At`, `Prefer: respond-async` sends the
call now, as above.

A function that does not stream or receive is triggered the same way:
with `Prefer: respond-async`, now, and with `Trigger-At`, at that time,
kept as `Fn.client(F).triggerAt` keeps it.

`Trigger-At` is an RFC 3339 date-time, read strictly: a date, `T`, `t`
or a space, a time with seconds and an optional fraction, then `Z`, `z`
or a `±hh:mm` offset, on a real date (no leap second), whose instant
lies from 0000-01-01T00:00:00Z to 9999-12-31T23:59:59.999Z, so the
202's echo always has a four-digit year and parses again. `1`,
`Dec 24 2026`, `2026-12-24T09:00Z` and `9999-12-31T23:59:59-23:59`
(year 10000 in UTC) are 400. `Http.parseRfc3339`
is the parser, for any server to use:

```ts
Http.parseRfc3339("2026-12-24 10:00:00.5+01:00")   // 2026-12-24T09:00:00.500Z
Http.parseRfc3339("Dec 24 2026")                   // undefined
```

```sh
curl -X POST localhost:8080/counter/<key>/add -d '{"by":1}' \
  -H 'Trigger-At: 2026-12-24T09:00:00Z' -H 'Idempotency-Key: r2'
# 202, Preference-Applied: respond-async, Trigger-At: 2026-12-24T09:00:00.000Z,
# Shem-Timer: t-28e6d9de-...
# {"actor":{"actor":"counter","key":"arg:{\"start\":0}"},"method":"add","timer":"t-28e6d9de-..."}
curl -X POST localhost:8080/fn/remind -d '{"to":"ops"}' \
  -H 'Trigger-At: 2026-12-24T09:00:00Z' -H 'Idempotency-Key: r1'
# 202, Preference-Applied: respond-async, Trigger-At: 2026-12-24T09:00:00.000Z,
# Shem-Timer: t-da8a286d-...
# {"function":"remind","timer":"t-da8a286d-..."}
```

### Timed triggers cancelled

A 202 answering a `Trigger-At` carries the timer's id in a `Shem-Timer`
header, and its body is the timer's reference: where the timer is kept
and its id, `{"actor":{"actor":...,"key":...},"method":...,"timer":...}`
or `{"function":...,"timer":...}`. A `Prefer: respond-async` without
`Trigger-At` is sent now: its body is `null`, with no `Shem-Timer`. The
id is opaque and unguessable, and it is not the `Idempotency-Key` (the
same key twice makes two timers).

`POST /<actor>/<key>/<method>/timers/<id>/cancel` and `POST
/fn/<name>/timers/<id>/cancel`, no body, drop the timer if it has not
fired, and answer 200:

```sh
curl -X POST "localhost:8080/fn/remind/timers/$TIMER/cancel"
# {"cancelled":true}
curl -X POST "localhost:8080/fn/remind/timers/$TIMER/cancel"
# {"cancelled":false}
```

`{"cancelled":true}`: the timer was pending and is dropped, so its call
never runs, on that provider, after any restart, at-least-once delivery
included. `{"cancelled":false}`: it is not pending; it fired (its call
running or run), was cancelled before, or never existed. A provider that
keeps a fired timer's record may add `"fired"`, its time. A cancel never
stops a call that has begun, and exactly one of a cancel and the timer's
firing has it, so a cancel raced against the firing answers `true`
exactly when the call never runs. Statuses: 400 a key that does not
decode, 404 an unknown actor, method or function, 405 any other HTTP
method, 401 or 403 from a verifier, 501 where the provider cannot
cancel. The route names the timer's target so a router can find the
object or agent that keeps it; a timer id is never `receipts`.
`Http.provider`'s `triggerAt` answers the reference `Shem-Timer` gives,
and `Invocation.cancelTimer(ref)` sends the route. Pending timers are
listed by [`GET /?calls`](#kept-calls), each with its reference (an
actor's with that actor and key in scope). From a
shell:
[`shem timers cancel`](/docs/guides/cli/#cancelling-a-timed-trigger-shem-timers-cancel).

## Calling over HTTP from Effect code

`Http.provider(url)` is a client-only provider. Declare the definitions
hosted there with `ShemProvider.remote`, and use clients as usual:

```ts
const env = ShemProvider.remote({ actors: [Counter] }).pipe(
  Layer.provideMerge(Http.provider("https://shem.example.com")))
```

It offers the whole client API, through the routes above:

```ts
const c = yield* Actor.create(Counter)({ start: 0 })     // POST /counter
const receipt = yield* c.next.submit()                   // .../receipts
const n = yield* Effect.flatMap(Invocation.attach(Counter)(receipt), (call) => call)
const sum = yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), c.sum()))
```

A call that receives sends each element as the caller pipes it in, while
the answer streams back, so its `fetch` must send a body as it is made
(Node's does; a browser's does not over HTTP/1.1). Its `trigger` and
`triggerAt` send `Prefer: respond-async`, and a `triggerAt`, an actor's
or a function's, `Trigger-At` too. Each returns once the server answers
202 with `Preference-Applied` (and, for a time, the `Trigger-At` echo),
so the server keeps the call, not the caller's process, and a caller
that exits at once loses nothing (`Http.handler`, Cluster's runners, the
Cloudflare Worker and Golem's router all keep both). A 202 without those
headers is a defect: a server that ignores `Trigger-At` would run the
call now. It reaches actors behind
`Http.handler`, an Effect Cluster runner, the Cloudflare Worker, or the
Golem app's router. All of them serve creation, receipts and methods
that receive, and functions at `/fn/<name>`.

`Http.provider` sets no deadline of its own, as no other provider does.
Bound a wait with `Effect.timeout`: interrupting it aborts the request,
and a `trigger` the server had not yet answered may or may not have
been kept:

```ts
yield* c.add.triggerAt(at, { by: 1 }).pipe(Effect.timeout("10 seconds"))
```

The transport is the runtime's own `fetch` unless you give one. In a
Worker, a browser or Golem, that sets no deadline either. Node's
`fetch` does: it cuts an answer whose headers take 300 s, and a stream
silent for 300 s. So in Node, pass `longFetch` from `shem/node`. It has
neither limit, so a long agent turn or a quiet stream lasts as long as
its caller waits:

```ts
import { longFetch } from "shem/node"

Http.provider("https://shem.example.com", { fetch: longFetch })
```

`shem/node` is the only module that loads undici, so a Worker's or a
page's bundle never carries it. It works under Bun too. Bun's `fetch`
also ends a silent body at 300 s, and there `longFetch` turns Bun's
timeout off for each request.

Options: `fetch` (the transport) and `headers`, fixed or computed from
each request's body (for a body that streams, from its first line).

### A reset connection

A connection that is reset before any answer (a server closing a pooled
keep-alive connection as the next request goes out: `ECONNRESET`,
`EPIPE`, or Node's "other side closed") ends the request `Unavailable`,
`Unconfirmed`, `ran: true`, naming the actor or function, since the
server may have had it. It is never a raw `TypeError`.

- An attach is sent once more, on another connection: attaching again
  is always lawful, so the caller hears the invocation's end.
- A call, creation, submission, trigger or cancel is not sent again.
  Make it again under the retry law: an idempotent method, or the same
  idempotency key.

```ts
yield* c.next().pipe(Effect.catchDefect((d) =>
  d instanceof ShemProvider.Unavailable && d.reason._tag === "Unconfirmed"
    ? Effect.fail("unconfirmed" as const) : Effect.die(d)))
```

Shem's own Node servers, `shem serve`'s and a Cluster runner's HTTP
port, never reset a request a client sent on a pooled connection as
the server's idle timer ran. Node runs that timer before it reads what
arrived, so after the server's event loop stalls past it, Node's own
server destroys the connection with the request unread. Shem's servers
close an idle connection a turn later, and only if nothing came in:

```ts
const url = "http://localhost:8431/counter/a/next"
const next = () => fetch(url, { method: "POST" })
await next() // answered; fetch keeps the connection in its pool
// (the server's event loop stalls past its 5 s keep-alive timeout)
await next() // sent on the pooled connection: answered, not reset
```

Laws: a request read on a connection is answered on it; an idle
connection still closes, at its timeout and a turn, never before.

## Webhooks

`Http.verified(verify)` wraps any fetch handler so only verified requests
reach it; others get 401. `Http.hmacSha256` verifies an HMAC-SHA256
signature of the body's bytes, as most webhook senders sign:

```ts
const hooks = Http.verified(Http.hmacSha256({
  header: "x-hub-signature-256", secret, prefix: "sha256=" }))(handle)
```

A Shem client of a verified endpoint signs each request with
`Http.signHmacSha256`, which takes the same options:

```ts
Http.provider(url, { headers: Http.signHmacSha256({
  header: "x-hub-signature-256", secret, prefix: "sha256=" }) })
```

## Inspection routes

The inspection routes read what an application holds rather than call
it: `GET /<actor>` lists a type's live actors (what
[`shem actors`](/docs/guides/cli/#live-actors-shem-actors) prints), and
`GET /<actor>/<key>` shows one (what
[`shem inspect`](/docs/guides/cli/#one-actor-shem-inspect) prints), and
`GET /?calls` lists the calls kept for later (what
[`shem calls`](/docs/guides/cli/#what-is-kept-shem-calls) prints), and
`GET /<actor>/<key>/history` an actor's turns where a log of them is
kept. Live
actors are an application's data, so a router answers them only when
given an inspection verifier, and every `POST` route is unaffected by
it:

```ts
const handle = yield* Http.handler(Counter, Greet, {
  inspection: Http.bearer({ token: process.env.SHEM_INSPECT_TOKEN! }) })
```

Without one, each inspection route answers 403
`{"error":"inspection is not enabled on this server"}`; with one, it
runs under `Http.verified(inspection)`, so a request it refuses is 401.
`ShemCluster.host`'s `http` takes `inspection` beside `port`, and the
Cloudflare and Golem hosts take it as a `host` option (Cloudflare's may
be a function of the Worker's `env`, Golem's a function read at each
request, so the secret is read where secrets are).

`Http.bearer({ token })` is the verifier for them: it accepts
`Authorization: Bearer <token>` (the scheme in any case) and compares
the token in constant time; a missing, malformed or different token is
refused. A body signature such as `Http.hmacSha256` does not suit a
`GET`, whose empty body's signature is a constant anyone who saw it
could replay.

`GET /<actor>?limit=<n>&after=<cursor>` answers 200, with
`Cache-Control: no-store`:

```json
{ "actor": "counter",
  "actors": [{ "key": "arg:{\"start\":0}", "created": "2026-12-16T10:00:00.000Z",
               "active": "2026-12-16T10:05:00.000Z", "turn": 12 }],
  "next": null }
```

The actors are in key order; `limit` is 1 to 1000 (default 100);
`after` is the `next` a page answered, the last key on it, and `next`
is `null` on the last page. `created` and `active` are there where the
provider keeps or stores them, `turn` where it can be read without
waking the actor. An unknown type is 404, a bad `limit` or `after` 400.

A provider that cannot serve the route answers 501, with
`Cache-Control: no-store` and what to do instead (the command line
exits 5):

```json
{ "error": "listing actors on Cloudflare needs its account REST API: ...",
  "unsupported": "actors",
  "instead": "host({ api: ShemCloudflare.apiFromEnv }) ..." }
```

The laws: listing creates and changes nothing (no snapshot changes; on
Cloudflare, reading each object's name wakes it); following `next`
until `null` yields every actor that existed throughout exactly once;
a page never holds more than `limit`; and `created` is never later than
`active`.

### An actor type's methods

`GET /<actor>?methods` answers 200, with `Cache-Control: no-store`,
the type's methods in its definition's order, each part as its
Schema's JSON Schema (2020-12, its definitions under `$defs`), as
`shem list <actor> --json` prints them:

```json
{ "actor": "counter",
  "methods": [
    { "name": "next", "result": { "type": "number" } },
    { "name": "add",
      "argument": { "type": "object",
                    "properties": { "by": { "type": "number" } },
                    "required": ["by"] },
      "result": { "type": "number" } },
    { "name": "fail", "result": { "type": "null" },
      "error": { "type": "string", "enum": ["nope"] } }] }
```

(A `Schema.Number` also allows the strings `"Infinity"`, `"-Infinity"`
and `"NaN"`, left out here.) `argument` is left out for a method
taking none, `result` is `{"type": "null"}` for one answering none,
and `emits`, `receives` and `error` are there only where declared. The
query's other parameters are not read; an unknown type is 404. The
router answers from the definitions it serves and asks its provider
nothing, so every provider answers it alike, and `shem methods` prints
it.

The laws: the methods are the definition's, each once, in its order;
each part's JSON Schema accepts every value its Schema encodes, which
decodes back to itself; the list names exactly the methods whose call
paths [the OpenAPI document](/docs/guides/cli/#the-openapi-document)
names for the type, with the same Schemas; and reading it wakes,
makes and changes no actor.

### An actor type's modes

`GET /<actor>?modes` answers 200, with `Cache-Control: no-store`, the
modes of the implementation the router's provider hosts for the type,
in the order it declares them, and the transitions its `next` rules
state. A definition states no modes, so this is what its
implementation does:

```ts
const order = Actor.implement(Order)({
  modes: {
    cart: Schema.Struct({ items: Schema.optionalKey(Schema.Number) }),
    paying: Payment.methods.charge,
    review: Mode.make({ modes: { waiting: Schema.Boolean, checking: Card },
                        next: { checking: "waiting" }, ... }),
    paid: Schema.Void
  },
  next: { paying: { Paid: "paid", Declined: "cart" }, review: "paid" },
  ...
})
```

```json
{ "actor": "order",
  "modes": [
    { "name": "cart", "kind": "data", "modes": [] },
    { "name": "paying", "kind": "call",
      "target": { "kind": "method", "actor": "payment", "method": "charge" },
      "next": { "Paid": "paid", "Declined": "cart" }, "modes": [] },
    { "name": "review", "kind": "machine", "next": "paid",
      "modes": [
        { "name": "waiting", "kind": "data", "modes": [] },
        { "name": "checking", "kind": "call",
          "target": { "kind": "function", "name": "card" },
          "next": "waiting", "modes": [] }] },
    { "name": "paid", "kind": "data", "modes": [] }] }
```

Each mode has its `name` and its `kind`: `data` for a Schema, `call`
for a method or function it calls on entry (its `target`), and
`machine` for a `Mode.make` with modes of its own (its `modes`, at any
depth). `next` is there only where a rule states one: a mode's name,
or, for a result that is a tagged union, each tag's mode. A move a
handler makes itself, `enter(...)`, is code, not a rule, and is not
listed. A type without modes answers `"modes": []`. The modes
`GET /<actor>/<key>` names an actor in are among these, at their
depth.

The query's other parameters are not read (`?methods&modes` is the
method list); an unknown type is 404, and a router whose provider
does not host the type (an `Http.provider` pointing elsewhere) 501,
saying that only the server hosting it can answer. The router asks
its provider for the hosted implementation and nothing else, so no
actor is woken, made or changed, and every provider answers it alike.
`shem modes` prints it.

The laws: the modes are the implementation's, each once, in its
order, nested as declared; each `next` is the implementation's rule,
and a mode without a rule has none; and reading it wakes, makes and
changes no actor.

### An actor type's static graph

`GET /<actor>?permissions` answers 200, with `Cache-Control: no-store`,
what the implementation the router's provider hosts may reach:
`Actor.permissions` of it, as it is. For the order above, which
creates a shipment and sleeps from its own `calls`:

```json
{ "actor": "order", "functions": ["card"], "calls": ["payment"],
  "creates": ["shipment"], "core": ["shem.sleep"] }
```

`functions` are the functions it may call, `calls` the actor types
whose methods it may call, `creates` the actor types it may create,
and `core` the capabilities Shem itself provides that it uses (a
sleep, `shem.sleep`). Each list is sorted, with each name once,
gathered from every place a request is declared: the actor's own
`calls`, a method machine's, and its modes at every depth (the order
calls `card` from `review`'s `checking`). It is the static graph:
which actor of a type a call reaches is chosen at run time, so no key
is listed. A type that calls nothing answers empty lists.

The query's other parameters are not read (beside `methods` or
`modes`, the route is theirs); an unknown type is 404, and a router
whose provider does not host the type 501, as for the modes. The
router asks its provider for the hosted implementation and nothing
else, so no actor is woken, and every provider answers it alike.

The laws: the body is `{ actor, ...Actor.permissions(impl) }` for the
hosted implementation; each name is there once, sorted, wherever and
however often it is requested; and reading it wakes, makes and
changes no actor.

### One actor

`GET /<actor>/<key>`, the key as a call's path gives it, answers 200,
with `Cache-Control: no-store`:

```json
{ "actor": "desk", "key": "arg:\"d1\"", "turn": 4, "readable": true,
  "state": { "log": ["counted"] },
  "mode": { "name": "outer", "state": 3,
            "mode": { "name": "inner", "state": "deep", "mode": null } },
  "calls": [{ "slot": "search", "key": "q1", "target": "fn/search",
              "handle": "r-6a1f..." }],
  "serving": [{ "handle": "c-90b2...", "method": "count",
                "caller": "external" }],
  "timers": [{ "at": "2026-12-24T09:00:00.000Z", "wire": "invoke",
               "method": "count" }],
  "outbox": [] }
```

- `state` is the actor's state as its state Schema encodes it (`null`
  for none), read as stored, never decoded for show.
- `mode` is the mode it is in: its name, its state (`null` for a mode
  that is a call), and the mode active within it.
- `calls` are the requests it made that have not ended: slot, key (a
  mode that is a call: the mode's name, and `""`), target (an actor's
  id, `fn/<name>`, or `external`) and handle. A sleep is a timer, not a
  call.
- `serving` are the invocations it serves: handle, method and caller.
- `timers` are its scheduled wires, by time (`method` for a call
  triggered at a time); `outbox`, sends its provider stores and has not
  yet delivered.
- `readable` says whether the code now running can read the snapshot.
  When it cannot (a deploy changed a Schema it was written with), the
  stored tree is `state`, undivided, and `reason` says why.
- `spend`, for a loop harness only, is what its running prompts have
  spent against its limit: `unit` `steps`, `limit` its `maxSteps`, and
  each prompt it serves, by the handle `serving` lists, with the model
  steps it has taken (see [Harnesses](/docs/guides/harnesses/#spend)).

A key its constructor refuses is 400; an unknown type 404; a key never
created 404 `{"error":"no actor \"counter\" with key
\"arg:{\\\"start\\\":9}\""}`. The laws: inspecting creates and
changes nothing (a key never created stays 404, an actor's state and
turn are as they were), so inspecting twice answers the same; and on
every provider the same calls give the same `state`, `mode` and
`calls`. Cluster lists only the timers still in the actor's stored
outbox (one handed to Cluster's message storage is not shown);
Cloudflare reads the object's storage, waking it; Golem asks the
actor's agent only once Golem says the agent exists, so no agent is
made for a key never created.

### Kept calls

`GET /?calls` lists the calls the provider keeps beyond the request
that made them. It is at the root because no actor's name is empty, so
it meets no actor's route. It answers 200, with `Cache-Control:
no-store`:

```json
{ "calls": [
    { "kind": "timed", "target": { "fn": "remind" }, "handle": "ft-e4bb...",
      "status": "pending", "at": "2026-12-24T10:00:00.000Z",
      "idempotencyKey": "877b54ed-...",
      "submitted": "2026-12-17T08:17:40.962Z",
      "timer": { "function": "remind", "timer": "t-da8a286d-..." } },
    { "kind": "submitted",
      "target": { "actor": "counter", "key": "arg:{\"start\":0}",
                  "method": "fail" },
      "handle": "c-67b6...", "status": "ended", "end": "error",
      "receipt": { "actor": { "actor": "counter", "key": "arg:{\"start\":0}" },
                   "method": "fail", "handle": "c-67b6..." },
      "idempotencyKey": "...", "submitted": "...", "ended": "..." }],
  "next": null,
  "actorTimers":
   "an actor's timed calls are listed one actor at a time: give actor and key" }
```

- `kind` is `submitted` (a receipt's call), `triggered` (sent with
  `Prefer: respond-async`, or by an actor, not yet applied), `timed`
  (`Trigger-At`, or `triggerAt`, not yet run) or `open` (an invocation
  one actor serves now).
- `status` is `running`, `pending`, or `ended`, with `end`, the end's
  tag: `result`, `error`, `interrupted` or `defect`; not its value,
  which re-attaching with the `receipt` reads.
- `at` is a timed call's due time; `idempotencyKey`, `submitted` and
  `ended` are kept on every provider that lists (read where the
  platform keeps them, stored by Shem where it does not).
- `timer` is a timed call's reference while it can be cancelled
  ([timed triggers](#timed-triggers-cancelled)).
- `actorTimers` is there on a listing wider than one actor: an actor's
  timed calls are listed only with that actor and key in scope, on
  every provider, so it says where they are. An actor's timers are kept
  with it, and listing them all would wake every actor, which an
  inspection does not do. It is absent where no timed call could be
  listed (`fn`, `state=ended`, kinds without `timed`).

The query: `actor` (calls to actors of that type), `actor` and `key`
(to that actor, the key as Shem prints it, with the invocations it
serves now), or `fn` (that function's); `state`, `pending` (the
default: not yet ended), `ended` (only receipts) or `all`; `kind`,
repeatable; `idempotency-key`; and `limit` and `after` as for actors,
`after` the `next` a page answered. Timed calls come first by due time,
then the rest by handle, so paging repeats and skips nothing kept
throughout. A query it cannot read is 400 (an unknown state or kind,
`state=ended` with a kind never ended, `fn` with `key`, `kind=open`
without `key`, a key that does not decode), an unknown actor or
function 404. A provider that cannot list that scope answers 501, as
above: Golem without `cleanup`, and Cloudflare beyond one actor without
its account API token.

The laws: a triggered or timed call is listed until it has run, then
never again (an actor's in its actor's listing); a submitted one is listed,
ended, for as long as it can be
attached; listing runs, applies and removes nothing, so listing twice
answers the same; and following `next` until `null` lists every call
kept throughout exactly once.

### Following events

`GET /?events` follows the calls as they are delivered (what
[`shem events`](/docs/guides/cli/#as-it-happens-shem-events) prints),
behind the same gate. It answers 200 with an NDJSON body that stays
open, `Cache-Control: no-store`, one line per wire delivered after the
request:

```json
{"at":"2026-12-17T09:00:00.120Z","actor":"counter","key":"arg:{\"start\":0}","wire":"invoke","method":"next","handle":"c-8a2e..."}
{"at":"2026-12-17T09:00:00.124Z","actor":"counter","key":"arg:{\"start\":0}","wire":"end","handle":"c-8a2e...","end":"result"}
```

- `wire` is `init`, `invoke` (with its `method`), `call`, `element` or
  `end` (with `end`, its tag: `result`, `error`, `interrupted` or
  `defect`). Values stay out: an event says what happened, not with
  what.
- `init` marks a new actor: each creation puts exactly one, before the
  actor's first turn, whoever creates it (an actor's request, Effect
  code's `Actor.create`, `POST /<actor>`, `shem create`). An argument
  actor (`arg:...`) is not created: its first line is the first wire
  delivered to it.
- Elements and ends answered to a caller that is no actor (an HTTP or
  in-process client) are reported under the actor serving the call, so
  a call's invoke, elements and end share its actor and handle. In
  `ShemProvider.events` these carry `toCaller: true`, so a reader can
  tell them from the wires delivered to the actor.

The query: `actor` (one type) or `actor` and `key` (one actor). A
query it cannot read is 400 (`fn`, a key without its actor, a key that
does not decode), an unknown actor 404. It is `ShemProvider.events`
(below), so memory and SQLite stream it. The rest answer 501 with what
to use instead: a Cloudflare Worker's objects write every event to
their log as a line `shem-event {...}`, which `shem events --wrangler`
reads back; a Golem actor's agent's oplog records each wire delivered
to it, which `shem events <actor> <key> --golem` follows (one agent,
from when the follow begins, so not a creation: its key is new);
Effect Cluster has no stream of its events yet.

**Keep-alive.** When `?events` has sent nothing for 15 s, it sends a
blank line (`\n`). A quiet application may send no event for hours,
and a proxy or load balancer cuts a silent connection, often at 60 s
(Node's `fetch` cuts one at 300 s). Each line sent restarts the
15 s. A follow scoped to one actor counts only the lines it sends.
`shem events`, the MCP server's `events` and the console skip blank
lines; a reader of your own should too. No call needs this: every
call's answer ends within 50 s ("still running").

The laws: every line is a wire delivered after the request began, in
the order each actor received it, and following changes nothing it
observes (Shem's provider property suite runs the same model with and
without a follower and compares their outcomes and final state).

### An actor's history

`GET /<actor>/<key>/history?limit=<n>&after=<turn>` is one actor's
turns, oldest first (what
[`shem history`](/docs/guides/cli/#turn-by-turn-shem-history) prints),
behind the same gate: each turn's input wire, the wires it sent and its
state after, where the provider keeps a log of them. Golem does: its
router reads the actor's agent's oplog through Golem's REST API (with
its `cleanup` credentials)
and answers 200, `Cache-Control: no-store`, a page of turns by turn:

```json
{ "actor": "counter", "key": "arg:{\"start\":0}",
  "turns": [{ "turn": 2, "at": "2026-12-17T10:00:02.000Z",
    "input": { "wire": "invoke", "method": "add", "handle": "c-1",
               "argument": { "by": 2 } },
    "sent": [{ "to": "external", "wire": "end", "handle": "c-1",
               "end": { "result": 2 } }],
    "state": { "n": 2 } }],
  "next": null, "starts": "creation" }
```

`limit` is 1 to 1000 (default 100), `after` a turn (default 0), and
`next` the turn to ask after for the next page (`null` on the last). A
key never created is 404 (no agent is made for it); a router without
`cleanup` answers 501 naming it. The other providers keep no history:
memory, SQLite and Cloudflare keep an actor's latest snapshot (`GET
/<actor>/<key>` shows it), and Effect Cluster keeps an actor's inputs
only until Shem's collector deletes them (an hour) and none of its
states. So, once the actor and key are known (404 an unknown actor,
400 a key its constructor refuses), their routers answer 501 with
`Cache-Control: no-store`:

```json
{ "error": "ShemProvider.persistent keeps no history of an actor's turns, ...",
  "unsupported": "history",
  "instead": "shem inspect" }
```

A `POST` to the same path is still a call, of a method named
`history`.

## Mounting

`Http.mounted(prefix)` puts a handler under a path prefix, so an API and
webhooks can share one server. Requests outside the prefix get 404.

```ts
const api = Http.mounted("/api")(handle)
```

## An OpenAPI document

`Http.openApi(definitions, options?)` describes these routes as an
OpenAPI 3.1 document (`shem schema --openapi` prints the same), for
client generators, API tools and agents:

- a path for each actor's create (`POST /counter`), each method's call,
  submit and attach (`/counter/{key}/add`, `.../receipts`,
  `.../receipts/{handle}`), and each function (`/fn/greet`); one tag per
  actor and `functions`; dotted operation ids (`counter.add`,
  `counter.add.submit`, `counter.add.attach`, `fn.greet`);
- the key as a path parameter, its forms described and the
  constructor's example as its example (`arg:{"start":0}`);
- request and response bodies as JSON Schemas from the Schemas (with
  their title, description, examples and default; a Schema's
  definitions under `components.schemas`), and examples as
  [`shem describe`](/docs/guides/cli/#describing-a-target) makes them;
- NDJSON for a call that streams (a line's schema: `{element}`,
  `{result}`, `{error}`, `{interrupted}` or `{defect}`) or receives
  (`{argument}` first, then `{element}`): OpenAPI 3.1 has no schema for
  each item of a sequence, so the schema is one line's, as its
  description says;
- `Idempotency-Key` on each call and submit; `Prefer` and `Trigger-At`
  only on a call that neither streams nor receives, whose 202 carries
  `Preference-Applied` and the time kept;
- each status with its body: 200 (or 202), 400 (`error`, and `issues`
  in Standard Schema's shape), 404, 409 (`interrupted`), 422 only where
  an error is declared (`{"error": <the error's Schema>}`; a stream's
  error is a line), and 500 (`defect`).

```ts
const doc = Http.openApi([Counter, Ticker, Greet], {
  title: "counter", version: "1.0.0", servers: ["https://counter.example"] })
// JSON; doc.paths["/counter/{key}/fail"].post.responses["422"] is
// { description: "the call failed with its error",
//   content: { "application/json": { schema: { type: "object",
//     properties: { error: { type: "string", enum: ["nope"] } },
//     required: ["error"] } } } }
```

`options` are `title` and `version` (`info`; else `shem application`
and `0.0.0`) and `servers`, base URLs. The same definitions give the
same document, its keys in a fixed order. Every provider answers the
same routes, statuses and words, so one document serves memory, SQLite,
Effect Cluster, Cloudflare and Golem alike; it leaves out what only one
adds (the Worker's own `POST /call`, and its 503 with `Retry-After`
while its functions' Layer builds), and says nothing of `Http.verified`,
which the definitions do not know of.

No router serves the document: an application's API is not listed to
anonymous callers. To serve it, put it behind your own verifier:

```ts
const served = JSON.stringify(
  Http.openApi([Counter, Greet], { title: "counter", version: "1.0.0" }))
const openapi = Http.verified(partnerToken)(async () => new Response(served,
  { headers: { "content-type": "application/json" } }))
// GET /openapi.json; 401 without the token
const docs = Http.mounted("/openapi.json")(openapi)
```

## Events

`ShemProvider.events` is a stream of every wire in the process, for logging
and debugging (`GET /?events`, above, serves it, scoped):

```ts
yield* Stream.runForEach(ShemProvider.events, log)
```

:::note[Names in URLs]
Names travel as they are. An actor's name may not hold `/`, and no actor,
method or function may be named `.` or `..`; `define` refuses them.
:::

## See also

- [Command line](/docs/guides/cli/): `shem call` and the rest, over
  `Http.handler`
- [Providers](/docs/providers/)
