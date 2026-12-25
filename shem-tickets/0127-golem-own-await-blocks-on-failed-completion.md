---
id: 127
title: "An own await whose release's completion fails can block forever: abort its host call"
state: blocked
kind: bug
area: [provider-golem]
assignee: agent (ticket 127 session)
created: 2026-12-24
updated: 2026-12-24
decisions: [707, 713, 715, 716, 717, 718]
resolution: null
closed_by: null
---

**Priority: high** (a hang).

## Problem

Priority is high because this is a hang.

A pooled worker's own awaits, such as the run's cancel await (`awaitOwn` of
`cancelOf`), are ended by the run's own release. `releaseOne` or `releaseOwn`
completes the promise with the release marker (`ownReleased`). When that
completion fails (G52), an await whose host call is already queued, or already
started, blocks on a promise nothing will complete. The run's end joins that
await, so the invocation never finishes.

Decision 707 marked a promise released before its completion and had `awaitOwn`
check the mark in the same synchronous step as it registers. That closes the
case of an await that has not yet registered. It cannot close the case of an
await that registered before the mark, because its host call starts later.

The full run on main of 2026-12-23 (full-main-1, shared part,
`await-dropped-order`) found 18 of 125 own awaits whose `get_promise_result`
Start came after their own marker completion. One worker,
`ShemFunction("w-3-5-0")`, shows the pattern three times. The first:

- 237 `complete_promise` (`releaseOne(cancelOf)`), its End at 238 (`completed:
  true`);
- 239 `Cancelled start=200` (a timer);
- 240 `get_promise_result`, its End at 241, which answered the marker at once.

The completion succeeded, so nothing hung. With a failed completion, entry 240
would have blocked.

## Why a synchronous thunk cannot fix it (source)

Each point gives what the source says.

1. `@golemcloud/effect-golem` `dist/component/Agents.js:431-440`:
   `Promises.await` is `acquireUseRelease(pc.getPromise(id), () =>
   Effect.tryPromise(() => handle.get()), dispose)`.
2. wasm-rquickjs (`golemcloud/wasm-rquickjs` main),
   `crates/wasm-rquickjs/src/imports.rs:134-140` and `249-251`: an async
   import's JS bridge "builds the import future during the JavaScript call and
   returns it as a `Promised` value". Its body (about line 284) is
   `abortable_import(&ctx, async move { <import>.await })`, a Rust async block,
   which runs nothing until it is polled.
3. Same repository, `skeleton/src/internal/custom_invocation_context.rs`:
   `scoped_import` is `Promised(Box::pin(scoped(future)))`, described as "a
   future that is created now and polled later". `scoped` wraps "an import
   future so that the host call it starts" is attributed to the caller's scope.
4. rquickjs (`golemcloud/rquickjs`, branch `v0.14.0-patched`, which
   wasm-rquickjs pins):
   - `core/src/value/promise.rs:243-250`: `Promised::into_js` calls
     `Promise::wrap_future`, which ends with `ctx.spawn(future)` (line 77);
   - `core/src/context/ctx.rs:434-438`: `spawn` is `get_opaque().push(future)`;
   - `core/src/runtime/opaque.rs:233-237` and
     `core/src/runtime/spawner.rs:34-46`: `push` queues the future on its
     owner's scheduler and only wakes the driver. The future is first polled
     later, in `Spawner::poll`.
5. Golem (`golem` v1.6.0-rc2-23),
   `golem-worker-executor/src/durable_host/golem/v1x.rs:1887-1911`:
   `HostGetPromiseResult::get` is an async host function. It writes its oplog
   Start (`DurableCallSession::start_access`) only once it runs, after an
   `.await`. For 1.6.5 this is an inference.
6. `complete_promise` is a synchronous import: its Start and End are adjacent,
   with no `CompletionDelivered`. A release made in the same JavaScript turn
   therefore always lands before the await's queued future is polled.

## Proposed design

Abort the await's import when its completion fails.

- `awaitOwn` makes its host call under wasm-rquickjs's import abort:
  `withSignal(signal, fn)` from `wasm-rquickjs:import-abort`, with one
  `AbortController` for each await. The signal is kept in the await's `pending`
  entry.
