---
id: 504
title: "Golem: the deploy part fails tree-unwritten when Golem runs npm install in the package (filed as through the scratch copy's node_modules link)"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-01
updated: 2027-01-01
decisions: [1090]
resolution: fixed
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
- 2027-01-01: the filed cause was wrong (corrected here; the problem
  text above is kept as filed). The writer was not the copy's link.
  el1's control output shows the part's own check passing ("ok -
  tree-unwritten: the deploy part wrote nothing", line 9544). Then the
  tree guard's live mutant `deploy-in-package` (test.sh) deployed in
  the package itself, and Golem's build installed there. The mutant
  deletes only Golem's managed files, so the part-level snapshot failed
  on the two lock files (line 9557).
- 2027-01-01: the trigger, from Golem's source (golem-cli
  `src/app/build/command.rs`, `ensure_npm_dependencies`, the same in
  1.6.x). Before an external build command it runs, Golem runs `npm
  install` in the app's folder unless `golem-temp/task-results/` holds
  a successful marker named blake3(`NpmInstallDepsMarkerHash` +
  `npm-install-deps`) whose hashHex is blake3 of
  `{"package_json_hash","package_lock_hash"}`, and node_modules exists.
  The name and hash were checked against a marker Golem wrote (f4N).
  Trees never built in place (t489b, t489c, t501, tk) have no marker;
  f4N and t481 have one. So which tree is hit depends only on its
  state; it is not intermittent.
- 2027-01-01: the install's diff (the coordinator asked for it before
  any marker is forged). npm 11.14.1's install in the package left
  both files byte-identical (diff empty, git status clean) with a new
  mtime. The lock is canonical, so nothing needs fixing or pinning.
- 2027-01-01: fail-first control
  `/Users/john/.tmp/t141-tools/t504-control.mjs`: in the package, the
  marker stale, `golem build --force-build --skip-check` (forced,
  since the check is reached only by a build command that runs). It
  failed `tree-unwritten` on `shem-golem/node_modules/.package-lock.json`
  and `shem-golem/package-lock.json`, twice. With the marker made
  current first (`--fixed`), it passed, twice. In a copy
  (`t504-trigger.mjs`), Golem installed too, npm replaced the link
  ("Removing non-directory"), and the tree was unwritten.
- 2027-01-01: fixed (decision 1090). The copy's node_modules is cloned
  (mutant `node-modules-linked`; 1.8 s to 3.6 s and about 9 MB a copy).
  The live mutant makes the marker current first and fails loudly if
  Golem installs anyway. `npm-marker` checks the marker against the one
  Golem 1.6.5 wrote (mutant `hashes-swapped`). Ticket 489's el1 is
  judged again after this lands. Closed.
- 2027-01-01: live row, the deploy part on t504 (e921e4fcf, a package
  never built in place) under the suite lock, 12:46 to 13:13
  (`/Users/john/.tmp/t126-logs/t504/live/`). tree-unwritten passed for
  the part, and the mutant `deploy-in-package` was caught by Golem's
  managed files alone, with no lock file rewritten. Two checks failed
  outside 504's reach, filed as tickets 544 (deploy-check's agent
  listing timed out on its first page under load) and 545
  (cli-local-golem printed nothing for 4 minutes).
