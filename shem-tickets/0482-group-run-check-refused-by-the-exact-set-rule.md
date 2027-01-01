---
id: 482
title: "Harness: group-run-check's toy batch is refused by the exact-set rule, and hides why"
state: closed
kind: bug
area: [harness, tests]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-01
decisions: [1077]
resolution: fixed
closed_by: agent-459
---

## Problem

Core's `npm test` fails its step `node test/group-run-check.mjs
--mutants` in 0.1 s on main since ticket 479 (722e3eb1a):

```text
Error: ENOENT: no such file or directory, open
  '/Users/john/.tmp/shem-group-run-real-96L0Q7/logs/verdicts.txt'
```

Since 479, `runBatch` refuses a batch whose mutant has no exact set,
before it writes `verdicts.txt`. group-run-check's toy batch has three
mutants, `term`, `stop` and `escape`, with no sets. They fail no check:
each is a harness error by design (a hang past the timeout, a survivor
outside its group). group-run-check replaces `console.log` with a no-op
while the batch runs, so the refusal's words never show; it then reads
the missing file and crashes. Seen in ticket 105's landing rows,
`/Users/john/.tmp/agent-459/l105/core-test.log`.

## Expected

479's rule stands. The three mutants are declared harness errors by
design, not given sets they cannot have, and the refusal is not
loosened. A batch that writes no verdicts says why.

## Plan

- `runBatch` has no exemption that fits (a self-test must leave its
  target passing), so add an explicit outcome: a mutant marked
  `outcome: HARNESS_ERROR` has no set, passes only as a harness error,
  and fails the batch otherwise.
- group-run-check declares its three mutants so, keeps what `runBatch`
  says, and fails GR-0 with it when no verdicts were written.
- mutant-check: a toy batch with such mutants, and a runner mutant that
  passes them however they ran.

## Log

- 2027-01-01: filed by agent-459 at the coordinator's ruling, at the top
  of the queue.
- 2027-01-01: fixed (decision 1077). `runBatch` takes `outcome:
  HARNESS_ERROR`: such a mutant needs no set, passes only as a harness
  error and fails the batch otherwise; the refusal is unchanged for the
  rest. group-run-check declares `term`, `stop` and `escape` so, keeps
  `runBatch`'s lines, and fails GR-0 with them when no verdicts were
  written. Fail-first: on main the check crashed with ENOENT and said
  nothing of the refusal. mutant-check's new toy (`crash` passes as its
  outcome, `words` fails the batch) and its mutant `outcome-unjudged`
  pass and are caught. `group-run-check --mutants`: GR-0 to GR-3 pass,
  `group-not-killed` fails exactly GR-1, GR-2, `survivors-ignored`
  exactly GR-3.
