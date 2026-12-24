---
id: 71
title: "Timed triggers can be listed and cancelled"
state: closed
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-17
decisions: [495, 496]
resolution: "trigger --at, Trigger-At and triggerAt answer a timer reference (Shem-Timer); shem timers cancel, Invocation.cancelTimer and POST .../timers/<id>/cancel drop a timer not yet fired on memory, SQLite, Cluster, Cloudflare and through Http.provider; Golem through its router, its check not yet run; Golem lists the router's timers through shem calls; Golem's in-agent triggerAt held"
closed_by: f6182a22
---

## Problem

`trigger --at` (and `triggerAt`) cannot be undone: the timer is kept by the
provider with no id the caller sees.

## Expected

A timed trigger answers its 202 with a timer reference (its target and an
opaque id; the id also in a `Shem-Timer` header), `shem calls` (ticket 67)
lists timers, and `shem timers cancel <timer>` (routes `POST
/<actor>/<key>/<method>/timers/<id>/cancel` and `POST
/fn/<name>/timers/<id>/cancel`) drops one that has not fired, answering
`{"cancelled":true}`; one that fired, or is not pending, answers
`{"cancelled":false}`.

## Plan

- Ids are opaque, and native first (decision 496,
  research/shem-provider-native-listing.md): Shem's own timer ids wherever
  Shem keeps the timers (memory, SQLite, Cloudflare, Golem actors:
  `Timer.id` or `seq` exist); Cluster's `Later.id`; on Golem, a function's
  scheduled invocation's idempotency key. Cloudflare has no timer ids of its
  own (one alarm per object), so its ids are Shem's list's. Each provider
  finds and drops its own.
- Client API too: `Fn.client(F).triggerAt` and actors' `triggerAt` return the
  timer reference (John, decision 496), not a new method beside it.

## Done when

- Property suite: a cancelled timer never fires, on every provider;
  documented.

## Spec

A call triggered at a time (`trigger --at`, `Trigger-At`, `triggerAt`) gets
a timer reference, and `shem timers cancel <timer>` drops it if it has not
fired.

- **The reference.** Like a receipt, a timer reference names where the
  timer is kept and an opaque id the provider made:
  `{"actor":{"actor":"counter","key":"arg:{\"start\":0}"},
  "method":"add","timer":"t-5c1e..."}` for an actor's method, and
  `{"function":"remind","timer":"t-91aa..."}` for a function. The id is
  not the caller's idempotency key (the same key given twice makes two
  timers), and it is unguessable, since holding the reference is what lets
  one cancel. (The target in the reference lets a router find the object or
  agent that keeps the timer; inference from where Cloudflare and Golem
  keep them, README, Durability and Providers.)
- **The 202.** A request with `Trigger-At` answers 202 as today
  (`Preference-Applied`, the `Trigger-At` echo) plus a `Shem-Timer` header
  holding the id, and its body is the reference instead of `null`. A
  `Prefer: respond-async` without `Trigger-At` is unchanged (`null`, no
  timer: it is sent now). So `shem trigger ... --at <time>` prints the
  reference; `shem trigger` without `--at` still prints `null`.
- **Cancel.** `shem timers cancel <timer>`, the reference as a JSON word,
  `@file` or `@-`. Routes: `POST /<actor>/<key>/<method>/timers/<id>/cancel`
  and `POST /fn/<name>/timers/<id>/cancel`, no body, on every router. They
  answer 200 with `{"cancelled":true}` when the timer was pending and is
  now dropped, or `{"cancelled":false}` when it is not pending: it fired
  (its call is running or ran), it was cancelled before, or it never
  existed. A provider that keeps a fired timer's record may add
  `"fired":"<time>"`; one that does not cannot tell the three apart, and
  says only `false`. 400, 404, 405, 401 and 403 as on the call routes.
