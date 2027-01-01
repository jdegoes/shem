---
id: 519
title: "Cloudflare: no check reaches the alarm's re-arm while sends are still to go"
state: closed
kind: test
area: [provider-cloudflare, tests]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a823b6689371f217e
---

## Problem

At the end of an actor object's `alarm()`, `src/shem-cloudflare.ts`
sets the outbox watch again (`OUTBOX_WATCH`) when sends are still
kept in `out:` and none are held (ticket 8). That covers an object
evicted before it sends them.

Ticket 516 tried removing that line. `test/restart-outbox.mjs` RO-1
still passed, because its alarm sends the call and ends with the outbox
empty. No other mutant batch edits the line, so nothing shows that the
re-arm is needed or that it works.

## To do

- Find or add a check in which an alarm ends with sends still kept and
  none held, and the object is then evicted or restarted.
- Add the line's removal to `test/restart-outbox-mutants.mjs`, with its
  exact set, or settle by reading that the case cannot arise and remove
  the line.

## Fix: RO-3 reaches the re-arm

`test/restart-outbox.mjs` has a new check, RO-3, "the send held past
its watch". It is RO-1 with one difference: the runtime is disposed
only once the watch alarm has run to its end in it, the send still
held. The test's Worker counts each alarm run to its end. That alarm
sends nothing, since the object is loaded and its send under way. It
ends with the call in the outbox and none held, so the re-arm at the
end of `alarm()` sets the watch again. RO-3 checks that the new
runtime's alarm sends the call and the job hears `worked`, with the
job left to its alarm. It also checks that the alarm was set again at
the cut.

`test/restart-outbox-mutants.mjs` gains `rearm-removed`, the line
removed. It fails exactly RO-3, "not answered", and RO-3 passes
unmutated (fail-first). `watch-unset` now fails RO-1 and RO-3, since
RO-3 waits for the watch alarm's run, which never comes. No provider
code changed: the re-arm was right, and now a check reaches it.

## Log

- 2027-01-01: filed by agent a823 from ticket 516.
- 2027-01-01: closed by agent a823: RO-3, with the mutant
  `rearm-removed`, reaches the re-arm.
