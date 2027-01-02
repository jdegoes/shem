---
id: 639
title: "Console: events.test.ts's resume case puts a finally around a yield*, and the gen-try gate fails on main"
state: closed
kind: test
area: [console, tests]
assignee: null
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: "fixed: the retry's reset is an Effect.ensuring around the wait, not a finally"
closed_by: agent-ae3e45c1ff0b4a32a
---

## Problem

The gen-try gate, run from `code/shem-console` as its `npm test` runs
it (`node ../shem/test/gen-try-gate.mjs`), fails on main at dbc60cdf4:

```text
test/integration/events.test.ts:115:7: finally around a yield* in a
generator: an Effect failure or interruption skips it; use
Effect.ensuring/onExit/acquireRelease/catch/matchCause, or justify with
// gen-try: <reason>
gen-try gate: 1 unjustified site
```

The site is the case "a dropped stream resumes from its last event"
(`it.live`, in `Effect.gen`). It sets `NodeEventSource.retryMs = 1500`
and then opens a `try`. Its body yields (`Effect.promise(add)`, and the
waits after it), and its `finally` puts the setting back. An Effect
failure or interruption inside the generator skips that `finally`, so
`retryMs` can stay at 1500 for the cases after it.

Inference: the site came with fe6fd3727 (ticket 486, "the Events resume
case names the half of its wait that failed"), the last commit to touch
the file. That is unverified: `git log` names it, but the gate was not
run at the commit before it.

Found by ticket 624's landing rows, where the Console's gen-try row
failed. 624 does not touch the file, and plain main fails the same way.

## To do

- Put the reset in `Effect.ensuring` (or `acquireRelease`) rather than
  in a `finally`, or justify the site with `// gen-try:` if a skipped
  reset cannot matter.
- Run the Console's gen-try gate and the case itself.

## Log

- 2027-01-02: filed by agent-ae3e45c1ff0b4a32a, from ticket 624's
  landing rows, with the gate rerun on plain main (dbc60cdf4) to show
  it is main's.
- 2027-01-02: fixed. The dropped-stream case's wait runs in its own
  `Effect.gen`, piped through `Effect.ensuring`, which puts
  `NodeEventSource.retryMs` back to 100 however the wait ends, a
  failure or an interruption too. The gate passes ("ok (src, test)").
- 2027-01-02: why no landing caught it. The site is not 486's: the
  `try`/`finally` came with 8d68fc4a8 (ticket 221, 2026-12-31), found
  by `git log -S`, and 486 (fe6fd3727) only edited lines inside it. The
  gate did not run at either landing, because the Console's `npm test`
  (`node test/run.mjs`) has no gen-try step. Core's, Cluster's and
  Cloudflare's `test:steps` start with it, and Golem's `test.sh` runs
  it. 221 landed before decision 1083 (2027-01-01 06:24) made the gate
  a row of every test-file change. 486 landed 50 minutes after 1083,
  and its ticket and evidence record no gen-try row. That it was
  skipped there is inference from that record. The rule says to run the
  gate "in the form that package's npm test runs it", and the Console's
  runs none, so the rule gave 486 nothing to copy. The missing step is
  its own ticket (640).
