---
id: 118
title: "Every call runs at most once per idempotency key: the callee's table, held by the provider"
state: open
kind: bug
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-21
updated: 2026-12-29
decisions: [518, 780, 791, 792, 796, 804, 805, 806, 807, 809, 812, 815]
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
- A crash's end, a result its Schema refuses to encode included, is
  recorded like any other end (FT10 on memory, memory-durable and
  SQLite, from F1): the call is interrupted, reported once in
  `defectReport`'s wording, and a duplicate with its key hears the same
  interruption without a second run. `executeCall` covers every
  provider in code, but the law is checked on each: FT10's case on
  Cluster in F2, on Cloudflare in F3 and on Golem in F4, each with the
  mutant interrupted-end-unrecorded (the coordinator, 2026-12-26), and
  with a mutant that reports `executeCall`'s refused result in the
  encode failure's own words, not `defectReport`'s: in process every
  call runs `direct`, so no core check reaches that path.
- A kept run's services (ticket 297, the coordinator, 2026-12-28): a
  run one per key executes with its implementation's build context and
  a client for every function its host hosts, never its caller's. The
  check runs on Cloudflare in F3 and on Golem in F4, as it does on
  memory, SQLite and Cluster in ticket 297: a kept run, of a function
  registered and of one not, sees its own and its siblings' clients and
  not a service only its caller provides.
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
- 2026-12-25, stage 2 (decision 796): the table is in `ActorHost`'s
  snapshot (`running`, `table`), replacing 126's time-based record, and
  in `TestRuntime` (`rt.callTableBounds`), bounded by
  `ShemProvider.CallTableBounds`. Streams are kept with their ends. The
  key is scoped by the calling actor for derived keys. An actor's
  requests carry `scope` and `sent` on memory and SQLite, and a resend
  keeps `sent`. New checks `test/call-table-host.ts` (CT1 to CT9) and
  their 13 mutants, all caught (`test/call-table-host-mutants.mjs`).
  SK4 and SKR4 now check the window instead of the retention. The
  same-key law reads "within the callee's window" in the guide, on the
  website and in the CLI's help. `test/ok-names.txt` gains stage 1's
  names, which stage 1 left out. Cluster, Cloudflare and Golem keep
  their wires and 126's retention until their stages (the staging
  shim).