- When a completion fails, `releaseOne` and `releaseOwn` abort that signal.
  According to `skeleton/src/internal/import_abort.rs`:
  - when the signal aborts before the import finishes, the import's promise
    rejects with `signal.reason`, and the bridge drops the import future;
  - "Dropping a started import cancels its component-model subtask";
  - "A signal that is already aborted when the import would start rejects the
    promise without starting the import".

Either way the await ends, whether its host call had started or not.

- `releaseOne` and `releaseOwn` then always wait on the await's `done`. It now
  ends in every case.
- The judge (decision 713's `blockedOwnAwaits`) needs no change. Its known-hang
  case becomes a pass, and the offline known-hang assertion is turned into the
  fixed behaviour.

## Proofs needed before building

Each of these comes from source, with file and line cited:

1. The wasm-rquickjs that Golem 1.6.5 embeds (its version, read from the 1.6.5
   release's sources or lockfile) has import-abort
   (`wasm-rquickjs:import-abort`, `withSignal`), and an async import made inside
   `withSignal` takes the signal.
2. Golem's handling of a dropped `get_promise_result` subtask is durable on
   replay. Specifically, for the `Cancelled` entry it records (a `Cancellable`
   `DurableCallSession`), a replay of the invocation that reaches it:
   - does not block;
   - does not trap with a divergence;
   - ends the replayed await the way the live one ended.

If it does not, write a new G-entry (a repro and diagnostics in the bug folder,
unsent) and bring the design back.

## Tests

- **Offline.** `scripts/own-release-check.mjs`'s lazy-start host (decision 713:
  the fake's host call starts on a later poll, modelling the spawner) with a
  failed completion. Today the await is asserted to be the known hang. Under the
  design, it ends, and it asks the host nothing more.
- **Mutant `abort-dropped`.** The abort on a failed completion is removed. The
  offline lazy-start, failed-completion case catches it as the hang. A live run
  has no case that can fail a completion on demand, so the mutant is offline
  only; its comment says why.
- **Live.** `await-dropped-order` as decision 713 leaves it (the hazard judge).
  `released-unchecked` is offline only since decision 713.
- **Docs.** The guide's known-hang note, decision 713's restated claim in
  `code/shem-golem/README.md`, and the website's Golem page are updated to say
  the hang is closed.

## Done when

- The abort is built, with the two proofs above cited, and the offline
  lazy-start, failed-completion case turned to the fixed behaviour.
- Once the abort exists, a live check is found that can tell a late
  registration (mutant `released-unchecked`) from a lawful early await, or
  the reason none can is recorded.

## The proofs, read on 2026-12-24

**Proof 1 fails.** No Golem release has import-abort. The design cannot
be built on Golem 1.6.5 (G73, in the bug folder, unsent):

- Golem `v1.6.5` pins wasm-rquickjs 0.4.16 (`Cargo.toml:338`,
  `Cargo.lock:12019-12022`). The crate from crates.io has the same
  SHA-256 as the lockfile's checksum. The installed `golem` 1.6.5 binary
  names `wasm-rquickjs-0.4.16` and no `import-abort`. Shem's component
  that it built (`golem-temp/agents/shemgolem_effect_main.wasm`) has no
  `import-abort` or `withSignal` either.
- wasm-rquickjs 0.4.16 has no `import_abort` module and no `withSignal`.
  An async import's bridge is a plain `#[rquickjs::function] async fn`
  (`src/imports.rs:132-140, 259-312`), and nothing JavaScript holds can
  drop its future.
- Import-abort first appears in wasm-rquickjs 0.5.6 (2026-11-27). 0.5.5
  has none. 0.5.8 has `skeleton/src/internal/import_abort.rs:1-7,
  52-56`, `skeleton/src/builtin/import_abort.js` and
  `src/import_abort.d.ts`, and every generated async import goes through
  `abortable_import` (`src/imports.rs:251, 284`). The ticket's citations
  were to wasm-rquickjs `main`, which is newer than anything Golem has
  released.
- Golem `v1.6.6` (tagged 2026-12-23) still pins 0.4.16. Only Golem's
  `main` (`f2abc3e200`, 2026-12-24) pins 0.5.8.

**Proof 2 holds from the executor's source** (`v1.6.5`, and the same
code on `main`). It is moot until a release ships proof 1:

- `get` is a `Cancellable` `DurableCallSession`
  (`golem-worker-executor/src/durable_host/golem/v1x/promises/mod.rs:148`;
  `main`: line 379). A dropped `get` is recorded as `Cancelled`.
- On replay, a `Cancelled { partial: None }` is
  `UndeliveredTerminal::CancelledWithoutPartial`
  (`durable_host/concurrent/call/mod.rs:750-768`). The accessor path
  parks the replayed call "so the deterministic guest drops the future
  at the same point it did live"
  (`concurrent/call/completion_replay.rs:255-277`,
  `park_undelivered_forever`; `main`: line 310). It does not trap with a
  divergence, and it does not complete. The replayed await ends as the
  live one did, by the guest's abort, because the abort follows the
  recorded `complete_promise` End, which replays as recorded.
- An abort before the import starts writes no `Start`, so there is
  nothing to replay.
- Caveat, an inference: the park depends on the replayed guest aborting
  at the same point. If it did not, the replay would wait silently, as
  in G69.

**A finding for the design** (an inference from source, not run):
`withSignal` covers only the imports that `fn` starts synchronously
("Imports that `fn` starts after an `await` do not take the signal",
`src/import_abort.d.ts`). `Agents.Promises.await` calls `handle.get()`
in the `use` step of an `acquireUseRelease`, in a later Effect step than
`getPromise` (`@golemcloud/effect-golem` 2.0.4
`dist/component/Agents.js:431-440`). So `awaitOwn` would have to call
`getPromise` and `get` itself, with `get` inside `withSignal`'s
synchronous `fn`, and dispose of the handle as the SDK does. That
changes what the own-awaits rule in `scripts-check.mjs` accepts.

**Ticket 138, also from source:** on 1.6.5, `complete_promise` may never
fail visibly to the guest for a worker's own promise. For a local
promise it either returns `completed` (true, or false for one already
completed, which `completeOwn` counts as done), or traps the invocation
(`golem-worker-executor/src/durable_host/golem/v1x/mod.rs:241-252`,
`handle.trap(err)`). A trap is retried from the oplog instead of being
returned to JavaScript. If that holds, the hang this ticket names cannot
happen on 1.6.5.

## Revised design (a proposal, decision 716)

1. Now: ticket 138 settles from the 1.6.5 source, with a live check
   where one can be made, whether `completeOwn` can ever see a failure
   for an own promise.
   - If it cannot, this ticket's hang is unreachable on 1.6.5. The
     guide, the Golem page, `awaitOwn`'s comment and
     `code/shem-golem/README.md` say so in place of "known hang", and
     the offline lazy-start, failed-completion case is kept as the
     model of what would happen.
   - If it can, the hang stays named and this ticket stays blocked.
2. Later: once a Golem release embeds wasm-rquickjs 0.5.6 or later
   (G73), build the abort as proposed above, with `awaitOwn` making the
   `get` call itself inside `withSignal`. Re-read both proofs against
   that release's lockfile and executor before building.

Nothing is built around the missing abort meanwhile: no retried
completion, no helper agent completing the promise, no bound on the
join.

## Log

- 2026-12-24: proof 1 fails (Golem 1.6.5 and 1.6.6 embed wasm-rquickjs
  0.4.16, no import-abort). Proof 2 holds from source. G73 written,
  unsent. Blocked on a Golem release with wasm-rquickjs 0.5.6 or later,
  and on ticket 138. The ticket's tests, mutant and doc changes are not
  made, since there is no abort to test.
- 2026-12-24: decision 717, the coordinator accepted decision 716's
  revised design, provisional until John confirms it. Decision 718,
  ticket 138 closed: the hang cannot happen on Golem 1.6.5, since a
  failed own completion traps the invocation instead of reaching the
  code, and the four docs say so. This ticket stays blocked on G73 for
  a Golem that would hand such a failure to the code.
