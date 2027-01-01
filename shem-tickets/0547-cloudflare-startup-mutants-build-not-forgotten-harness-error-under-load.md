---
id: 547
title: "Cloudflare: startup-mutants' build-not-forgotten gave a harness error once under load (its copy never loaded)"
state: closed
kind: test
area: [provider-cloudflare, tests]
assignee: agent-a823
resolution: fixed
closed_by: agent-a823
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

## Found

The check's fault. T22-CF9 (`test/ticket22-startup.mjs`) starts its
second `/fn/` request and awaits it only after `until` sees its build
counted. Under build-not-forgotten, `until` fails first, at about 60 s,
and `finally` disposes the runtime with that request still waiting.
When `dispose()` kills workerd before Miniflare's dispatcher lets go,
the request's socket closes, and it rejects with `TypeError: fetch
failed`, cause `SocketError: other side closed`. Nothing handles it,
so node ends the process at once. That is before it prints its `not ok`
and its load marks, which `markByLog` reads, so the batch found no
marked file: "never loaded, exit 1, 62 s", stderr ending `} | |
Node.js v26.0.0`. Unloaded, the request stays pending until the exit,
82 s, and the batch catches the mutant.

Reproduced at will: CF9 under build-not-forgotten with its workerd
killed (SIGKILL, by its own PID) 3 s after the second request began.
It ended in 38 s with exactly that stderr, no verdict printed. Ten runs
of it at once, unkilled, all gave the verdict.

## Fix

- T22-CF9 catches its second request's rejection, so it is never
  unhandled, and the rejection fails the check, named: "the next /fn/
  request was not answered: it rejected (its code)". When the check has
  failed already for its own reason (`until`, as under the mutant),
  that reason stands. A rejected request never passes it.
- The batch's control `request-killed` (`test/startup-mutants.mjs`):
  T22-CF9 unmutated, its workerd killed once the second request's build
  is counted. It must fail in those words, exactly T22-CF9. On main's
  code the same kill fails CF9 with a bare `TypeError: fetch failed`,
  not in those words; with the mutant as well, main's code ended the
  process with no verdict (the kill probe above).
- The batch's logs are still lost under the runner, as every batch's
  are: ticket 553 fixes that once, in the shared path.

## Log

- 2027-01-01: filed by agent a823 from ticket 518's suite run.
- 2027-01-01: found and fixed by agent a823: CF9's unhandled request.
