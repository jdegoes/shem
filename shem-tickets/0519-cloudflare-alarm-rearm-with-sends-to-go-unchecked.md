---
id: 519
title: "Cloudflare: no check reaches the alarm's re-arm while sends are still to go"
state: open
kind: test
area: [provider-cloudflare, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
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

## Log

- 2027-01-01: filed by agent a823 from ticket 516.
