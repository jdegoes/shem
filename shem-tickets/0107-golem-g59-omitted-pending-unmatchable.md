---
id: 107
title: "Golem: a pending invocation whose body is omitted for size can't be matched to its start (G59)"
state: open
kind: bug
area: [provider-golem, cli]
assignee: unassigned
created: 2026-12-18
updated: 2026-12-18
decisions: [391, 503, 571]
resolution: null
closed_by: null
---

## Problem

A TODO for a Golem bug (decision 503): Shem builds no workaround, and this
ticket covers the difference until Golem fixes it.

On Golem 1.6.5, an oplog page leaves out an oversized entry's body, and
`OmittedOplogEntry` keeps no idempotency key. The same is true of the entry
recording that invocation's start. Golem itself matches a start to its
pending entry only by key. The per-entry route that would return the entry
whole is G40, which answers 404 on the local server.

So `GET /?calls` and `shem calls` can't tell when such a queued call has
started. Shem lists each as kind `unread` with its oplog index as the
handle, while the agent's pending count from Golem exceeds the calls queued
by key, newest first, at most that many. The listing errs toward too many,
never too few, and when the count is unknown it lists them all. Every other
provider lists queued calls exactly.

The report, with a minimal repro (evidence/G59/omitted-pending.mjs and a
`BigQueue` probe in the repro app), is G59 in the Golem bug-report package
John takes to the Golem team.

## Expected

Every queued call is listed while it is queued, and not after it starts,
as on every other provider.

## Done when

- Golem keeps the idempotency key on omitted entries, or fixes G40.
- The pending-count bound is removed, HI15 checks an exact listing, and the
  guide, README and decision text no longer mention this ticket.
