---
id: 175
title: "TAF-CF1 decides \"at once\" by a 3 s window, not by the functions Layer's being unbuilt"
state: open
kind: test
area: [provider-cloudflare]
assignee: a823b6689371f217e (next after ticket 171's core judge lands, ahead of 171's other runners)
created: 2026-12-27
updated: 2026-12-27
decisions: []
resolution: null
closed_by: null
---

## Problem

`code/shem-cloudflare/test/trigger-at-first.mjs` TAF-CF1 checks that a
`/fn/` request with a bad `Trigger-At` is refused before the request
waits for a functions Layer that is still building. It decides "before"
by a clock: `assert.ok(got.took < 3000)`, beside the 400 and its body.
In ticket 171's core-judge landing (mx-land4, 2026-12-27, on main
96d041f3 plus a change to core's `test/mutant-run.mjs` only), the
request was answered 400 with the right body, but after 3116 ms. The
check failed, and so did the verdict (kept:
`/Users/john/.shem-test-failures/test-2026-12-27T09-06-10-728Z-7vrjQL`).
A loaded machine can push any fixed window, so the check keeps breaking
verdicts.

## Expected

The law is that the header is checked before the Layer is built, and
the check observes exactly that, with no clock.

## Plan

- The functions Layer's build waits on a gate the test controls,
  instead of `Effect.never`.
- The test sends the bad `Trigger-At` (with and without
  `Prefer: respond-async`). It asserts 400 and the body while the gate
  is still closed.
- Only then does it open the gate. It then checks that the next
  request (a good one) is served, so that the gate did hold the build.
- No time window decides. The only deadline is for the 400 itself,
  derived from what it waits on and written down. It fails the check
  when the handler waits for the Layer.

The mutant: the handler awaits the Layer before it checks `Trigger-At`.
The test then waits at the closed gate until its derived deadline
fails it, and only TAF-CF1 fails. Record its exact set under ticket
171's rule.

## Done when

- TAF-CF1 holds the Layer's build on its gate and passes with no time
  window.
- The mutant fails exactly TAF-CF1, with its set recorded.
- Cloudflare's `npm test` passes.