- 2026-12-25, stage 2's Cluster verdict: Cluster's `npm test` ran three
  times (the stage's chain; then base 57dae6f8 and stage 2 one after the
  other, under the suite lock). Base failed 43 lines, stage 2 39, mostly
  the same timing checks. Two failed in both stage-2 runs and in neither
  base run, and were diagnosed by the coordinator's ruling, one run
  each tree under the lock:
  - ADV66-2 (90 s timeout in both): with each round timed, both trees
    passed, their 40 create-then-get rounds alike (base: creates 8.2 s,
    gets 6.0 s in all; stage 2: 7.8 s and 7.8 s).
  - ticket 27 streaming ("Fwd a0.relay, not on r2, ended interrupted",
    its gauge "storage saturated: ρ 0.99, h 288.4 ms, C 3.5 commits/s,
    Q 1535 ms, E 22299 ms a commit"): both trees passed, their probes
    unsaturated (base ρ 0.15, E 9 ms a commit; stage 2 ρ 0.19, E 12 ms).
  - What rules out the code: on Cluster neither check reaches anything
    stage 2 changed. Cluster's transport has no `tableBounds`, so its
    actors' wires carry no `scope` or `sent`, and neither check gives a
    key, so the table and its shim are never reached. The 141 changes
    to Cluster are keyed triggers only. Both failures came in runs whose
    storage gauge was saturated, and the same checks pass on both trees
    at the same cost once it is not.
  - One-run control failures, also seen in base's saturated run (a
    gauge there: "storage saturated: ρ 1.00, h 394.0 ms, C 2.5
    commits/s, Q 5106 ms, E unbounded a commit"): audit 5 ("the control:
    the caller, stalled past its lease, did not hear interruption") and
    audit 6 ("the control: call b's end never reached its record"),
    beside "Shard lock storage is still unhealthy", in stage 2's second
    run; gates ("the gates failed 1023 ms after the freeze, before W
    reached W_MAX") in its first.
- 2026-12-25, stage 2's Golem verdict (`setup,shared`, merged with
  origin/main 8237a9d4, under the suite lock): setup passed; shared had
  314 ok and 3 not ok, and tree-unwritten failed.
  - golem-calls-list, golem-calls-queued and tree-unwritten (the same
    `.agents/skills` files) failed in base's run 7 as well.
  - DR-5 ("the input did not match … ok 3 interrupted": `idcaller`
    answered `Unconfirmed`, "no sign of life for 68 s, past the
    mid-call bound") passed in base's run 7 and in stage 1's runs. Run
    alone (`SHEM_DR_ONLY=DR-5`), one run on each tree under the lock,
    it failed the same way on origin/main 8237a9d4 without stage 2,
    and on stage 2. So the failure is main's, from after 57dae6f8
    (ticket 144 (c) and decision 795 changed the mid-call bound and the
    lease), not this stage's. Nor can stage 2 reach it: Golem's
    transport has no `tableBounds`, DR-5's calls give no key, so
    `idcaller`'s snapshot has no `running`, `table` or `expires`, and
    its derived keys and salts are unchanged.
- 2026-12-25, stage 3 (decision 804): Effect Cluster keeps the table,
  its protocol 5 (ticket 111 took 4).
  The provider reads `ShemProvider.CallTableBounds` and its transport
  hands the bounds to each actor's host. The senders mark a given key
  with `scope: ""`, not a retention, and the protocol moves to 4.
  `test/same-key.ts` adds:
  - CSK4: the window;
  - CSK8: "ran" past the per-entry bound;
  - CSK9: the watermark, through a raw delivery of an actor's request;
  - CSK10: the table across a runner's restart.
  `test/same-key-mutants.mjs` catches three new mutants beside the four
  remarked. The protocol-boundary checks name the current protocol.
  Found: an earlier protocol's snapshot's calls kept by key are dropped unnamed
  (ticket 161, on every provider since decision 796).
- 2026-12-25, stage 4 (decision 805): Cloudflare keeps the table,
  bounded by `host`'s new `callTableBounds`. Its object marks a given
  key with `scope: ""`. `test/same-key.mjs` adds:
  - CF-SK4: the window;
  - CF-SK9: "ran", three ways;
  - CF-SK10: the watermark, through the object's `/deliver`;
  - CF-SK11: the option's refusals.
  `test/same-key-mutants.mjs` catches three new mutants beside the ten
  remarked.
- 2026-12-25, stage 5 A1 (decision 806): Golem's outside calls go
  through the host's table, marked `keyed` with their retention, and
  Golem no longer intercepts a retry with its `outside` record. Golem's
  protocol is 8. `scripts/outside-check.mjs` checks each sender's
  marking, with two new mutants. On a server, before the verdict:
  same-key (GSK1 to GSK8) and outside-retry pass.
- 2026-12-25, stage 5 A2 (decision 807): Golem's `host` takes
  `callTableBounds`, and an actor's call of another enters the callee's
  table with its scope and first send. Golem's protocol is 9.
  `scripts/same-key.mjs` adds, on the other component (2 calls, 256
  bytes):
  - GSK4: now the window;
  - GSK9: "ran", two ways;
  - GSK10: the watermark, delivered through the CLI.
  Two server mutants in `scripts/receipt-retention-mutants.mjs`, each
  failing exactly GSK4, GSK9 both ways and GSK10 (`exact`).
- 2026-12-25, stage 5 A3 (decision 809): Golem's `outside` record goes,
  with its time retention and the reply-tos' `outside` field. A given key
  is marked `scope: ""`. Left for the last stage: core's host still reads
  `keyed`, which no provider sends now; it, its `expires` and the tests
  that use it go then.
- 2026-12-26, the last stage (decision 812): core's staging shim goes.
  The host reads a given key from `scope: ""` alone, keeps no retention
  or `expires`, and marks an actor's request on every transport. No
  provider's wire or snapshot shape changes, so no protocol moves.
  `test/call-table-host.ts` and its mutants send `scope: ""`.
- Left of this ticket after the provider stages: decision 780's
  point 6. A function's own table, with a function declared unsafe to
  repeat, exists only in `call-table.ts` and its property suite. No
  host or provider keeps it yet, and the function-call checks per
  provider are not written. (Memory and SQLite keep it since F1, below.)
- 2026-12-26, F1 (decision 815, provisional): a function's own table on
  memory and SQLite. The actor host marks its function calls one per
  key (`scope`, `sent`) as it marks its actor requests; an outside
  caller's given key is `scope: ""`. `LocalSystem` keeps a `CallTable`
  per (function, scope) shard, written as `~fntable/<shard>`, records
  each end (and an unsafe function's start) before it is sent, and
  replays a kept end under the run that produced it (ticket 27's
  `admitRun`). `Fn.define` takes `replay: "safe" | "unsafe"`;
  `TestRuntime.call` keeps the law. Checks `test/function-table.ts`
  (FT1 to FT7, memory, memory-durable and SQLite), the property suite
  `test/properties/function-table.ts` (store x replay x interleaving,
  28 rows) and `test/function-table-mutants.mjs` (eight mutants and a
  self-test). Left: the other providers' function tables (Cluster,
  Cloudflare, Golem), which now receive `scope` and `sent` on function
  calls from the actor host. So Cluster's protocol is 6 and Golem's 11
  (10 is ticket 145's).
- 2026-12-26, F1, refused writes (decision 815): an end whose record the
  store refuses is withheld, and its callers hear `Unconfirmed` (FT9,
  mutant end-refusal-ignored). A numbered resend saves its count of
  runs before it goes, and sends nothing if the store refuses it (FT8,
  mutant resend-despite-refusal). FT8 failed on F1's tree before the
  fix ("2 !== 1"): core's part of ticket 170, which ticket 123's agent
  read in the code. FT8 counts the host's sends of the request as they
  are made (`LocalSystem`'s `requestsSent`, a test hook), so no time
  window judges it: none by the time the refusal is said.
- 2026-12-26 (F1): F1's dev run failed the end-status controls TRY2,
  TRY6, TRY13, TRY14 and MCP14. `shem try` gives every call a key, so
  under F1 each ran through the table, and `executeCall` reported a
  crash in its bare words, not `defectReport`'s. A call through the
  table now runs the implementation as a run in process does. A result,
  error or element its Schema refuses to encode is a crash on every
  path (decisions 636 and 391): `executeCall`, `Http.handler` (a 500
  before) and `TestRuntime` alike. Its interrupted end is recorded, and
  a duplicate hears it without a second run (FT10, mutant
  interrupted-end-unrecorded). TRY13 now expects a crash's finding, and
  its mutant is refused-result-bare-report. The mutants end-unrecorded
  and record-after-send are re-spelled for keepShard's `(ok)` callback.
- 2026-12-26 (F1, second dev run): five failures, each F1's own.
  - **The unhappy property and ADV102-3:** a result its Schema refuses,
    run in the caller's own process, is now a crash too (reported, the
    call interrupted), not a defect at the client. Core's and Cluster's
    unhappy tables say interrupted for it.
  - **HB-12:** a streaming call through `throughTable` was built under
    `Ch.unwrap`, and a run waiting for room was never interrupted once
    its caller went away. It is now built in its caller's own scope.
  - **CLI12:** a run whose every caller went away was recorded as an
    interrupted end, so a retry with the printed key never ran. Such a
    run now records nothing (FT11, mutant caller-left-recorded).
- 2026-12-27 (F1, third dev run): core's mutant suites stopped at
  end-status. defect-500 and defect-as-it-came-policy no longer applied
  to launch.js, whose call now returns `checked`, not `raw`.
  refused-result-bare-report was not caught: try's call, since the
  table runs `direct`, reports a refused result in launch.js, not in
  `executeCall`. None is dropped; each is re-aimed at F1's code to
  break the same law (the coordinator, 2026-12-27):
  - defect-500: the in-process call returns `checked` unwrapped, so
    `Http.handler` answers a crash 500; caught by EP1.
  - defect-as-it-came-policy: `asOverTheWire` reports a crash in bare
    Cause text, not `defectReport`'s; caught by TRY2. It was
    defect-500's edit judged by the policy property, and one edit is one
    mutant. The policy property's target, now unused, is dropped.
  - refused-result-bare-report: launch.js reports a refused result in
    the encode failure's own words; caught by TRY13.

  end-status run alone: 11 controls pass, all 14 mutants are caught,
  and the self-test is not. Every mutant file in core, Cluster and
  Cloudflare is checked offline to apply to F1's dist. No Golem mutant
  edits a core file F1 changed.
- 2026-12-27 (F1, fourth dev run, 56e62663): core's npm test failed
  ADV34-5 alone, apart from A3 (ticket 115's known TODO). Its sandbox's
  `read` answers 5 for a string result and fails "worse", outside
  `NotFound`. That is an outcome its Schema refuses, a crash under
  decision 636 (case a, the coordinator), so `direct` ends the call
  interrupted and `WorkspaceRemote.handler` answers 409, not 500.
  ADV34-5 now expects 409. The handler's own catch, its 500 for an
  outcome that does not encode, can no longer be reached: an
  in-process call checks its outcome, and a call over the wire decodes
  its answer, and a decoded value encodes. So the catch is deleted, and
  the handler has one path, as `Http.handler` has. A grep of every
  package's checks finds no other 500 expected on a crash, refused or
  unencodable path. The rest are Unavailable, layer-build, input-decode
  and router-failure answers, which F1 leaves alone.
- 2026-12-27 (F2, decision 868, provisional; Cluster protocol 7):
  Effect Cluster keeps a function's table of calls by key, built on
  ticket 170's rule that a numbered run sends nothing before its count
  of runs is written. Each shard (`fnShardOf(name, scope)`, now in
  core's `call-table.ts` with the wording of `Unconfirmed`'s reasons,
  shared by memory, SQLite and Cluster) is a `ShemFnTable` entity
  whose state is `~fntable/<shard>`, read and written on each message,
  one at a time. A keyed `Run` (a call, a trigger, or a `RunAt` when it
  fires) claims its key: a new key is marked running at the call's
  `ShemFn` entity, an unsafe function's start recorded with the mark,
  and runs; a key marked at another entity attaches to its run
  (`Attach`; `Heard` when that run is over; `Detach` when its own
  caller leaves), and a mark whose entity answers "gone" is claimed
  again; a kept key is answered from the table. The run's owner sends
  each attached call what it emitted so far, then the rest, then the
  end, which is recorded (`Ended`) first: a refused record withholds it
  (`Unconfirmed`). A run whose callers all left sends `Ended` with no
  end, which only takes the mark out. Cluster's `callOnce` opens a
  `ShemCall` record for an Effect call through the table. Checks
  CFT1 to CFT12 in `shem-cluster/test/function-table.ts` (FT8's case
  is ticket 170's RC1); mutants in `function-table-mutants.mjs`, among
  them the installed core's `executeCall` reporting a refused result in
  bare words, judged by CFT10, as no core check reaches that path in
  process. Known and left as on memory: an attached call takes no part
  in its caller's room waits (ticket 111).
- 2026-12-28 (F2, the close): F2's landing run held (f2-land15f): CB1's
  control saw a runner's close outlast its bound. A `ShemCall` turn
  died of its write refused at the close's deadline (`CloseGaveUp`,
  `~call/<handle>`), Effect Cluster restarted the entity, and its
  drain, begun within the restart's 500 ms delay, waited out the whole
  `entityTerminationTimeout`. A repro without Shem shows the wait is
  Effect Cluster's (filed for John as an Effect Cluster finding, not
  sent), not Shem's `Fiber.interruptAll`. Now `behind` ends a turn
  refused by the close with `Effect.never`: the drain cuts it off, so
  it is neither answered nor restarted, and its request is replayed by
  the shard's next owner. Effect Cluster has no public ending that is
  neither restarted nor answered before its drain (`ClusterSchema.Abandon`
  is heeded only by a retired entity). The cost, a request not
  interrupted on termination waiting for the termination timeout, is
  bounded and stated: the close ends within the deadline, one statement
  in flight and `entityTerminationTimeout`, and CB1's limit is derived
  from those terms. New checks: CB2 (`test/close-entity.ts`, the call's
  Open turn held by a latch, `holdOpen`, until the holder is stopped and the
  deadline set; its write refused, the entity not restarted; mutant
  `refused-turn-dies` in `close-frozen-mutants.mjs`) and CB3
  (`test/close-restart.ts`, an entity's own defect as the close
  begins, its deadline set: restarted, and the close within all three
  terms). The turn held is Open, not Done: Done is sent with discard,
  and Effect Cluster never restarts an entity for a discarded request's
  death, so a first version holding Done left the mutant uncaught and
  CB3 without a restart (f2fix-check1). A second version killed the
  turn once the provider's close had begun (a hook `holdClose`, now
  gone). By then the entity's handlers were closing: Effect Cluster
  neither restarted it nor ended the request, and the drain waited out
  the termination timeout. That is still within the third term, but CB3
  saw no restart. CB2 said only the overrun when mutant
  `refused-turn-dies` restarted the entity, so the mutant was caught by
  the bound, not by "restarted". CB2 now names a restart seen before
  the overrun (f2fix-check2). In `f2fix-check3` the mutant's turn died
  once the provider's close had begun, so no restart was logged at all
  (ticket 306's case), and CB2 overran its bound again. The overrun is
  what the mutant breaks either way, so its words are now "did not end
  within".
- 2026-12-28 (F2's rebase onto main): main's CB1 had gained a mutant,
  `release-per-shard-past-deadline` (300 shards' releases past the
  deadline each asking a statement, 30 ms each). Within F2's 12 s bound
  its 9 s passes, so the bound now names each term, and CB1 checks
  the per-shard term by itself: a statement for a shard whose release
  was made past the deadline fails it, in the words "a shard's release
  asked a statement past the deadline", which the mutant expects (the
  coordinator; a first re-aim to 60 ms would have let a 30 ms
  regression pass).
- 2026-12-27 (F3, decision 1042, provisional): Cloudflare keeps a
  function's table of calls by key. Each shard is kept in the function
  object that runs every call of the shard (`fntable:<shard>`, its
  `CallTable` and its running keys): an actor's calls in its own
  function object, as before, and calls whose key their caller gave
  (`/fn/<name>` with `Idempotency-Key`, a keyed `triggerAt`, and Effect
  code's keyed calls in a function or the Worker, through the
  provider's new `callOnce`) in one object per function, not one each:
  a serialization point per function, of steps (claim, attach, record,
  each call's storage), not of whole runs, which go on outside the lock
  as fibers. A call claims its key under the object's lock, before it
  runs: new (marked running, an unsafe start
  recorded in the same write), attached to the run under way in that
  object's memory (what it answered so far, then the rest and the end),
  or answered from the table. A run cut off by an eviction claims its
  key again as it runs again. The end and the mark's removal are one
  write before the end is sent; a refused record is `Unconfirmed`; a run
  every caller left records nothing, and one whose first caller left
  runs on for the calls attached. Checks CF-FT1 to CF-FT13 in
  `shem-cloudflare/test/function-table.mjs` (no CF-FT8; CF-FT13 a
  function's keyed calls of another, through `callOnce`); mutants in
  `function-table-mutants.mjs`, fourteen and a self-test, among them
  interrupted-end-unrecorded and the installed core's `executeCall`
  reporting a refused result in bare words, both judged by CF-FT10, and
  callonce-bypassed, by CF-FT13. Each target is `markByLog` (ticket
  173): the test prints its runtimes' load marks once they stop. Their
  exact sets are left null for the locked run to record. Known and
  left: an attached call takes no part in its caller's room waits, as on
  memory and Cluster (ticket 111).
- 2026-12-29 (F3, two failures): CF-FT1's held run never went on after
  `/t/release`, so no end was recorded and neither call ended. The
  provider was not at fault: the test's hold was a promise made in the
  `/t/hold` request, which had completed by the release, and workerd
  cancels the continuations of a promise resolved from another request
  context once its own has completed (its warning says so). Each held
  run now makes its own wait, in its own context, and `/t/release`
  resolves them all; only CF-FT1 and CF-FT12 let a held run go on, so
  only they hung. CF-FT12 then heard "gone" over and over: a caller
  going away sends its end twice (the request's abort and the Worker's
  stop), and its lease, unrenewed, fenced it again every
  `CALLER_LEASE`, each end reaching the owner-gone branch of
  `fnReceiveTaking`. Its caller gone is now told once: a run going on
  for the calls attached to it ignores the repeats, and its caller's
  lease and away mark are deleted, so it is not fenced again. The
  mutant first-left-stops-run is re-aimed at the new lines, same edit.
  All of CF-FT1 to CF-FT13 pass in one run of the file.
- 2026-12-29 (F3, the review): CF-FT12 now asks that its first caller
  gone is told once, after both of its ends have come (its wait for
  "gone" could see one between the two), and the mutant gone-every-end
  (the repeats told, the lease and away mark kept) is caught in those
  words. CF-FT12 also reads the function object's storage (`/t/keys`):
  the first caller's lease is kept while it waits, and once it is gone
  its lease and away mark are deleted; mutant lease-kept (that delete
  dropped, nothing else) is caught in the words "the first caller gone:
  its lease and away mark deleted".
  CF-FT1's hazard was audited in `shem-cloudflare/src`: a wait one
  request makes and another resolves. In a Durable Object every request
  and alarm shares the object's one request context, so the object's
  waits (its `serial` chain, `shem-cloudflare.ts:1172`; waiters, takes
  and room wakes, `:840`, `:2082`, `:1885`, `:2538`; an attached call's
  `chain`, `:2384`; openings, `:1457`) do not outlive it; CF-FT1's
  attached call is one such wait across two requests. A Worker request's
  own calls, acks and timers are made per request (`leasedHandler`, a
  provider each), and `pendingAcks` (`:4244`) is awaited only while the
  request that made each ack is held for it (`keepAcks`). One did not
  hold: the functions Layer built on the first `/fn/` request
  (`functionsHandler`, `:4211`) was a promise other requests waited on,
  and a builder let go first (its caller gone, or `FUNCTIONS_WAIT`
  passed) could leave it never ending, every later `/fn/` request then
  answered 503. Its request is now held until the build ends
  (`waitUntil`), and one let go before forgets it, so the next request
  builds again in its own; not run here (T22-CF4 and CF5 are its
  checks, in the package's `npm test`).
- 2026-12-29 (F3, the build's check): T22-CF7 in
  `shem-cloudflare/test/ticket22-startup.mjs` stages it. The Layer's
  build waits on a gate the test opens: a fetch the test's outbound
  service answers only once it is opened, the build's own I/O in its
  request, as a real build's is. (A promise the test resolved from
  another request would not do: workerd cancels its continuations once
  the request that made it has completed, held by `waitUntil` or not, so
  no build waiting on one ended, fix or not.) The first `/fn/` request
  is let go at
  `FUNCTIONS_WAIT` (503), the gate is opened, and a later `/fn/`
  request must be served (200). With the fix undone it waits 30 s and
  is answered 503, as staged once before the check was written. A
  caller's abort could not stage it: in Miniflare the abort did not
  reach the Worker's request (the build went on in it, and the later
  request was served, fix or not), with `enable_request_signal` too.
  Mutant abandoned-build-cached (no `waitUntil`, no `leave`), in a new
  batch `test/startup-mutants.mjs` with a self-test, run by the
  package's `npm test` (`test/manifest.json`); its exact set is left
  null for the locked run. Each half has a check of its own, its gates
  opened by the test and its builds counted: T22-CF8, the first build
  ends after its request was let go and serves the next request, no
  other built in the Worker (mutant build-not-kept-alive, no
  `waitUntil`: its fetch is cancelled with its request, and it never
  ends); T22-CF9, the next request begins a build of its own while the
  gate is shut (mutant build-not-forgotten, `leave` doing nothing: it
  waits on the first). abandoned-build-cached, both halves, stays as
  T22-CF7's: the symptom a caller sees.
- 2026-12-31 (F3 rebased onto main, past ticket 147, decision 1036):
  F3's Cloudflare end handler met 147's in `fnReceiveTaking`. A keyed
  run whose last attached caller leaves, its own caller gone already,
  was interrupted and forgotten at once, the shape 147 removed. It is
  now stopped as 147 stops a call its caller cuts, through one method,
  `stopRunning`: its stop kept first (`cstop:`), its answers stopped,
  and forgotten only once the interrupted run has ended. A stop the
  storage refuses falls back to the old interrupt and forget, the call
  kept to run again from the alarm. Ticket 147's mutant
  `forgotten-at-once` now edits `stopRunning`. F3's two batches,
  `function-table-mutants.mjs` and `startup-mutants.mjs`, answer
  `--check` through the core's `checkEdits` (ticket 315's rule).
- 2026-12-31 (T14-CF2 and four function-table mutants): T14's
  evictions targeted the function's object, but a keyed `triggerAt`
  is now kept and run in the keeper's (decision 1042), so CF1 and CF2
  evict that one, `keyedObject`; a run again waits at most 50 ms. Four
  function-table mutants were caught only by a 30 s wait, on F3's
  base before 147 too, so the checks are F3's own gap. Each is now
  caught in its own words: CF-FT6 reads the second actor's claim as
  it is told (`kept` when the scope is dropped), CF-FT1 asks that the
  attached stream hear what was emitted so far while the run is held,
  CF-FT10 finds the crash's report by its own text rather than by the
  name `defectReport` adds, and CF-FT12 checks "told once" while it
  waits on the lease and away mark.
