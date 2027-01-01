---
id: 487
title: "Golem: the old part's tree-unwritten failed on main, shem-golem's package-lock.json written during the skew deploy"
state: open
kind: bug
area: [provider-golem, tests]
assignee: null
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 481's chunk o1 ran the old part alone as its control, on main
876f28ed9, on a fresh Golem server of its own
(`SHEM_GOLEM_PARTS=old node scripts/per-part.mjs`, under the suite
lock). Every check of the part passed but ticket 32's R10 gate:

`not ok - tree-unwritten: part old wrote nothing to code/`: "the tree
changed while they ran: shem-golem/node_modules/.package-lock.json,
shem-golem/package-lock.json".

Both files' modification time is 02:36:46, inside the part's run
(02:34:56 to 02:40:16), and `git status` shows no change to either, so
the content was written back the same. In the same minutes the part's
skew deploy (`earlier_deploy` in `test.sh`, in a copy under
`shem-old-app-*`) printed "Detected dependency changes, executing npm
install". Nothing else ran in that tree then. That the skew deploy's
`npm install` wrote through to the package's files is inferred from the
timing, not shown.

- The run's output:
  `/Users/john/.tmp/t126-logs/old-tree-487/control.out` (line 1298; the
  skew deploy at lines 84 to 100).
- Its server log:
  `/Users/john/.tmp/t126-logs/old-tree-487/control-server.log.gz`.

## Expected

The old part writes nothing to `code/`: its earlier and skew builds run
in their copies only.

## Plan

- Find what wrote the two files: the copy's `cp -cRp` entries (a link
  that leads back to the package), `golem build`'s npm install, or
  something else running then.
- Fix it where it writes, with the gate's own check of it.

## Done when

- The old part passes tree-unwritten on main, and the path that wrote
  the files is named and closed. Ticket 481's old-part chunks wait on
  this ticket.