- **Law.** After `{"cancelled":true}`, the call never runs, on this
  provider, after any restart, at least-once delivery included. After
  `{"cancelled":false}`, the call ran, runs or never existed: cancel never
  stops a call that has begun (that is `shem cancel` for a receipt, ticket
  70; a triggered call has none).
- **Listing.** Pending timers are listed by `shem calls` (ticket 67), each
  with its reference, due time and idempotency key, so a timer whose
  reference was lost can still be found and cancelled.
- **Output and exit codes.** stdout the route's answer, one JSON object;
  errors on stderr as one JSON line or a `shem:` line. 0 answered
  (`cancelled` true or false; read it); 2 a usage mistake (no reference, not
  one, 400, 404, a refused confirmation); 3 no application answered; 4 not
  authorized.
- **Confirmation.** As `shem cancel`: a prompt on a terminal, else `--yes`
  (refused without it, exit 2); `--dry-run` decodes the reference and
  prints the route it would send, sending nothing.
- **Providers.** Each keeps triggered calls already (README, Durability);
  each needs a capability to drop one by id, atomically against its firing.
  - memory: the timer lives in the process. In process, a timer from an
    earlier `shem` command is gone (`{"cancelled":false}`, with the memory
    note); with `shem serve --memory` or a deployment it is cancellable
    until it fires.
  - SQLite: kept in the store; cancel in process removes it, so no later
    process fires it.
  - Cluster: a persisted message; whether one can be removed or must be
    marked so delivery skips it is open (below).
  - Cloudflare: the actor's or function object's storage and alarm
    (shem-cloudflare README). An object has one alarm, which `setAlarm()`
    replaces, so the timers are Shem's own list in storage, the alarm set
    to the earliest; the router sends the cancel to that object, which
    drops the timer from its list and resets the alarm.
  - Golem: an actor's timers are in its own snapshot (`timers`, each
    `PendingTimer { at, seq, wire }`), with a scheduled `deliver` only to
    wake it, so cancel drops the timer from `timers`; the wake finds
    nothing due. A function's `triggerAt` is a scheduled invocation of a
    new worker agent: the SDK's `scheduleCancelableInvocation` returns its
    idempotency key and a `CancellationToken` whose `cancel()` cancels it,
    used while the scheduling agent holds the token; else (a token is
    unlikely to survive a restore from Shem's snapshot: unverified) a
    cancelled-id mark the worker checks when it runs. Whether Golem's REST
    `DELETE .../invocations/{idempotency_key}` (`agent cancel-invocation`)
    applies to a scheduled invocation is still not verified, and not
    needed.
- **Client API.** `triggerAt` (an actor method's, `Fn.client(F)`'s) returns
  the reference, and a cancel takes it. Changing `triggerAt`'s result from
  `void` to the reference compiles for callers that ignore it, and breaks
  only code that names the type `Effect<void>` (inference). John chose
  this over a new method (decision 496).
- **Out of scope.** Timers inside an actor (`Timer.Sleep`, a durable
  schedule) are its own state, changed by its methods, not cancelled from
  outside.

Open questions:

- The route. The ticket first said `POST /timers/<id>/cancel`, but that is
  a three-part path, which every router reads as actor `timers`, key
  `<id>`, method `cancel` (Http.ts): an application with an actor named
  `timers` would lose its method. The target-scoped routes above avoid it;
  `/fn/<name>/timers/<id>/cancel` still meets an actor named `fn` with a
  method `timers` and a receipt handle `cancel`, so timer ids must never
  be `receipts` (a `t-` prefix suffices).
- Whether `shem timers` also gets `list` (as an alias of `shem calls
  --timers`) and whether timer cancel should fold into `shem cancel`
  (one verb for a receipt or a timer).
- Should "not pending" exit 1 rather than 0? Kept 0, as `shem cancel`.

## Use cases

- A developer scheduled a reminder for the wrong day: `shem trigger
  fn/remind to=ops --at 2026-12-24T09:00:00Z > t.json`, then `shem timers
  cancel @t.json --yes` prints `{"cancelled":true}`.
- A script retries a scheduling job: it cancels the timer it made last
  time before making a new one, and treats `{"cancelled":false}` as "it
  already ran".
- A coding agent checks the law: it triggers a call a minute ahead,
  cancels it, restarts `shem serve` (ticket 72), waits past the time, and
  sees through `shem inspect` that the call never ran.
- An operator finds a stray timer with `shem calls --url ...` (ticket 67)
  and cancels it by the reference that listing prints.

## Help sketch

```text
DESCRIPTION
  drop a timed trigger (trigger --at) before it fires; print whether it
  was dropped

USAGE
  shem timers cancel [flags] <timer>

ARGUMENTS
  timer string    the reference trigger --at printed: a JSON word, @file
                  or @-

FLAGS
  --yes        cancel without asking (needed when not on a terminal)
  --dry-run    check the reference and print the request; send nothing

INHERITED FLAGS
  --app module                  the application module
  --url base                    call a deployment (default: $SHEM_URL)
  --header, -H 'Name: value'    send a header with --url (repeatable)

EXAMPLES
  # schedule, then drop it
  shem trigger fn/remind to=ops --at 2026-12-24T09:00:00Z > t.json
  # (t.json: {"function":"remind","timer":"t-91aa..."})
  shem timers cancel @t.json --yes
  # {"cancelled":true}

  # after it fired, or a second time
  shem timers cancel @t.json --yes
  # {"cancelled":false}
```

## Acceptance criteria

1. `shem trigger <target> ... --at <time>` prints a timer reference naming
   its target and an id; the 202 carries `Shem-Timer` with the same id
   and the existing `Preference-Applied` and `Trigger-At` headers.
2. `shem trigger` without `--at` still prints `null`, and its 202 carries
   no `Shem-Timer`.
3. Given a pending timer, `shem timers cancel <ref> --yes` prints
   `{"cancelled":true}`, exits 0, and the call never runs, past its time
   and across a provider restart, on memory (in one process), SQLite,
   Cluster, Cloudflare and Golem (the property suite).
4. Given a timer that has fired, cancel prints `{"cancelled":false}`,
   exits 0, and the call's effect stands; a second cancel of a cancelled
   timer answers the same.
5. Racing a cancel against the firing, exactly one holds: `cancelled`
   true and no run, or false and the call runs (the property suite, many
   seeds).
6. An id never made answers `{"cancelled":false}`, exit 0.
7. Refusals exit 2: no reference; one that is not JSON or not a timer
   reference; a key that does not decode (400); no such actor, method or
   function (404); no `--yes` off a terminal; `--yes` with `--dry-run`.
8. `--url` unreachable exits 3; a verifier's 401 or 403 exits 4.
9. `--dry-run` sends no request and prints the route.
10. In process on memory, a reference from an earlier command answers
    `{"cancelled":false}` with the memory note on stderr.
11. `Http.provider` returns the reference from `triggerAt` and cancels
    through the routes; every router answers the routes with the same
    statuses and words.
12. guides/http.md (the routes, `Shem-Timer`, the 202 body), guides/cli.md,
    the guide's command-line and timers sections, and each provider's
    page document timers, their cancel and each limit.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent). Expected tightened: the route is target-scoped
  (`/timers/<id>/cancel` is read as actor `timers`, method `cancel`) and the
  202 carries a reference.
