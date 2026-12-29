---
id: 293
title: "Cloudflare: RB-CF1 reconnected 4 s in under load; its eviction may land after its call has ended"
state: open
kind: test
area: [provider-cloudflare, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: []
resolution: null
closed_by: null
---

## Problem

Moved from ticket 143 (its scope split, the coordinator's ruling on
2026-12-28). shem-cloudflare's `test/reconnect-bounds.mjs`, in a full
`npm test` on ticket 126's merged branch beside core's `npm test`
(2026-12-25), failed RB-CF1: "it reconnected after 4164 ms, not past the
minute". Its caller heard the call's end about 4 s in, though every
reconnect was to be refused for 75 s
(`/Users/john/.tmp/t126-logs/m-cf-test-2.log`, kept in
`/Users/john/.shem-test-failures/test-2026-12-25T05-36-15-656Z-xt54Li`).
The file then passed alone on `origin/main` (0fb02c8b) and on the
branch, run at once (`base2-rb-1.log`, `m-rb-1.log`). The check drives
a function call, which ticket 126 does not dedupe.

Hypothesis (unverified): the eviction the check posts 300 ms in landed
after the call had already ended (an 800 ms call, its object slow to
start under load), so no reconnect was needed. That would make the
check's precondition a race, not a product defect.

## Expected

RB-CF1 decides by state: the eviction lands while the call is still
running, by construction (the call held open until the eviction is
seen, for example), not by a 300 ms lead on an 800 ms call.

## Plan

Confirm the hypothesis from the Worker's own record of the call's end
and the eviction (a probe, not a widened bound). Then hold the call
open on a gate the check opens after the eviction, and assert the
order.

## Done when

RB-CF1 holds its call open across the eviction by construction, a
mutant or a hand break that skips the reconnect refusal is still
caught, and Cloudflare's `npm test` passes.
