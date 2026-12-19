---
id: 115
title: A spread can forge a definition, and Actor.idFor and Actor.client take it
state: open
kind: bug
area: [core]
assignee: unassigned
created: 2026-12-19
updated: 2026-12-19
decisions: []
resolution: null
closed_by: null
---

## Problem

A definition is `Actor.define`'s value: a name plus methods, each method
carrying the actor's name. A spread can make a value with one actor's
name and another's methods: `{ ...D1, name: D2.name }` (renamed) or
`{ ...D1, methods: D2.methods }` (the other's methods). `Actor.idFor`
and `Actor.client` take it.

Where it is caught today: only downstream. Either a use of the id it
makes is refused, at the start of `Actor.idFor(…)()`, or the client's
effect keeps an `ActorAvailable` requirement that no layer provides. That
second refusal names no cause.

**Evidence.** Ticket 114's A3 measurement (`SHEM_TYPES_A3_CODES=1`,
2026-12-19, dd81c2e2 with ticket 114's patch), log
`/Users/john/.tmp/t32-env/t114/a3-codes-3.out`. All 12 cases are on line
6 of the program, the mutated line. Columns are 1-based, and a span is
where the mutant is written plus, after `const X = <mutant>`, each `X`
token. No diagnostic falls inside its span.

Each case, same and narrower unless said (tsc code at column; the
mutant's span):

- Renamed, at "TestRuntime.invoke of its method": TS2345 at 77, the
  start of `Actor.idFor(…)()` passed to `rt.invoke` (span 89-113,
  119-143).
- Renamed, at "Actor.client, hosted D1": TS2345 at 49, `Effect.scoped`'s
  argument, its `ActorAvailable` requirement unmet (span 91-115).
- Renamed, at "Actor.implement, registered": TS2345 at 174, the start of
  `Actor.idFor(X)()` (span 34-58; `X` at 30, 114, 186, 192).
- The other's methods, at "TestRuntime.invoke of its method": TS2345 at
  77 (span 89-119, 125-155).
- The other's methods, at "Actor.client, hosted D1": TS2345 at 49 (span
  91-121).
- The other's methods, at "Actor.implement, registered", same: TS2345 at
  180, the start of `Actor.idFor(X)()` (span 34-64; `X` at 30, 120, 192,
  198).
- The other's methods, at "Actor.implement, registered", narrower:
  TS2345 at 159 (the position's own `cx.succeed(3)` against `Literal(2)`),
  then TS2345 at 180 (span as above).

A3 prints these 12 as a known cause naming this ticket (`a3Known`):
neither catches nor harness errors.

## Expected

A design decision for John. The options:

- (a) Definitions are nominal. Only `Actor.define` makes one, by a brand
  that a spread loses (as `Implemented` does for implementations), and
  the 12 are refused at the call that takes the definition.
- (b) A renamed definition is a legitimate value. The conflict is checked
  where two definitions of one name meet (hosting or registration), with
  a clear message there.
- (c) Leave it as is, and document that a definition's identity is
  checked where it is used.

The coordinator leans to (a): Shem's identity is the definition, and a
forged one shouldn't type-check. (The coordinator's lean, not a
decision.)

## Plan

1. John chooses (a), (b) or (c).
2. (a) or (b): make the change, measure A3 again
   (`SHEM_TYPES_A3_CODES=1`), move the 12 from `a3Downstream` to
   `a3Expected` with their own refusals, and drop the known cause. (c):
   document the limit in the guide and record it in A3 as a documented
   limit.

## Done when

- A3 has no known cause for this ticket: the 12 are refused at the call
  (a), refused where the definitions meet (b), or a documented limit
  (c), with the guide updated to match.
