---
id: 118
title: "A handle runs at most once for every call: a resend after the end is answered from memory, and after W a sender asks by handle"
state: open
kind: bug
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-21
updated: 2026-12-21
decisions: [518]
resolution: null
closed_by: null
---

## Problem

The guide says each message is applied at least once and a retry is
deduplicated. The host drops a resent invoke only while it still serves
the handle (`shem/src/shem/internal/host.ts:347`, `incoming`). Once the
call has ended, the handle is forgotten, so a resent invoke runs the
method again.

- Ticket 32 fixes this for submitted invocations, because their record
  holds the end (its check `resend-ended`).
- It remains for synchronous HTTP calls (`http-…` handles),
  actor-to-actor calls and function calls, on every provider.
- Same-handle resends come only from Shem's own senders: the restart
  re-sends on memory and SQLite, Cluster's `retrying`, Cloudflare's
  `resendCalls` and Golem's sender triggers. None of them bounds when it
  resends, and restart recovery depends on that.

Found by ticket 32's lead while tracing a long turn on Golem
(2026-12-21).

## Design (decision 518, provisional)

1. **W = END_KEPT (15 min).** A sender may resend a call's invoke only
   within W of its first send. The first send's time is kept with the
   pending request.
2. **Callees remember ended handles for W, by time, never evicted by
   count.** When a call ends, the callee keeps
   `{handle → end, until: endedAt + W}` in its persisted state, pruned
   by time on each turn, so memory is proportional to the calls ended
   within W.
   - A resent invoke of a remembered handle is not run. Its kept end is
     sent to the resend's `replyTo`.
   - A resent invoke of a handle still being served is dropped, as
     today.
3. **After W, a sender asks by handle instead of resending.** The new
   wire is `{t: "ask", handle, replyTo}`. A callee never runs an ask,
   and answers it in one of three ways:
   - `running`: it still serves the handle, and the sender keeps
     waiting;
   - `ended`, with the end: it remembers the handle, and the sender
     takes that end;
   - `unknown`: it neither serves nor remembers the handle, and the
     sender ends the call typed `Unconfirmed` ("may have run").

   This keeps a long call alive across a restart later than W, which a
   plain "give up after W" would end.
4. Both the ask and the remembered ends are provider-neutral, in the
   host. Each provider persists the remembered ends with the actor's
   state, and its sender switches from resending to asking once W has
   passed since the first send.
5. The guide's delivery section states the law: a handle runs at most
   once; a resend within W of its first send is answered from the
   callee's memory; after W a sender asks by handle; an end not known
   is `Unconfirmed`. It gives W's derivation (END_KEPT), and the
   receipts section notes that a submitted invocation's record already
   answers a resend within its retention. The website's delivery page
   says the same, with an example.

## Checks

Each check must fail on today's code. One per path and provider:

- Golem:
  - a synchronous HTTP call, its deliver body read from the actor's
    oplog and delivered again after the end. It requires one run
    counted and the kept end logged by handle;
  - an actor-to-actor call: the callee's deliver of the caller's
    invoke, delivered again;
  - a function call: its run wire delivered again to the worker after
    the end. A worker's generation may already refuse this; if so, the
    check states it;
  - an ask after W, with an injected sender clock past W, covering all
    three answers: a running callee (the sender waits), an ended one
    (it gets the end) and a forgotten one (`Unconfirmed`).
- Memory and SQLite: the same three paths through a restart that
  re-sends after the end, then the ask with a test clock past W.
- Cluster: the same paths, with a resend forced through the outbox
  after the end, then the ask.
- Cloudflare: the same, through `resendCalls` after a turn is undone
  past the end, then the ask.
- Mutants:
  - remembered ends evicted at once, so each resend check fails;
  - an ask always answered `unknown`, so the running and ended cases
    fail;
  - a sender that resends past W, so the W check sees an invoke after
    W.
- Bound checks:
  - a remembered end is pruned at `until` plus the scheduler's
    lateness, never before;
  - state size is proportional to the calls ended within W, shown with
    N calls in W against N calls spread over 2W.

## Not in this ticket

- The receipt path: ticket 32's, done there.
- The HTTP attach bound: decision 517, built in ticket 32.

## Done when

- Every check above passes on all five providers, and each fails on
  the code before the fix.
- The guide and the website state the law, W and the ask.
