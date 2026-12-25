---
id: 148
title: "Http.provider does not resend a call with a key its caller gave when its connection is reset"
state: closed
kind: feature
area: [core, http]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-25
decisions: [714, 726, 780]
resolution: "Absorbed into ticket 118 by decision 780"
closed_by: a96760c8
---

## Problem

Ticket 134 (decision 726) made `Http.provider` send an attach once more
when its connection is reset before any answer, and no other request:
"a call made again may run again (ticket 126), and a submission makes a
new receipt each time". Ticket 126 (decision 714) changed that for a
call or a submission whose caller gave its key: made again within the
receipt retention, it is the same call, on every provider. Such a call
reset before any answer is still answered `Unavailable`
(`Unconfirmed`, `ran: true`), where resending it would be lawful and
would answer the call's own end (`code/shem/src/shem/Http.ts`, `post`'s
`resend`, and `respond`'s comment).

## Expected

A call or a submission whose caller gave its key, its body not streamed,
is sent once more on a reset before any answer, as an attach is, and
hears the first call's end, or attaches to it. One with no key given is
still not resent.

## Plan

Pass `resend` for a keyed call in `respond` and for a keyed submission in
`posted` (not for a body sent as it is made), and say so in the guide's
HTTP section and on the website's Idempotency page.

## Done when

- `test/ticket134-reset.ts` gains a check: a keyed call reset once is
  resent and answers once, the server running it once; an unkeyed one
  still fails `Unavailable`.
- A mutant that drops the keyed resend is caught in that check's words.

## Log

- 2026-12-25: Absorbed into ticket 118 by decision 780, which makes every
  call at most once per idempotency key, given or derived.
