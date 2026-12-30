---
id: 326
title: "Cloudflare: TAF-CF1's refusal bound is a fixed 3 s"
state: closed
kind: test
area: [provider-cloudflare, tests]
assignee: agent-a823b6689371f217e
created: 2026-12-30
updated: 2026-12-30
decisions: [880]
resolution: fixed
closed_by: agent
---

## Problem

`test/trigger-at-first.mjs` TAF-CF1 claims that a `/fn/` request with a
bad `Trigger-At`, while the functions Layer is still building, is refused
at once and does not wait the Layer's 30 s (`FUNCTIONS_WAIT`). It
checked that with a fixed `took < 3000`. The request was the first one
to a fresh Miniflare, so it also paid the Worker's start: ticket 314's
verdict s314q failed it, "answered after 3154 ms", with the right answer
(400, the Trigger-At error). 314 does not touch the path: the header is
refused before the path is read.

## Expected

The bound is derived from the claim: the refusal does not wait on the
Layer, so it takes as long as a request in the same run that needs no
Layer.

## Resolution

- TAF-CF1 sends controls in the same Miniflare that need no Layer (POST
  `/call` with the same bad header, refused before its body is read),
  one first and one before each refusal checked. Each refusal is allowed
  the slowest control so far plus their spread, and is cut off there.
  The first control pays the Worker's start, so no constant stands for
  it. A refusal that waited on the Layer would take 30 s. The check
  prints the times it used (`# TAF-CF1 ...`); on a free machine the
  controls took 286, 2 and 1 ms, the refusals 2 ms, within 570 ms.
- Its mutant, `refusal-after-layer` (`test/trigger-at-first-mutants.mjs`,
  in the suite by its manifest entry), refuses a `/fn/` request's bad
  `Trigger-At` only after the Layer's wait. TAF-CF1 fails with "it
  waited on the functions Layer".
- `SHEM_TAF_SRC` names the provider source the test bundles (the
  mutants' copies); the test says which it bundled.

## Other fixed bounds of the same kind (not fixed here)

Fixed-ms upper bounds and poll windows in Cloudflare's tests that fail a
check when exceeded, found by search on 2026-12-30, each to be derived
from what its check claims:

- `ticket22-startup.mjs:158` (`w.took < 45000`), `:161`
  (`t.took < 45000`).
- `reconnect-bounds.mjs:145` (`took < 240000`), `:115` (a 20 s poll).
- `evict-cut.mjs:106` ("not within 10 s").
- `ticket9-functions.mjs:93` (a 5 s poll, "did not complete within 5 s
  of its caller's eviction").
- `leases.mjs:203` (an 11 s poll).
- `ticket14-trigger-at.mjs:115` (15 s), `:140` (6 s);
  `ticket23-functions.mjs:303` (6 s); `ticket25-actor-trigger-at.mjs:195`
  (8 s): polls for a run to be seen.
- `adversarial110.mjs:110` (12 s), `alarm-refused.mjs:116` (3 s),
  `properties-crashes.mjs:433` (8 s), `:447` (3 s),
  `properties-timers.mjs:321` (6 s), `:329` (2 s),
  `properties-refusals.mjs:430` (20 s), `:446` (3 s): polls.
- Request timeouts (`AbortSignal.timeout(<ms>)`) in 22 files, among them
  `same-key.mjs`, `ticket65-actors.mjs`, `ticket66-inspect.mjs` and
  `ticket67-calls.mjs` (three each): each fails its check when it fires.

Lower bounds (`took >= ...`) state when something may happen at the
earliest and are not of this kind.

## Log

- 2026-12-30: filed from s314q, which held on TAF-CF1 alone at
  Cloudflare (the coordinator: its own Cloudflare ticket, a small commit
  at priority ahead of 314's fresh run). Through the runner:
  trigger-at-first.mjs 5 of 5, its mutant batch caught by TAF-CF1.
