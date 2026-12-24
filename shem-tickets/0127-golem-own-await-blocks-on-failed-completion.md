---
id: 127
title: "An own await whose release's completion fails can block forever: abort its host call"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: [707, 713]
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
