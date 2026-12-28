---
id: 281
title: "ADV79-1 times a memory sleep from when its caller hears of it, so a loaded run reads it short"
state: closed
kind: test
area: [core, provider-memory, tests]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-27
updated: 2026-12-27
decisions: [261, 836]
resolution: fixed
closed_by: "(#281)"
---

## Problem

ADV79-1 (`code/shem/test/adversarial79.ts`) failed in core's `npm test`
at ticket 118 F2's landing (2026-12-27, load about 17): "the 200 ms
sleep lasted 139 ms, after a 1089 ms burst: it counted from the burst's
start" (log kept in
`/Users/john/.shem-test-failures/test-2026-12-27T22-30-18-789Z-Iq5mik/adversarial79.log`).
Ticket 143 had seen it once before, on 2026-12-25, on a change that
touched only `Http.ts` ("157 ms, after a 410 ms burst"). This ticket
takes over ticket 143's ADV79-1 part.

F2's change does not reach the burst clock. Its diff to
`internal/local.ts` only moves shared helpers and three strings into
`call-table.ts`, on the paths of function calls one per key. `burstNow`,
`SLOW_DELIVERY`, the drain loop and host.ts `begin` are main's. ADV79-1
calls no function. Run alone on main (f908cb6d), the file passed three
times out of three.

### Which hypothesis

Ticket 143 left two, unverified. (1) The burst clock is stale when the
sleep starts, so the sleep is short. (2) The caller hears the element
`go` emits late, which shortens what the check measures, not the sleep.

The probe recorded state in single runs on main, without a failure
(logs `/Users/john/.tmp/t126-logs/adv79-probe/run-1.jsonl` and
`run-2.jsonl`). It noted the timer's `at`, `processNow`, the
transport's `now()` and `Date.now()` in `begin`, each delivery's start
with `burstNow`, the timer's firing, and the test's own times:

- **Run 1:** the timer's `at` was 200 ms past `Date.now()` at `begin`,
  and the clock was 0 ms behind there. The most it was behind at any
  delivery's start was 5 ms. The element was delivered 1 ms after the
  sleep was set and heard 1 ms after. The sleep measured 204 ms.
- **Run 2:** `at` was 199 ms ahead and the clock 1 ms behind at
  `begin`, at most 5 ms at any delivery's start. The element was
  delivered at once and heard 1 ms after. The sleep measured 201 ms.

The records cannot show a stall, since none happened. The code path
settles it:

- **The clock.** `transport.now()` is `burstNow`, which the drain sets
  when it starts and reads again after each delivery once more than
  `SLOW_DELIVERY` has passed since its last reading, and after a
  function's answer. So when a turn reads it (`process`: `processNow`),
  it is at most 5 ms behind the end of the delivery before. Between that
  end and the turn's reading the drain runs only its own few statements.
  That is the same kind of window every provider has between reading
  its clock for an input and setting the sleep within the turn (Cluster,
  Cloudflare and Golem read `Date.now()` once per input). A stall within
  either window delays the sleep's start on every provider alike. So
  hypothesis 1 does not hold as a memory defect: the clock is read again
  as decision 261 says, and a sleep counts from within `SLOW_DELIVERY` of
  its turn.
- **The measurement.** The check timed the sleep from `began`, when its
  `Ch.runForEach` heard the element. A caller hears what a drain
  delivered only after the drain ends (`notify`, "told after the drain,
  never inside it"), and then through its fiber's scheduling. Neither
  is part of the sleep. A stall anywhere there, after the sleep had
  started, shortened the sleep as measured by that much. So hypothesis 2
  holds: a 61 ms stall after the sleep started reads as a 139 ms sleep.
  That window is not bounded by the runtime.

## Expected

The check fails exactly when a sleep counts from before its turn by
more than `SLOW_DELIVERY`, decision 261's bug, and never because its
caller heard of the sleep late. Its 190 ms bound stays.

## Plan

Time the sleep from a point the runtime fixes: the store's write of the
worker's last turn. The runtime makes that write within the worker's
delivery, before it delivers the worker's answer to the chain, and so
before the turn that starts the sleep. That turn reads the burst clock
after the write, when the clock is at most `SLOW_DELIVERY` behind it. So
a sleep that lasts its length ends at least 195 ms after the write, and
one counted from the burst's start ends about 200 ms before it.

The check runs on the in-memory runtime over a store in memory that
notes the time of each write of the worker's turns: `ShemProvider.persistent`,
whose burst clock is `ShemProvider.memory`'s. Its writes complete at once,
so the burst stays one drain. A mutant batch,
`test/adversarial79-mutants.mjs`, is added to core's `npm test`:

- **`burst-clock-unread`:** the clock is never read again after a
  delivery. It is caught by ADV79-1 in its words, "it counted from the
  burst's start", and fails exactly `ADV79-1 memory`.
- **The self-test:** the clock is not read again after a function's
  answer. ADV79-1 never meets that case, so it must be reported not
  caught.

## Done when

- ADV79-1 times the sleep from the worker's last write, with its bound
  unchanged.
- The mutant batch is in core's `npm test` and passes.
- Core's `npm test` passes in the landing verdict.

## Log

- 2026-12-27: the mutant run alone (a copy of `dist`, removed after)
  failed ADV79-1 with "the 200 ms sleep lasted 3 ms from the worker's
  last write, after a 451 ms burst: it counted from the burst's start",
  and passed ADV79-2. Its exact set, `ADV79-1 memory`, is read from that
  run.
