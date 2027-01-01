---
id: 547
title: "Cloudflare: startup-mutants' build-not-forgotten gave a harness error once under load (its copy never loaded)"
state: open
kind: test
area: [provider-cloudflare, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
---

## Problem

Ticket 518's Cloudflare `npm test` ran at 2027-01-01 12:59 to 13:14,
width 28, load average 42 to 67. In it, `test/startup-mutants.mjs`'s
mutant `build-not-forgotten` gave a harness error:

> HARNESS ERROR, no verdict: the copy's src/shem-cloudflare.ts never
> loaded: exit 1, signal null, 62 s; loaded 0 marked file(s); stderr:
> } |  | Node.js v26.0.0

The batch's three controls passed, and its other two mutants and its
self-test gave the right verdicts. The runner then also failed the file
for the 16 files of the batch's kept logs left in its TMPDIR.

Run alone straight after, with its logs kept, the batch passed every
verdict, `build-not-forgotten` caught exactly by T22-CF9. Those logs are
in `/Users/john/.tmp/agent-a823-logs/t518/sm/`.

The failing run's stderr was cut to its last lines: a node exception.
Its mutant's own `.out` went with the TMPDIR (ticket 515), so the cause
is not known.

Ticket 518 changed `test/miniflare-temp.mjs`, which every Cloudflare
test uses, so it may reach this. Nothing shows that it does: the other
mutants and the controls of the same batch ran through the same code.

## To do

- Keep the mutant's `.out` when a batch gives a harness error (ticket
  515), and read the exception the next time it comes.

## Log

- 2027-01-01: filed by agent a823 from ticket 518's suite run.
