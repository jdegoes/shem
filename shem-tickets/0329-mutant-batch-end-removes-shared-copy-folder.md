---
id: 329
title: "Mutant batches: runBatch's end removes the package's whole .mut/"
state: closed
kind: test
area: [core, provider-cloudflare, tests]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-30
updated: 2026-12-30
decisions: [957]
resolution: fixed
closed_by: agent
---

## Problem

`runBatch` (`code/shem/test/mutant-run.mjs`) copied each run into
`<package>/.mut/<label>/`, and its end removed `<package>/.mut/` whole.
A package's suite runs its files side by side, so a batch that ended
removed the copies of any batch still running beside it.

Evidence, from ticket 314's verdict s314s (2026-12-30 06:15, on t314-11,
which changes neither file), as a823 found it:

- `not ok - same-key-mutant provider-timer-unmarked-effect: harness
  error: its edited source was not loaded (no mark)`. The batch's
  control and its other 14 verdicts were right.
- The log is
  `/Users/john/.tmp/agent-a823-logs/t314/s314s/cloudflare-test.log`,
  lines 86748 to 86771.
- Cloudflare's `same-key-mutants.mjs` (its own runner) copied into
  `<package>/.mut/same-key-<label>/`. `reconnect-bounds-mutants.mjs` (a
  runBatch batch) passed in 83.7 s and ended just before same-key, which
  took 121.4 s and was in its last mutants.

The deletion is inferred from that order and those times; the child's
own output was not kept. Both batches had been on main since
2026-12-28. Cloudflare's other batches with runners of their own copied
into `<package>/.mut-<name>/`, and two of them (input-bound, evict-cut)
removed that whole folder at their end.

## Fix

Every batch's copy is a folder of its own under the system's temp folder,
from core's new `privateCopy(root, label, entries)` in `mutant-run.mjs`:

- it makes `mkdtempSync(<tmp>/shem-mut-<label>-)` and copies the named
  entries of the package into `<that>/code/<package name>/`;
- the copy keeps its place among its siblings: each other entry of the
  package's parent, `code/`, is a link beside it to the real one, so
  `../shem/...` and `../../shem/...` resolve from the copy as from the
  package;
- the copy's `node_modules` is a folder of its own, each of the
  package's entries linked into it wherever the copy has none, so
  imports resolve as they did from inside the package and an install
  run in the copy replaces the links, never the package's own files;
- `remove()` removes that folder and nothing else.

`runBatch` uses it, and its end no longer removes anything. Cloudflare's
five runners use it too: attach-bound, input-bound, evict-cut, same-key
and trigger-at-first. No batch removes a shared folder any more. A copy
is never inside the package, so nothing that packs or scans the package
meets it either.

Golem's two batches (`scripts/input-bound-mutants.mjs` and
`scripts/receipt-retention-mutants.mjs`) applied a mutant to the
package's source in place for a live run, and the caller restored it
from a backup. Nothing in Golem's suite applied them: `test.sh` runs
only their `--check`. But no trap or start check covered a run killed
between apply and restore, so it left the edit behind, and anything
reading the package meanwhile met it. Now `<mutant> -- <command>` runs
the command in a private copy holding the edit (core's `runOnCopy`,
built on `privateCopy`). The package's source is never edited, and the
bare in-place form is refused with its new usage.

`rmSync` removes a link inside the copy as a link: a probe (a folder
holding a link to another, and a scoped link, removed whole) leaves the
linked folders intact.

## Check

`code/shem/test/mutant-check.mjs`, in core's `npm test`, runs two
batches side by side in one scratch package:

- A, a runBatch batch, runs a control and a mutant, each waiting for B
  to start, and ends.
- B, a runner of its own using `privateCopy`, starts its run and waits
  for A to end, then looks for its own copy's files.

On core's runner both pass and B finds its copy. The check's mutant,
"finish removes the shared root", is the runner as it was before this
ticket: copies in `<package>/.mut/<label>/` and runBatch's end removing
`<package>/.mut/` whole. On it, B says "its copy was removed under it".

A second case runs a command through `runOnCopy`. The command sees the
edit, the package's file is unchanged, and the command's status comes
back. Its mutant, "edits in place", writes the edit into the package
and must be caught.

Run once, unlocked, through Cloudflare's runner:
`trigger-at-first-mutants.mjs` from its temp-folder copy, its control
passing and its mutant caught by TAF-CF1, nothing left in the package
or the temp folder. Both Golem batches, each with one mutant and a
probe command, ran in their copies with the edit while the package's
source stayed unchanged.

A third case puts a scratch package beside a sibling `shem` and runs a
script in its copy that imports `../../shem/test/lock.mjs`. It must
resolve, and the copy's `node_modules` must be a folder of links. Its
mutant, "no siblings", makes the copy without the sibling links, and the
import must fail with "Cannot find module".

The first form (the copy alone at `<tmp>/shem-mut-<label>-XXXXXX/<package>/`)
failed its first live Golem mutant. ae3e45 ran ticket 146's
beat-after-cancel through `receipt-retention-mutants.mjs beat-after-cancel
-- node scripts/golem-server.mjs --deploy -- ...`, and the server's
`npm run reinstall` died on "Cannot find module
`<tmp>/shem/test/lock.mjs`": fifteen of Golem's scripts import `../shem` or
`../../shem`, and from a copy with no siblings those paths left the temp
folder. The mutant was neither caught nor missed. The earlier path check
had grepped only `src`. A scan of every text file in every package
(src, test, scripts, bin, package.json; /Users/john/.tmp/t141-tools/t329-paths.py)
now finds 70 relative paths that reach a sibling package, all of which
resolve through the links. Two seem to leave `code/` from the source
file but do not: Cluster's `test/end-parity.ts` resolves its URL from
the built `dist/test/end-parity.js`, which reaches the sibling `shem`,
and Golem's `src/app-host.ts` shows the path only in a doc comment
about a generated entry.

Then the same beat-after-cancel, live and unlocked, through Golem's
runner on a tree with 146 carried on 315 and this fix: the control passed, and the
mutant ran in `<tmp>/shem-mut-golem-beat-after-cancel-XXXXXX/code/shem-golem`
(the server's `npm run reinstall` and deploy now succeed there, and the
copy was removed after). It was not caught by its words: under the
edit, fn-cancel-prompt failed first ("its run's invocation did not
finish"), so fn-cancel-resident said "no control measured" and never
reached "was not let go". The same edit made in place in that scratch
tree, with the same command and no copy, gave the same lines. So the
copy runs the mutant as the package does, and the miss is in ticket
146's check for beat-after-cancel, which has no recorded set yet.
`cancel-unawaited`, from the same batch with the same command, was
caught live from its copy by fn-cancel-prompt: "the call was not
interrupted within". Logs:
`/Users/john/.tmp/t141-tools/t329-live/`.

## Log

- 2026-12-30: filed and closed in ticket 315's commit, by the
  coordinator's order (315 runs Cloudflare's npm test, so it would meet
  the same race). Number reserved by a823.
- 2026-12-30: the copy given its place among its siblings, after the
  first live Golem mutant from a copy failed in `npm run reinstall`
  (ae3e45's run, /Users/john/.tmp/t127/mut315-bac.log); the "no
  siblings" check and the live run added (coordinator's order).
