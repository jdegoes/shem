---
id: 141
title: "A trigger or a timed call made again with the key its caller gave runs again"
state: closed
kind: bug
area: [core, provider-cloudflare, provider-cluster, provider-golem, docs]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-25
decisions: [714, 721, 780]
resolution: "Absorbed into ticket 118 by decision 780"
closed_by: a96760c8
---

## Problem

Decision 714 covers calls and submissions of actor methods. A trigger
(fire and forget: `.trigger`, `Prefer: respond-async`) or a timed call
(`triggerAt`, `Trigger-At`) made again with the key its caller gave
runs again on every provider. Ticket 126 froze its scope before them.

Evidence: the routers and providers send a trigger's invoke with
`replyTo: void` and no `keyed` mark (core's `ActorHost` keeps only an
invoke marked `keyed`, src/shem/internal/host.ts). A trigger has no
caller to answer, so its record would only make a second trigger with
the key do nothing. The guide's durability section says a timer's id is
not its key: "the same key twice makes two timers".

## Expected

Either a trigger with a key its caller gave runs once within the
receipt retention, on every provider, or the guide states that triggers
and timers are not deduplicated by the key, with the reason, and John
agrees. The guide says the second today (decision 721).

## Plan

Ask John. If triggers keep the law: mark a trigger's invoke `keyed`
where its key was given, answer nothing to a same-key trigger whose
record is kept, and add a check and a mutant per provider. A timed
call is decided with it (a timer's id stays apart from its key).

## Log

- 2026-12-25: Absorbed into ticket 118 by decision 780, which makes every
  call at most once per idempotency key, given or derived.
