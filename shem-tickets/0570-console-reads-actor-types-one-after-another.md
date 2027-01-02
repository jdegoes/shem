---
id: 570
title: "Console: the actor list and counts read each type one after another"
state: closed
kind: bug
area: [console]
assignee: a35b1
created: 2027-01-02
updated: 2027-01-02
decisions: [1299]
resolution: fixed
closed_by: t570
---

## Problem

`LoadActors` (`src/core/actor-list.ts`) and `ActorCounts`
(`src/core/frame.ts`) read the connection's types serially: each type's
first page waits for the one before it. Against a remote server, with a
round trip of R, the list's first frame waits at least one round trip
per type, N × R, and the counts another N × R. It happens again at
every reload. This predates ticket 520, which kept the order (ticket
569's Log).

## Expected

The types' first pages are read concurrently, with a bound (for
example 8 at once), so the chain is one page per type in depth, not N.
Each type is still read and reported on its own (decision 1266), and
the rows keep the connection's order of types. `MAX_ROWS` and
`MAX_COUNTED` still bound what is kept, and the `more` and `capped`
notes stay the same.

## Done when

- Fail-first, on main: an integration case over a server that counts
  requests and answers each after a fixed delay asserts the longest
  chain on the list's read and on the counts' read: 1 request deep for
  the types' first pages, with N types. It fails on main with N.
- The list's rows, `more`, `unread`, and the counts' `capped` and
  `unread` are unchanged over the unit and integration cases that
  cover them today.
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-02: filed by the console lead from ticket 569's code read. It
  doesn't explain 569's Intel start. The timing test's server is local,
  where the chain costs under a millisecond.
- 2027-01-02: taken on t570. Built (decision 1299): `firstPages` in
  `src/core/client.ts` reads the types' first pages in batches of 8
  (`TYPES_AT_ONCE`), each as its own result. The next batch is read
  only when the reader reaches it. LoadActors and ActorCounts take
  the pages in the connection's order, as the serial loop did: the
  same room, `more`, `unread`, `capped` and stop, with each type's
  later pages in turn. The list asks for each first page as much as
  its cap allows and cuts it to the room left.

  The cost is reading ahead. A reader that stops early (10 000 rows,
  or the counts' cap) has read up to 7 first pages of its batch for
  nothing, never the next batch's. 8 keeps the chain at 1 up to 8
  types and the waste at 7. Reading every type at once would waste
  all the types past the stop.
- 2027-01-02: fail-first, under the suite lock, with the same command
  each time: `vitest run --project integration
  test/integration/start-chain.test.ts`. 569's case now asserts a
  chain of 1, and four new cases take each reader alone over 3 types
  (chain 1) and 10 types (chain 2).
  - On main's src, exit 1, 5 failed. Both readers at once had a chain
    of 3. Each reader alone had a chain of 3 over 3 types and 10 over
    10.
  - At the fix, the control, exit 0: 6 of 6 passed.
- 2027-01-02: `test/unit/type-reads.test.ts` keeps main's serial
  loops verbatim as the model. It checks that both readers give the
  same results over every shape:
  - 1, 2, 3 and 9 types;
  - sizes 0, 2, 999, 1000, 1001, 2500, 10 000 and 10 001;
  - failing on the first page or a later one;
  - six list limits.

  A coverage check holds that each class was met: more, all, cut at
  the limit, unread, a failure past the stop not read, all failed,
  capped, and types past the cap not counted. Further cases check:
  - at most 8 reads in flight, and 8 reached, over 20 types;
  - a stop at the cap reads only the first batch's 8 first pages;
  - an interrupted reader interrupts all 8 reads in flight and leaves
    none running.

  Mutants, one after another under the lock, against a control of
  the same command (the unit file alone, exit 0, 5 of 5):
  - the list's first page never cut to the room: exit 1, the
    equivalence case failed (`[{"n":2},{"n":999}], limit 500`: 502
    rows, not 500);
  - `firstPages` reading 100 at once: exit 1, the in-flight, waste
    and interrupt cases failed (20 reads in flight, not 8).

  The unit tier passed through the runner, exit 0, 896 tests. The
  first try failed host-free.test, which rejects the word `window` in
  the core, so the batch is called `batch`.
- 2027-01-02: through the runner, `--changed origin/main` exit 0 (unit,
  integration, web, tui and parity passed), then `--properties
  --changed origin/main` exit 0 (every tier chosen passed).
- 2027-01-02: rebased on main e25fd62fd, whose `connect.test.ts` change
  reaches 570 by imports (`src/web/server.ts` imports `client.ts`,
  `actor-list.ts` and `frame.ts`; decision 1203). At fec3dd07b, after
  the build (core build, reinstall, tsc), `vitest run --project
  integration test/integration/connect.test.ts` alone, under the suite
  lock: exit 0, 6 of 6 passed. Rebased again on main 7a789f710, whose
  `events.test.ts` change (ticket 639) reaches 570 by imports too: at
  24b6b6cb3, the same way, `test/integration/events.test.ts` alone,
  exit 0, 5 passed and 4 todo.
