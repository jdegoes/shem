---
id: 502
title: "Golem: completing a promise whose owner was deleted fails the completing agent for good (G43)"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

This is a TODO for a Golem bug. Ticket 489's trap read found it: the
control run of function-table on F4's tree, at 9981069f6, on Golem
1.6.5.

GFT14 deletes a run's worker, `ShemFunction("w-3-5-0")`, through
Golem's REST API. That worker owns a promise whose id it sent to a note
actor, `ShemHbnote(...-14-go)`, in a triggered `deliver`. The note
actor's `deliver` then completes the promise. Golem's
`complete_promise` host call does not return an error for an owner that
is gone. It fails the note actor's invocation: "Worker not found" for
the deleted owner, under `durable-call-trap-context`. The agent stays
`Failed`, and every later invocation of it is refused with "Previous
invocation failed".

This is Golem's behaviour, not Shem's guest code. The trap is in the
host call, below any catch Shem's guest could place, so a guest-side
catch at each entry point would not help here. It is the case the
coordinator set aside under ticket 489 as Golem's bug.

What users see: an actor that completes a reply to a function run which
was deleted in the meantime stops answering for good. Under ticket
489's part 1, a later call to it answers `503 Unavailable` (NotHosted,
ran false) instead of a router 500.

The report is G43 in the Golem bug-report package, extended on
2027-01-01 with this case and its evidence
(`evidence/G43/golem-1.6.5-2027-01-01T13-09-owner-deleted.txt`).

## Plan

Nothing in Shem works around it: per the standing rule, Golem bugs are
reported, not emulated. Ticket 489's typed 503 is the surface until
Golem fixes it.

## Done when

- Golem ships a `complete_promise` that returns to its caller when the
  promise's owner is gone.
- GFT14 passes with no Failed agent left, on the fixed Golem.

## Log

- 2027-01-01: filed from ticket 489's trap read. The evidence is the
  control run's server log
  (`/Users/john/.tmp/t126-logs/t489/control-server.log.gz`) and its
  Failed-agent listing (`/Users/john/.tmp/t126-logs/t489/control/`).
  The oplog was not saved, because the read's inner script failed to
  parse the CLI's listing, which starts with a "Selected app" line.
