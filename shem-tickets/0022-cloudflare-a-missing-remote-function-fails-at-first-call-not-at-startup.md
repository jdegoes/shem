---
id: 22
title: "Cloudflare: a missing remote function fails at the first call, not at startup"
state: closed
kind: bug
area: [provider-cloudflare]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 403, 406]
resolution: fixed
closed_by: f678f29
---

## Problem

On memory, `ShemProvider.remote` naming a function nothing implements
fails the program when its Layer is built, at startup. On Cloudflare the
function object builds its `functions` Layer on its first call, so the
same mistake shows up then: calls end interrupted, with the error
logged (decision 403). Any `functions` Layer that fails to build behaves
the same way on Cloudflare.

## Expected

The mistake is reported before any call is served, as on memory; or, if
Cloudflare has no point before the first request at which a Worker can
refuse to start, that is proven and the nearest equivalent is chosen (for
example, the Worker checks the Layer on its first request of any kind
and answers every request with the build error, and `wrangler` dry runs
or the test harness catch it).

## Done when

A Miniflare test with a missing remote function sees the error before or
at the first request, the same error memory reports; or the platform
limit is proven with a reference and the guide says what happens.

## Log

- 2026-12-10: fixed. Cloudflare runs a Worker's module global scope as
  it starts (an exception there fails the start, and `wrangler deploy`,
  which starts it, refuses it), so that is the point before any request.
  `host` now builds the `functions` Layer there, synchronously
  (`Effect.runSyncExit`), over a provider that collects what it
  registers, implements and names with `ShemProvider.remote`, then
  checks each name as memory's `resolve` does. A Layer that fails, or a
  remote function or actor nothing implements, throws an `Error` whose
  message is "the functions Layer failed to build: " and memory's error
  (its own error is the cause: an `Unavailable` names its definition in
  `name`, which the runtime prints instead of the message). A Layer that
  cannot be built there, because it waits on something asynchronous
  (`AsyncFiberError`), uses the provider beyond registering and naming,
  or calls an API the global scope refuses, is built on the first
  request instead, and every request, `POST /call` included, is answered
  500 with its error until it builds (the ticket's nearest equivalent).
  The same build gives the Worker its function routes (ticket 23). Test,
  failing before and passing after:
  `code/shem-cloudflare/test/ticket22-startup.mjs` (a missing remote
  function, a Layer that fails and one that dies stop the Worker starting
  with memory's message; the control starts; an asynchronous Layer's
  error answers every request). `test/adversarial18.mjs` (a Layer that
  dies) now checks the Worker refuses to start with its error, and
  `test/adversarial79.mjs` (a 1.5 s asynchronous Layer) waits for the
  Worker's first-request build before its cut.
