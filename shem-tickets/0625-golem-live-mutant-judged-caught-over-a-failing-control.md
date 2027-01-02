---
id: 625
title: "Golem: receipt-retention-mutants' --judge counts a mutant caught when its control failed"
state: closed
kind: bug
area: [core, provider-golem, provider-cloudflare, tests]
assignee: agent-a19f
created: 2027-01-02
updated: 2027-01-02
decisions: [1423]
resolution: fixed
closed_by: agent-a19f
---

## Problem

Golem's live mutants (`code/shem-golem/scripts/receipt-retention-mutants.mjs`)
are judged by two separate commands. `--judge-control <mutant> <log>`
judges the unmutated run, and `--judge <mutant> <log>` judges the
mutant's run. `--judge` never reads a control. So when the control
fails, `--judge` still prints `ok - <mutant> caught` and exits 0, and
a batch that does not check `--judge-control`'s exit passes a mutant
that no check judged.

That happened in ticket 604's live batch (2027-01-02, at f8f621dd5,
log `agent-a19-logs/r604live/m-progress-unrenewed.log`):

```text
not ok - control for progress-unrenewed: HARNESS ERROR,
  LS-8 failed unmutated: ...
ok - progress-unrenewed caught by LS-8: "fenced while its router
  was at work" (recorded, not exact: no set was on record)
```

(Each line is wrapped here; the log has it on one.)

LS-8 failed unmutated with the same words the mutant is expected to
give, so the "caught" verdict says nothing.

The shared runner, `runBatch` in `code/shem/test/mutant-run.mjs`,
already makes a failing control a harness error for every mutant it
judges. This live batch judges outside it, and leaves the rule to each
caller's script.

## Expected

A mutant is judged only against a control that passed. `--judge`
takes the control's log and judges it first. If the control failed,
crashed, or has no line for the check, the mutant has no verdict
(exit 2, "HARNESS ERROR"), whatever its own run says.

## Plan

- `--judge <mutant> <log> --control <control-log>`: the control is
  required, and judged by `--judge-control`'s rule before the mutant.
  Without `--control`, the command refuses (usage, exit 2).
- Fail-first: 604's two logs above. Before the fix, `--judge` exits 0
  with "caught". After it, the judgement exits 2 with no verdict.
- A setup check with a passing and a failing control, each with a
  log that carries the mutant's words. It passes with the fix, and
  fails on a mutant that drops the control read.
- Update the callers and docs that name `--judge`.

## Done when

- No mutant is judged caught over a failing control, checked offline
  with the fail-first recorded.

## Log

- 2027-01-02: filed by agent-a19f from ticket 604's live batch, on the
  coordinator's word; taken ahead of 619.
- 2027-01-02: fixed. `--judge` takes `--control <control-log>`, judges
  it by `--judge-control`'s rule first, and over a control that did
  not pass says "HARNESS ERROR, no verdict: its control did not pass"
  and exits 2. Without `--control` it prints its usage and exits 2.
  `--judge-self-test`, in test.sh's setup part, judges a fixed mutant
  log over a passing control (caught, exit 0), a failing one, one with
  no line for the check, and none given (each exit 2). Its mutant
  `judge-ignores-control`, the control's verdict not read, run on a
  copy of the script, fails the failing control's case. Fail-first,
  `code/shem-golem/evidence/ticket-625/fail-first.out`: main's judge
  (1fb24786d) and 604's tree's (f8f621dd5, on 604's real logs) each
  say "caught" and exit 0 over a control that failed; the fix exits
  2. The Golem scripts call neither judge themselves; each batch's
  own script does, so the rule is now the judge's, not the caller's.
- 2027-01-02: widened, on the coordinator's word, to why core's
  `test/mutant-check.mjs` did not flag it, and to every other batch
  that judges outside `runBatch`. Why: mutant-check had no rule about
  controls at all. It checked that a batch applies its edits through
  the shared check and keeps the exact-set rule (Golem's three batches
  exempt from the latter under ticket 481), nothing of what a judge
  reads. The sweep of every package's `*-mutants.mjs` found ten that
  judge outside `runBatch`: Golem's three per-log judges
  (`receipt-retention`, `crash-report`, `input-bound`) read no
  control; Cloudflare's seven (`attach-bound`, `evict-cut`,
  `input-bound`, `same-key`, `ticket147`, `ticket425`,
  `trigger-at-first`) failed the batch on a failed control but still
  judged its mutants over it and printed "caught", and `input-bound`
  passed the judge an empty control.
- The rule is now the shared runner's: `controlVerdict(controlOut,
  check)` in `code/shem/test/mutant-run.mjs`, and `exactSets`' judge
  takes a fifth argument, whether the control passed, and gives no
  verdict (wrong, "HARNESS ERROR, no verdict") unless told true.
  `runBatch` and the seven Cloudflare batches tell it; Golem's three
  judges require `--control` and ask `controlVerdict`.
  mutant-check flags a batch that judges outside `runBatch` with
  neither `controlVerdict` nor a judge told its control's verdict,
  with plants for both old shapes, and checks `controlVerdict` and the
  judge's refusal on fixed outputs.
- Fail-first on main's tree (1fb24786d), 625's mutant-check and
  shared runner over main's batches:
  `code/shem-golem/evidence/ticket-625/mutant-check-on-main.out`. The
  scan flags exactly the ten, by name.
- 2027-01-02: the sweep's change caught an older hole. `evict-cut`'s
  mutants that name no test run `evict-cut.mjs` (its `runOn`'s
  default), but their control was looked up under `undefined`, so
  their sets were judged against an empty control. They now take
  `evict-cut.mjs`'s control (85a76f6eb).
- Landing rows, each with the commit it ran at: core's static gates
  (exit-output and conflict, with `--mutants`) and mutant-check (80
  ok, 0 not ok), the gen-try gate in core, Cloudflare and Golem,
  Golem's `--judge-self-test` (5 ok), six of Cloudflare's seven
  batches through its runner (attach-bound, input-bound, same-key,
  ticket147, ticket425, trigger-at-first), and Golem's setup part (706
  ok, 0 not ok) at 8b2606e27; `evict-cut-mutants.mjs` through the
  runner at 85a76f6eb, whose one change is that Cloudflare test, which
  none of the others reads.
- After the rebase onto main (db94c5915): main had changed
  `code/shem-golem/test.sh` too, so Golem's setup part ran again
  there, 711 ok and 0 not ok, with core's mutant-check (75 ok, 0 not
  ok, the same lines as before).
- 2027-01-02: a slip at the landing, recorded on the coordinator's
  direction. After pushing ee41ab638 to main, agent-a19f force-pushed
  (with lease) its branch `agent-a19f/ticket-625` to the landed commit.
  The rule is never to force-push any branch, one's own included, with
  lease or without. A landed commit needs no branch moved: the old
  branch is left as it was, or the work is pushed under a new name.
