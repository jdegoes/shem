---
id: 602
title: "Golem: under load the shared part's calls listings go 90 s without their own agents' progress, and golem-calls-queued's trigger never queues"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-02
updated: 2027-01-02
decisions: [1412]
resolution: "fixed: the calls listing has no bound of its own, judged by silence at the hang guard; golem-calls-queued holds its turn by order (turnhold) until both triggers are listed"
closed_by: agent-aaa7914e7a311b36e
---

## Problem

Ticket 481's chunk s2k1 (agent-aaa7914e, the suite lock taken 22:46:40
on 2027-01-01, main at aaea0ceab) ran the shared part's control
unmutated. It failed three checks of `scripts/calls.mjs`, with 335 ok
and 12 skipped:

- golem-calls-list: "no answer within 90000 ms of the last progress of
  the request's own agents (103 records of its own agents, the last
  90116 ms before)".
- golem-calls-ended: the same, 69 records, the last 90203 ms before.
- golem-calls-queued: "the queued trigger calls-q-1798861749-2 listed
  (seen: [])".

The machine was heavily loaded. The server's 1-minute load average ran
from 14.0 to 213.6 (mean 39.9, 425 samples), its peak RSS was 54.5 GiB,
and the part took 4253 s. Around the failures, the router's listings
answered 200 in 78 to 98 s each (`/?calls&state=all&limit=1000` in
98124 ms, `/?calls&state=all` in 78091 ms). The checks just before
them passed.

- The two listings' bound is ticket 494's: the wait ends after 90 s in
  which the request's own agents log nothing. Here they went quiet
  for 90 s while the listing was still being read.
- golem-calls-queued depends on timing. Its `turnonce` actor spins
  about 3 s in its first turn, so that the two triggers sent after it
  queue behind it. The first trigger's 202 took 6332 ms here, so the
  turn may have ended before the others arrived, leaving nothing
  queued to list.

No open ticket held these. Ticket 153's list of shared-part failures
under load predates ticket 494's progress bound. Ticket 494's live
row passed the shared part on a fresh server (330 ok).

Kept in `code/shem-golem/evidence/ticket-602/`:
`control-shared.out.gz`, the control's output (the failures are at
lines 9428 to 9437). The server log (31 MB gzipped) is kept outside the
repo, at `/Users/john/.tmp/t126-logs/g481/s2k1/control-server.log.gz`.

## Unverified

- What the listing's own agents were doing in the silent 90 s: waiting
  on Golem's `workers/find`, starved by the load, or stalled. The kept
  server log has not been read for it.
- That golem-calls-queued's first turn ended before its triggers
  arrived. This is inferred from the 6.3 s 202, not read from the
  oplog.

## To do

- Read the server log for the listings' 90 s of silence, and tell a
  stall from a starved but moving request. Bound the wait by the
  listing's real progress if its agents make progress that is not
  logged.
- Make golem-calls-queued queue its triggers by order, not by a 3 s
  spin: hold the first turn until the later triggers are in the queue.

## Log

- 2027-01-02: filed by agent-aaa7914e, from ticket 481's chunk s2k1,
  whose control failed (no mutant run, no sets recorded): failures no
  ticket held.
- 2027-01-02: fixed (decision 1412, on the coordinator's ruling and
  decision 1085's reasoning).
  - A listing through the router (`getListing` in
    `scripts/inspection-checks.mjs`, `calls.mjs`'s `GET /?calls`) has
    no bound of its own: Golem's `workers/find` pages cost what they
    cost, and a bound the listing cannot meet judges Golem, not Shem.
    `test.sh` runs `calls.mjs` at the hang guard, so a listing that
    never answers is stopped by its silence.
    `scripts/listing-bound-check.mjs --mutants` (setup) checks it
    offline over a fake router: a listing answered after 6 s is taken,
    and the mutant `bound-back` (a 5 s bound put back) fails it.
  - `golem-calls-queued` queues its triggers by order: its first turn
    is held by the test app's `turnhold` (a spin of rounds, at most
    about 10 min; an actor's turn cannot await), the check passes once
    both triggers are listed, and it then deletes the agent, which ends
    the held turn at once.
  - Live, under the suite lock, one throwaway server: the control
    (`calls.mjs` under its part's silence deadline) passed all ten
    checks; the mutant `until-now` (the turn not held, `spins` 0)
    failed golem-calls-queued alone, in its words: "the held turn ended
    before both triggers were listed (status Idle, 0 pending)".
  - Unverified, and left so: what the listing's agents did in ticket
    481's 90 s silence. The bound is gone, so that silence no longer
    fails a listing; a listing that never answers is the hang guard's.

## Evidence

- `code/shem-golem/evidence/ticket-602/control-shared.out.gz`: the
  shared part's failed control from ticket 481's chunk s2k1.
- `code/shem-golem/evidence/ticket-602/live-control-and-until-now.out.gz`:
  the live take, the control and the mutant `until-now`.
- `code/shem-golem/evidence/ticket-602/live-server.log.gz`: that take's
  server log.
