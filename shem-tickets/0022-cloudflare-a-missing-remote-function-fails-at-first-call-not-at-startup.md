---
id: 22
title: "Cloudflare: a missing remote function fails at the first call, not at startup"
state: open
kind: bug
area: [provider-cloudflare]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 403]
resolution: null
closed_by: null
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
