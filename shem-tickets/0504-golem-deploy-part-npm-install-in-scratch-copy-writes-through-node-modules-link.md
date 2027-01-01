---
id: 504
title: "Golem: a deploy from the scratch copy runs npm install through its node_modules link, so the deploy part fails tree-unwritten"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 489's take el1 ran the deploy part's control on its branch tree
(`/Users/john/.tmp/t489b`, base df05da4fa, built by the take: core's
build and each provider's `npm ci` and reinstall). It ran under the
suite lock from 08:32 to 09:06, and failed:

```text
not ok - tree-unwritten: part deploy wrote nothing to code/ ...: the tree
changed while they ran: shem-golem/node_modules/.package-lock.json,
shem-golem/package-lock.json
```

In the deploy from the scratch copy
(`.../app/shem-golem-copy-*/shem-golem`), Golem's build said "Detected
dependency changes, executing npm install", and npm warned "Removing
non-directory .../shem-golem-copy-*/shem-golem/node_modules". The
scratch copy's `node_modules` is a symlink to the package's own
(`scripts/tree-copy.mjs`: "every entry of the package cloned ... but
node_modules"). So Golem's npm install in the copy reaches the tree
under test. This is the same kind of change as ticket 487's. 487 was a
build in the package itself, fixed by building in a copy; here the
copy's link carries the install back.

Evidence: `/Users/john/.tmp/t126-logs/t489/el1/`: the control's output,
with the npm lines near line 972, and its server log.

## Not yet known

- Why Golem's build saw dependency changes in the copy. deployPlace
  says it makes the package's build current for the copy's path, so a
  deploy builds nothing again. One guess, unverified: the take's
  `npm ci` left Golem's dependency marker out of date.
- Whether main's deploy part does the same. Its last full-run result
  has not been read yet.
- How npm's install through the link also changed the package's
  `package-lock.json`.

## Plan

- Read main's latest deploy-part result, and reproduce it on main.
- Then fix one of two causes: the install should never reach the tree
  (a copy with a node_modules of its own, or a build made current so
  Golem installs nothing), or Golem's dependency check should see no
  change. This is to be decided from the reproduction.
- Ticket 489's el1 is judged again once this is fixed. Its control
  gave no verdict, so no set was recorded.

## Log

- 2027-01-01: filed from el1's control (no verdict).
