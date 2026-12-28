---
id: 284
title: "Golem: trigger-at-kept races a read against its timed call's time, and fails under load"
state: closed
kind: test
area: [provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2026-12-28
updated: 2026-12-28
decisions: [833]
resolution: fixed
closed_by: decision 833
---

## Problem

`scripts/trigger-at.mjs`'s `trigger-at-kept` checked that a timed call
runs at its time by reading the note's log before that time. `plan`
asks for the call 9 s on. The check then read its caller's oplog until
the run of `plan` had finished, then the note's log, and refused itself
when those reads ended more than 8.5 s after it asked:

```text
not ok - trigger-at-kept: too slow to check before its time: its log
read 8824 ms after the plan was asked for, its time 9000 ms after (a
bound for a server running nothing else)
```

That failure came from ticket 279's verdict, s279b's shared part, on
2026-12-28, at a load of about 10. It says nothing of the call, only
that the reads lost a race against a fixed lead. Under the no-load-gate
rule a check cannot depend on a quiet machine.

## Expected

The check's verdict does not depend on how fast its own reads are.

## Plan

Judge the run after the fact from the server's own times. Once the
timed run has ended, read both workers' oplogs:

- the run of `plan`, by its tag, without the note's key (decision 688);
- the note's run, by its key, exactly one.

The note's run must begin no earlier than `plan`'s run's start plus the
delay, since `plan` reads its clock inside that run. It must also begin
after `plan`'s run finished. The lead stays 9 s.

The "ran once" count after a 4 s sleep goes too (the coordinator,
2026-12-28): a sleep cannot prove that no second run comes. Once the
run's end is in its worker's oplog, the check reads what could run it
again:

- every timer agent's pending map (`timedLook`), which must keep no
  entry naming the call's key, since a timed call runs only through its
  entry;
- its worker's oplog, which must hold one finished run naming the key
  and no queued invocation naming it.

Only then are its runs counted. `trigger-at-crash` had the same 3 s
sleep and is judged the same way. Golem's CLI lists no scheduled
invocation before it is due: `golem agent` offers an agent's metadata
and oplog, and cancels only an enqueued invocation (G55; a REST listing
is unverified), so a run scheduled and not yet due is not seen;
finding no entry, it runs nothing. The check states only that: ran once
by its end, with nothing kept or queued that could run it again.

## Done when

- `call-judges.mjs --mutants` holds the timed cases, among them the old
  judgement refusing a slow read of a correct run.
- Server mutants `timed-at-once` (a timed call scheduled now) and
  `timed-run-late` (a second run kept and scheduled 60 s on) fail
  `trigger-at-kept` in their words, with their exact sets recorded.
- `trigger-at-kept` passes in the shared part.
