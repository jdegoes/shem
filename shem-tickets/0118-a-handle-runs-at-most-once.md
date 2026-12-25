---
id: 118
title: "Every call runs at most once per idempotency key: the callee's table, held by the provider"
state: open
kind: bug
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-21
updated: 2026-12-25
decisions: [518, 780, 791, 792]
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

## Design (decision 780, superseding 518)

Decision 780 replaces 518's handle memory and ask. In short:

1. Every call carries an idempotency key, given by its caller (decision
   714) or derived from the invocation's key and its request count. The
   caller persists the key and the first send's time before sending.
2. The callee runs a key at most once. A running key attaches; a key in
   its table gets the kept end.
3. The table is a sliding window bounded by entry count and by bytes. An
   entry keeps the end only, not the stream. A too-large end is stored
   as "ran" and answered `Unconfirmed`.
4. A watermark (the first-send time of the oldest kept entry) makes
   eviction detectable: an older request with an unknown key is
   answered `Unconfirmed`, never run.
5. An actor's entry is committed with the turn that ends the call. A
   running call is tracked in memory only.
6. A function's retry is its own metadata. A finished call's duplicate
   gets the kept end. A call cut by a crash mid-run runs again by
   default (ticket 27's numbered re-runs). A function declared unsafe
   to repeat records that its key started, and a duplicate after a
   crash mid-run is `Unconfirmed`. This follows Durable Pi's
   `replay: "safe" | "unsafe"` tools (`pi/packages/durable/README.md`),
   with Shem defaulting to safe.
7. The table is a `ShemProvider` service. On Golem, Shem passes the key
   through as Golem's invocation idempotency key and uses Golem's own
   dedupe as the table, after verifying its retention and its answer to
   a duplicate from source and live. The other providers keep it in
   their stores, in the turn's commit.

Ticket 126's same-key code is the starting point, and tickets 140, 141
and 148 are absorbed here. The guide's delivery and idempotency
sections, and the website's delivery page, state the law: a key runs at
most once; within the window a duplicate gets the end; past the
watermark it is `Unconfirmed`.

The design of decision 518, for the record:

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
- Under decision 780 the checks above become: per provider and path
  (HTTP, actor-to-actor, actor-to-function, trigger, timer), a
  duplicate delivered while the call runs (attaches), after its end
  (kept end, one run counted), after eviction (`Unconfirmed`, no run),
  and after a crash mid-turn or mid-run (the actor reruns; a function
  reruns, or is `Unconfirmed` when declared unsafe to repeat). A
  property enumerates interleavings of sends, duplicates, evictions and
  crashes, and requires at most one run per key for every call except a
  rerun allowed by its definition.
- Mutants:
  - remembered ends evicted at once, so each duplicate check fails;
  - no watermark, so an evicted key runs again;
  - the table written outside the turn's commit, so a crash between
    them runs twice or loses the entry;
  - on Golem, the key not passed as Golem's invocation key;
  - an unsafe-to-repeat function rerun after a crash mid-run.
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
- The guide and the website state the law, the window, the watermark
  and `Unconfirmed`.

## Log

- 2026-12-25, stage 1 (decision 791): the table as a pure value,
  `shem/src/shem/internal/call-table.ts` (`lookup`, `record`, `keptOf`,
  default bounds 1024 entries, 1 MiB, 64 KiB an end), and its property
  suite `test/properties/call-table.ts`: 240 rows (callee 3, bounds 4,
  end size 4, sequence 5), every shape covered. Mutants caught: no
  watermark; a watermark set below the evicted first sends; evicting at
  once; no byte bound; a kept end replaced; an end over `endBytes` kept
  whole; every end kept as `ran`. Not yet wired into a host or a
  provider. On Golem, outside calls stay in Shem's table in the actor
  (the coordinator's ruling); G74 (unsent) asks Golem for a
  caller-given RPC key.
- 2026-12-25, decision 792: the suite gains "two callers, one clock
  ahead" (288 rows). Skewed clocks can cause only a false `Unconfirmed`,
  never a second run, provided a resend carries the persisted first
  send.