- 2026-12-16: John: `triggerAt` returns the timer reference (decision
  496).
- 2026-12-16: native-first listing and metadata (decision 496,
  research/shem-provider-native-listing.md); Cloudflare enumerates by its
  REST API.
- 2026-12-17: ticket 79 (shem output-schema) is in: add the timers commands'
  outputs to `OUTPUTS` in `code/shem/src/shem/cli/outputs.ts` in the same
  commit that adds the command (its stdout's Schema, `stdoutJson`, its stderr,
  a `passthrough` or `prompt` where it has one), documented in guides/cli.md's
  Output reference and copied to the website (`npm run output-schema` in
  shem-website). The tests enforce it: root.ts's `commandNames` does not
  compile without the entry, test/cli-output.ts (OUT1) fails on a command in
  the tree without one, and the checker every CLI capture runs
  (test/cli-capture.ts) fails on a line its entry does not describe. Use the
  shared `--json` flag (`(yield* root).json`; effect/cli refuses a command's
  own `--json` beside it) and `say(kind, text)` (errors.ts) for its own stderr
  lines. A refusal where the provider cannot serve the command writes
  `Unsupported` (`$defs`, exit 5) and its `Message` kind `unsupported`; ticket
  79's criterion 5 (the 501 and 403 refusals, validated) closes with these.
