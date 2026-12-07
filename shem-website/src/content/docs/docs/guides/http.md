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

| Route | Calls |
| --- | --- |
| `POST /<actor>/<key>/<method>` | an actor's method |
| `POST /fn/<name>` | a function |

The body is the argument as JSON, or no body for a method that takes none.

The key is the actor id's key, URI-encoded. For an actor found by its
constructor argument it is `upsert:` followed by that argument as JSON, or
just `upsert:` for a singleton:

```ts
const key = encodeURIComponent(Actor.idOf(c).key) // upsert:{"start":0}
```

Keys are respelled canonically, so equal arguments name the same actor
however their JSON is spelled. A key holding `/`, `\` or a control
character may instead travel as `~` followed by its UTF-8 in base64url;
`Http.provider` sends it so, and every router reads both forms.

## Statuses

| Status | Meaning |
| --- | --- |
| 200 | result (the body is the result as JSON) |
| 202 | sent, with `Prefer: respond-async` |
| 400 | a bad body or key, a body for no argument, or a method that receives |
| 404 | no such actor, method or function |
| 405 | not a `POST` |
| 409 | interrupted |
| 422 | error (the body is `{ "error": ... }`) |
| 500 | defect |

A 400 is a body that is not JSON or does not decode, a key that does not
decode, a body for a method that takes no argument, or a method that
receives elements.

## Streaming

A method that yields answers with NDJSON: one line per element as it is
yielded, `{ "element": ... }`, then one line for the end, such as
`{ "result": ... }` or `{ "error": ... }`.

A client that goes away, by cancelling the stream or aborting the request,
interrupts the invocation. Methods that receive elements are refused with
400: elements cannot be sent over one request.

## Keys and fire-and-forget

An `Idempotency-Key` header becomes the invocation's key; see
[Idempotency](/docs/guides/idempotency/).

A request with `Prefer: respond-async` to a method that does not stream is
fire and forget: it answers 202 once its invocation is sent to the actor.
A client that goes away after the 202 does not interrupt it.

## Calling over HTTP from Effect code

`Http.provider(url)` is a client-only provider. Declare the definitions
served there with `ShemProvider.remote`, and use clients as usual:

```ts
const env = ShemProvider.remote({ actors: [Counter] }).pipe(
  Layer.provideMerge(Http.provider("https://shem.example.com")))
```

It supports calls and streams, keys and interruption, but not `create`,
receipts or receiving methods. Its `trigger` and `schedule` send
`Prefer: respond-async`. It reaches actors behind `Http.handler`, an
Effect Cluster runner, the Cloudflare Worker, or the Golem app's router.

Options: `fetch` (the transport) and `headers`, fixed or computed from
each request's body.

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

## Mounting

`Http.mounted(prefix)` puts a handler under a path prefix, so an API and
webhooks can share one server. Requests outside the prefix get 404.

```ts
const api = Http.mounted("/api")(handle)
```

## Events

`ShemProvider.events` is a stream of every wire in the process, for logging
and debugging:

```ts
yield* Stream.runForEach(ShemProvider.events, log)
```

:::note[Names in URLs]
Names travel as they are. An actor's name may not hold `/`, and no actor,
method or function may be named `.` or `..`; `define` refuses them.
:::

## See also

- [Command line](/docs/guides/cli/): `shem run` calls over `Http.handler`
- [Providers](/docs/providers/)
