---
id: 509
title: "shem dev: the front passes on its version's hop-by-hop headers, so a `connection: close` request is told keep-alive"
state: closed
kind: bug
area: [shem, cli]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-459
---

## Problem

`shem dev`'s front forwards each request to the version running
(`code/shem/src/shem/cli/versions.ts`, `forwarded`). It drops the
request's hop-by-hop headers (`host`, `connection`, `keep-alive`,
`transfer-encoding`). It returns the version's `Response` as it is,
though. `listening` in `code/shem/src/shem/cli/serve.ts` then writes
every header of that response with
`res.writeHead(response.status, Object.fromEntries(response.headers))`.
That includes the version's own `connection: keep-alive`,
`keep-alive: timeout=5` and `transfer-encoding: chunked`.

So a client that sends `connection: close` is answered with
`connection: keep-alive`, and Node's HTTP agent keeps the socket. The
front's server took the request's `close`, and it answers the next
request on that socket with a bare 400 (`connection: close`, no body).

Found by ticket 508, whose console tests send `connection: close` on
every fetch. A test proxy in `test/integration/tui/host.test.ts`
passed the header on to `shem dev`. Each read after the first four
came back as a 400.

Probe, on main 18ca559c9: Node's `http.request` with the default
agent and `headers: { connection: "close" }`. Three reads at once, to
a fixture `shem dev`, then the same three again:

```text
/counter?limit=2 200 "keep-alive" reused=false ...
/cart?limit=3 200 "keep-alive" reused=false ...
/counter?methods 200 "keep-alive" reused=false ...
/counter?limit=2 400 "close" reused=true
/cart?limit=3 400 "close" reused=true
/counter?methods 400 "close" reused=true
```

Without the header, all six are 200. A plain `node:http` server
probed the same way closes each connection, and nothing is reused.
Unverified: whether `shem serve` and the other providers' fronts
have the same shape. `serve.ts`'s `listening` is shared. A handler
that answers with a fetched `Response` would pass its headers on too.

## Expected

A request that says `connection: close` is answered with
`connection: close`, and its connection is closed. No response from
the front carries another hop's `connection`, `keep-alive` or
`transfer-encoding`.

## Plan

- In `listening`, write the response without its hop-by-hop headers
  (RFC 9110 7.6.1: `connection`, the headers it names, `keep-alive`,
  `transfer-encoding`, `upgrade`, `te`, `trailer`,
  `proxy-connection`). Node's server then sets its own.
- Test first: the probe above against `shem dev`, in Shem's tests.

## Done when

- The probe's second round answers 200 with `connection: close`, and
  no socket is reused.
- A Shem test holds that, and it failed before the change.

## Log

- 2027-01-01: filed by console-no-keepalive (ticket 508) from the
  host test's failure and the probe above.
- 2027-01-01: agent-459: fixed at the shared front code. New
  `internal/hop-by-hop.ts` drops `Connection`, the headers it names,
  `Keep-Alive`, `Transfer-Encoding`, `TE`, `Trailer`, `Upgrade` and
  `Proxy-*`, both ways (RFC 9110 7.6.1). `listening` (`shem serve` and
  `shem dev`) and Cluster's HTTP port use it for each response they write
  and each request they hand on. Node's server then sets its own
  `Connection`, and its own `Transfer-Encoding` on a streamed answer.
  `shem serve` had the same fault: its answers carried `keep-alive` too.
  Tests, each with the ticket's probe (`test/hop-probe.ts`, a keep-alive
  agent of its own per probe): HB0 to HB2 (`test/hop-by-hop.ts`, on
  `listening`, HB0 a plain server writing a fetched response's headers
  as a control), SERVE-HB1 (`cli-serve.ts`), DEV-HB1 (`cli-dev.ts`) and
  Cluster's CHB1 (`shem-cluster/test/hop-by-hop.ts`). Before the change,
  HB1, HB2, SERVE-HB1 and DEV-HB1 failed: the first round was told
  `keep-alive`, and the second was answered 400 on reused sockets. After
  it, all pass. CHB1 passed before too: Cluster's handler makes its own
  responses, with no other hop's headers. Mutant `hops-passed-on`
  (`test/hop-by-hop-mutants.mjs`) fails exactly HB1 and HB2.
- 2027-01-01: agent-459: the other fronts, checked by reading the code.
  Neither forwards a hop-by-hop header, so neither takes the filter. The
  Cloudflare Worker (`shem-cloudflare.ts`) answers only with responses
  it builds: `Http.handler`'s, and its own `new Response`s, which set
  `content-type` and Shem's headers. `keepAcks` wraps one of those again
  with its own headers. It reads the answers of the Durable Objects'
  `fetch` and answers anew, never passing one on. Golem's router
  (`shem-golem.ts`, one `HttpRouter.define` route behind Golem's
  gateway) answers with `HttpServerResponse`s it builds (`respond`,
  `chunked`: a status and a content type). It reaches actors by RPC,
  not HTTP. Its REST reads (listing, oplog) are parsed, not passed on.
  Its one `Request` built from a request's headers goes only to
  `inspectionGate`, which reads `authorization`. Neither sets
  `Connection`, `Keep-Alive`, `Transfer-Encoding`, `TE`, `Trailer` or
  `Upgrade`. The connection on those two is the Workers runtime's and
  Golem's gateway's. What either does with hop-by-hop headers a handler
  sets was not checked (unverified), and no Shem code sets any.
- 2027-01-02: agent-459: `origin/ticket-509` was rewritten by a
  force-push twice, each time with a rebased commit, where a new branch
  name was the rule. First, at 2027-01-01 23:54:24 EST, it went from
  c5506bb3a to fbd92d807 (the first rebase onto main). Then, at
  2027-01-02 02:51:48 EST, it went from fbd92d807 to 4eb442812 (the
  rebase onto main with the `package.json` steps conflict resolved).
  Nothing was lost: each earlier commit is kept in agent-459's
  worktrees. The branch stays at 4eb442812, and any later rebase goes
  on a new branch name.
