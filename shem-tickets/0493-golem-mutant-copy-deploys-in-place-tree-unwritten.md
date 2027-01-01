---
id: 493
title: "Golem: a mutant's private copy deploys in place, so every mutated part with a tree snapshot fails tree-unwritten"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: null
---

## Problem

Ticket 481's chunk l1 ran the long-turn part on main 98eb41495 under the
suite lock: its control, then four mutants of
`scripts/receipt-retention-mutants.mjs`, each in a private copy of the
package (core's `runOnCopy`, a copy with no `.git`). The control passed
every check. Each of the four mutated runs also failed ticket 32's R10
gate:

```text
not ok - tree-unwritten: part long-turn wrote nothing to code/ (the
package and its siblings; ticket 32's R10): the tree changed while
they ran: shem-golem/.agents/skills/golem-add-agent-effect/SKILL.md, ...
```

The evidence is in `/Users/john/.tmp/t126-logs/g481/l1/`: each run's
`<mutant>.out`, its server log `<mutant>-server.log.gz`, its
`.judge`, and the control's `control.out` and `control-server.log.gz`.

The logs show where each run deployed:

- In the control, Golem's check wrote its managed files (`AGENTS.md`,
  `.agents/skills/...`) into a scratch copy in the server's folder:
  `control.out` line 15, `update
  /Users/john/.tmp/shem-golem-server-UpKknk/app/shem-golem-copy-4CytZz/shem-golem/AGENTS.md`.
- In each mutated run, Golem wrote them into the mutant's copy of the
  package itself, the tree that run is judged by:
  `firstlook-unbounded.out` line 15, `update
  /Users/john/.tmp/shem-mut-golem-firstlook-unbounded-OSlioA/code/shem-golem/AGENTS.md`.
  Line 8811 adds: `deps-gate after deploy: ... is not a git work tree
  (a copy): not checked here`.

## Cause

`scripts/scratch-app.mjs`'s `deployPlace` deploys from a scratch copy
only when the package is in a git work tree (`inTree(cwd)`). A
`runOnCopy` copy has no `.git`, so its deploy runs in the package.
Golem's check then writes its managed files there. Outside a work
tree nothing counts as git-ignored, so the part's `--same` snapshot
names them.

## Consequence

Every mutant of a part with a tree snapshot (long-turn, deploys, old)
fails tree-unwritten as well. Its exact set would record that harness
failure as the mutant's. None of chunk l1's sets is pasted, and
ticket 481's copy-run chunks wait on this ticket.

Whether the in-place deploy also caused chunk l1's other results
(left-router-gone not caught by its words, leave-after-end's harness
error) is unverified. They are judged again once this is fixed.

## Plan

- `deployPlace` deploys from a scratch copy whenever the run has a
  scratch folder and the deploy runs in this package. Whether that
  package is in a git work tree no longer matters.
- Add a behavioural check and its mutant to the deploy-place gate: a
  copy of the package with no `.git` must deploy from a scratch copy.

## Done when

- The gate's new check passes on the fix and catches its mutant.
- A mutated run of a part with a tree snapshot passes tree-unwritten.

## Log

- 2027-01-01: the fix landed (the Plan's two steps). `deployPlace`
  no longer asks whether the package is in a git work tree. The
  deploy-place gate's D5 runs `deployPlace` in a copy of the package
  with no `.git` and a scratch folder, and needs a fresh copy in
  that folder. Its mutant `copy-deploys-in-place`, the rule before the
  fix, is caught. The gate passes with all 9 of its lines ok, and the
  setup part passes with 636 ok
  (`/Users/john/.tmp/t126-logs/t493/`). A parallel run's clone now
  deploys from a copy too.
- The coordinator's review: every recorded exact set was searched for
  tree-unwritten or another tree-snapshot check (69 in
  receipt-retention-mutants.mjs, none in input-bound-mutants.mjs, 7 on
  F4's branch), and none names one, so they all stand. F4's takes run
  without per-part, so no snapshot is taken, and they deploy from a
  git work tree. The ticket stays open until chunk l1's rerun shows a
  mutated run passing tree-unwritten.
- 2027-01-01: done. Chunk l1b, a rerun of l1 on main 943d61bc6, ran
  the long-turn part's four mutants, each in a private copy. None of
  them failed tree-unwritten
  (`/Users/john/.tmp/t126-logs/g481/l1b/`). The two recorded sets name
  only the part's own checks. Closed.