- 2026-12-17: the command must also add its line to Shem's skill,
  code/shem/skills/shem/SKILL.md (ticket 80), in the same commit:
  test/cli-skill.ts (SKILL2) fails when a command in the tree is not
  mentioned there as `shem <command>`, and SKILL3 runs every command line
  of its sh blocks against test/cli-app.ts with the exit code it states
  (exit 5's meaning joins the skill's exit codes with the first command
  that writes it).
- 2026-12-17: built on the `cli-inspection` branch (closed there; Golem
  parts held as below). Core: `internal/timers.ts` (the reference, the
  routes' paths, `Shem-Timer`, the answers), `Provider.trigger` and
  `triggerFunction` answer the timer's id at a time (`string | void`),
  a new `Provider.cancelTimer(target, id)`, `triggerAt` answers the
  `TimerRef`, `Invocation.cancelTimer(ref)`; memory and SQLite drop the
  armed timer from memory, then the store, answering once the removal is
  written; `Http.handler` answers the 202 with the reference and serves
  both routes; `Http.provider` reads `Shem-Timer` and sends the route;
  `shem calls` (`timer`, the text line's `timer <id>`) and `shem
  inspect` (`timer`) show it; the OpenAPI 202 names the reference and
  `Shem-Timer`. CLI `shem timers cancel` with its output schema
  (`TimerRef`, `TimerCancelled`), skill line, guide and website. Tests:
  test/cli-timers.ts (13), and the provider properties (each class:
  pending, fired, cancelled twice, unknown, race; restarts before and
  after; 40 races with both sides seen) on memory, SQLite and
  Http.provider. Cluster (ticket71.ts), Cloudflare (ticket71-timers.mjs,
  Miniflare) and Golem (scripts/timers.mjs, written, not run).
- 2026-12-17: open questions, chosen: the target-scoped routes, as the
  Spec has them; no `shem timers list` (`shem calls --kind timed` lists
  timers with their references; an alias would be a second spelling of
  one view), and timer cancel stays apart from `shem cancel` (a receipt
  and a timer answer different documents); "not pending" exits 0, as
  `shem cancel`. `shem timers` alone is a usage mistake (exit 2).
- 2026-12-17: adjustments. (1) A provider that gives no timer id keeps a
  timer no cancel reaches: its `triggerAt` answers a reference with a
  fresh id, which cancels nothing (`false`), so the law holds. (2) A
  composite's or an intercepted client's `triggerAt` runs in the
  caller's process (as before): its reference is cancelled there, in
  that process only. (3) Memory and SQLite keep no fired timer's record,
  so they never add `fired`. (4) Cloudflare drops the timer in one
  storage write under the alarm's lock but does not reset the alarm
  itself: the alarm also serves retries and the outbox, and woken early
  it finds nothing due and sets itself for the earliest timer left (the
  Spec's "resets the alarm", made lazily). (5) Cluster keeps Shem's own
  record of each pending timer (`~timer/<id>`) and cancels with a
  persisted `CancelTimer` to the entity, never reading Cluster's message
  storage (ticket 66's limit); the messages changed, so its `PROTOCOL` is
  2 (stop every protocol-1 runner first). (6) Golem: a router path for a
  `Trigger-At` keeps the call in a `ShemTimer` agent named by the id
  (new functions and one dispatch line; each helper call marked for
  ticket 32's `helperCall`), so an actor named `timer` is refused as a
  helper's name. (7) `shem inspect`'s text form is unchanged; `--json`
  carries the id. (8) Ticket 62 names no timer tool, so `shem mcp` has
  none.
- 2026-12-17: held on Golem (criteria 3 and 5 there, beyond the
  router): a `triggerAt` made inside a Golem actor or function worker
  still answers a reference that cancels nothing (routing the provider
  object's `trigger` with a time and `triggerFunction` through
  `ShemTimer`, an edit of existing code, waits on the router rewrite);
  Golem lists no timers (`shem calls` 501, the listing ruling), and
  `inspect` cannot show router timers (they are not in the actor's
  snapshot). To run: `SHEM_GOLEM_SERVERS=S7,S12 npm run test:parallel`
  in code/shem-golem (S7: timers, http-trigger-at; S12: DG6 and DG9 now
  pass through the timer agent), with its setup checks.
- 2026-12-17: decision 503 drops `helperCall`: the comments marking the
  timer agent's calls for it are removed (plain clients). Static rules:
  a timer's id is Shem's (`freshTimerId`, `t-` and a random UUID), but
  the cancel route takes it from the caller, so it now asks the timer's
  agent only once Golem's metadata says it is there, and no longer
  deletes one its ask made; an id with no agent answers
  `{"cancelled":false}` without a call. The timer still deletes itself
  after its `fire` (through the reaper, scheduled, not awaited). With
  decision 502, `shem calls` lists the router's timers on Golem (ticket
  67: a new read-only `look` method); a `triggerAt` made inside an agent
  stays held and unlisted.
- 2026-12-17: `ShemTimer` no longer deletes itself after it fires (decision
  503: helpers' deletion waits for ticket 32's `deleteHelpers` switch,
  each helper deleting itself at its own closing gate, no awaited method
  reaching it). To do at the rebase onto ticket 32: either put its
  deletion behind that switch and add it to ticket 91's leftover helpers,
  or, better, drop `ShemTimer` and keep a router timer in the actor's own
  snapshot timers (as `triggerAt` inside an actor does): an agent per
  timer, never deleted, grows with every timer set, and it existed only
  because the branch could not edit the router's delivery path.
- 2026-12-17: `golem-timers-cli-url` ran Golem's copy of Shem (ticket
  65's Log); scripts/timers.mjs now runs the core's bin, and `golem`
  and helpers-gone.mjs, through the core's test/children.js, each
  bounded.
- 2026-12-17: the cancel of a `triggerAt` made inside an agent comes with
  ticket 32, which now owns all of decision 504 (main-18, with decision
  509): it is done when ticket 32 lands and its checks show such a timer
  listed and cancelled. Ticket 100 (timer precision) builds on that
  snapshot after it.
- 2026-12-17: ticket 32's A.3 (decision 504): `ShemTimer` is gone. An
  actor method's timed call, through the router or by `triggerAt` inside
  an agent, is one of the actor's own timers, by id, dropped by its
  `cancelTimer`; a function's is a timed worker of its own
  (`ShemFunction("ft-<id>")`), its `run` scheduled by Golem and its
  `cancelTimed` a record `run` reads first (G55: Golem cannot cancel a
  scheduled invocation later). So a reference made inside a Golem agent
  now cancels and is listed. Checks: scripts/timers.mjs
  (`golem-timers-in-agent-*`, `golem-timers-listed`),
  scripts/timers-snapshot.mjs; run on Golem 2026-12-17, alone: all
  pass; mutants `timer-id-unkept` and `timed-run-unchecked` caught.
