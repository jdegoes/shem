---
id: 515
title: "The test runner deletes the folder a failing file kept as evidence, right after naming it left behind"
state: closed
kind: bug
area: [shem, tests]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-459
---

## Problem

A test file that fails keeps its check's folder as evidence: its
store and its processes' logs. It does this with `keepTemp`
(`code/shem-cluster/test/temp.ts`, and core's `test/temp.ts`), and
names the folder in its output (`kept: <dir>`). For example,
`shem-cluster/test/frozen-writer.ts` does this at line 78.

That folder is under the file's `TMPDIR`, which the runner
(`code/shem/test/run-file.mjs`) makes inside its run's base. Once the
file ends, the runner does two things:

- It counts every file left there as a failure of its own: "left 8
  files in its TMPDIR or SHEM_PROPERTY_SCRATCH (it must delete what it
  makes)".
- It then deletes the folder, `remove(dir)` at line 437, and, at the
  suite's end, the whole base, `remove(base)` at line 511.

Only the file's console output survives: `keep`, line 313, copies it
to `~/.shem-test-failures`. The kept folder the output names is gone
before anyone can read it.

Seen on 2027-01-01 in CB1's Cluster `npm test` (ticket 457).
frozen-writer FW1 failed and printed `kept:
/Users/john/.tmp/shem-run-kpybiu/14/t/shem-cluster-frozen-writer-3Jbbyw`,
with its `c.log`, `frozen.db` and the holder's logs. By the time the
failure was read, the folder no longer existed. So who held the
connection during the failed renewals could not be read from it.

## Expected

A folder a failing file kept survives the run until someone reads it.
For example, the runner could move it next to the file's output under
`~/.shem-test-failures`, and name it in the summary. A file that
passes still leaves nothing. The runner still fails a file that
leaves files it did not keep, which is what the leftover check is for.

## Notes

- The runner cannot yet tell a kept folder from a leak. One way, not
  settled: `keepTemp` writes the path to a list in the file's
  `TMPDIR` that the runner reads.
- Check: a planted failing file that keeps a folder must find the
  folder and its files under the kept output after the suite ends. A
  mutant that removes the move must fail that check exactly.

## Log

- 2027-01-01: agent-459: filed, at the coordinator's request, after
  FW1's kept folder was found deleted during ticket 457.
- 2027-01-01: agent-459: fixed. `keepTemp` (core's and Cluster's
  `test/temp.ts`; core had none) writes the kept folder's path to
  `SHEM_KEPT_LIST`, a file the runner gives each test file outside its
  `TMPDIR`. When the file ends, the runner reads the list. A listed
  folder still inside the file's `TMPDIR` or scratch is not counted as
  left. The runner moves it whole to `<label>-folders/<name>` beside the
  file's kept output, and says so in the output: "the folder it kept,
  ..., is kept at ...". A file that passes and keeps a folder fails:
  "kept 1 folder though it passed". A file that leaves a folder it did
  not keep still fails as before. Check `test/keep-check.mjs` (in
  core's test steps, after the build) runs a toy suite of four files
  through the runner: KP-0 (control), KP-1 (a failing file's folder
  kept through core's own `keepTemp`, found with its file under the
  kept output), KP-2 and KP-3. On main's runner, KP-1 and KP-2 failed:
  only the logs were kept. On the new one, all pass. Its mutants each
  fail exactly their cases: `kept-not-moved` (KP-1), `kept-passes`
  (KP-2), `kept-hides-leaks` (KP-3), `keep-unlisted` (`keepTemp`:
  KP-1) and `list-ignored` (the runner as it was: KP-1, KP-2).
