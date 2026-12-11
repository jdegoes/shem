---
id: 26
title: "Golem: an actor hangs for good answering a router call whose caller went away"
state: closed
kind: bug
area: [provider-golem, http]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [385, 391]
resolution: fixed
closed_by: fe8884f
---

## Problem

Found while fixing ticket 20. Golem's router sent each request's
invocation with a Golem promise as its reply-to, owned by the router's
own agent, an ephemeral `ShemHttp` phantom. A request whose caller goes
away ends the router's invocation. If the call then ends before the
router's inbox notices the caller gone (within about three seconds), the
actor's agent completes that promise in its `deliver`, and Golem's
`complete_promise` on a promise whose ephemeral owner's invocation has
ended never returns. The actor's agent hangs for good (status Running,
its oplog ending at `START golem::api::complete_promise` with no `END`),
and every later call to the actor waits behind it. Golem's other
providers have no such wait: this broke decision 385 (every request gets
exactly one response).

## Expected

A call whose caller went away may end at any time, and the actor answers
its next call promptly.

## Plan

Never complete a promise whose owner may be gone from inside the actor's
invocation. Options weighed: handing the completion to a fire-and-forget
helper only moves the hang to that helper (an agent stuck for good, and
a leak); cancelling the promise when the router's request is interrupted
cannot run, since a caller that goes away ends the router's invocation
without its finalizers. So no actor completes a router's promise: its
call's end goes, like its elements, to the call's `ShemInbox`, a durable
agent the router already polls, by a fire-and-forget trigger.

## Done when

A test on the real local Golem server makes a router call, leaves it,
lets the call end, then calls the actor again and gets its answer
promptly; it fails before the fix.

## Log

- 2026-12-10: reproduced and fixed. The router's calls (actors' methods
  and `/fn/` functions) now have a reply-to marked `endTo: "inbox"`: an
  end to such a caller is handed to the call's inbox by a trigger
  (`finish`), which is fire and forget, to a durable agent, and arrives
  after the elements (triggers from one sender arrive in order). The
  reply-to still carries a promise, which the router also awaits, for
  actor agents made by an earlier revision: Golem keeps an agent on the
  revision it was made with, and a first version without the promise
  broke them (`ShemTicker("arg:")`, made long ago, failed to answer
  through the router: "Error converting from js 'undefined'", and
  `http-client` hung). Such an old agent still completes the promise, so
  it can still hang this way until it is updated; every agent made by
  this revision cannot. When the end comes from the inbox, the router
  completes its own promise (it is alive then): a Golem promise it
  awaited and never completed held its invocation open, and a second
  version cut each response off (curl exit 18, `http-client` failing
  with "other side closed").
  The inbox's `poll` answers the elements and the end together, and an
  inbox whose call ended with its caller gone is deleted without
  interrupting anything. Each actor agent's permission card lets it
  invoke `finish` on every component's inbox. Promises stay where their
  owner is durable and awaiting: a `ShemCall` waiter, a function's
  worker, a receipt's keeper. Test, failing before (the later call had
  no answer within 30 s; the oplog showed the hang) and passing after:
  `code/shem-golem/scripts/router-checks.mjs`'s
  `router-caller-gone-then-end` (`alarmrun.ring` of 2 s, its request
  aborted at 0.7 s, then a new call answered `"rang"` in under 10 s).
