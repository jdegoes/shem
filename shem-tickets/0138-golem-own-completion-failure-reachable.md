---
id: 138
title: "Can a worker's completion of its own promise fail visibly to the guest on Golem 1.6.5?"
state: closed
kind: bug
area: [provider-golem]
assignee: agent (ticket 127 session)
created: 2026-12-24
updated: 2026-12-24
decisions: [713, 716, 718]
resolution: fixed
closed_by: d93deb21
---

## Problem

Ticket 127's hang needs `completeOwn` to see a failed completion: an
`Agents.Promises.complete` of a worker's own promise that fails other
than with `PromiseAlreadyCompletedError`. Decisions 707 and 713 assume
that this can happen (G52). Nothing has shown it does.

From Golem's `v1.6.5` source (read, not run):

- `complete_promise` (`golem-worker-executor/src/durable_host/golem/v1x/mod.rs:182-295`)
  is synchronous and `NotCancellable`. For a promise on the local
  executor (an own promise is the worker's own), it returns the
  `completed` bool (lines 241-248). On any error it returns
  `Err(handle.trap(err))` (lines 249-251), which traps the invocation
  instead of returning to JavaScript. Errors from `start` or `replay`
  (lines 203-224) are `?` and also trap.
- `@golemcloud/effect-golem` 2.0.4 (`dist/component/Agents.js:446-455`)
  maps `false` to `PromiseAlreadyCompletedError`, which `completeOwn`
  counts as completed. Its `AgentsHostError` catches only a JavaScript
  exception from `pc.completePromise`.

If no JavaScript exception can come from that call for a well-formed
own promise, a failed completion never reaches `completeOwn`. Ticket
127's hang is then unreachable on 1.6.5, and the guide's "known hang"
overstates it.

## Expected

The question is settled one way or the other, with its source cited:

- whether the bindings (`golem:api/host@1.5.0` as wasm-rquickjs 0.4.16
  lowers it) can throw for `completePromise`;
- whether a host error there is always a trap;
- what a trapped invocation does next under Shem's retry policy.

## Plan

1. Read the generated binding for `complete-promise` in wasm-rquickjs
   0.4.16 (how a host `Err` reaches the guest) and the trap path in the
   1.6.5 executor.
2. Where it can be done without emulation, show it live: a test app
   method that completes its own promise while `promise_service.complete`
   would fail. Otherwise, record why no live check can be made.
3. Per decision 716: if unreachable, the guide, the Golem page,
   `awaitOwn`'s comment and `code/shem-golem/README.md` say the hang
   cannot happen on 1.6.5, and ticket 127 stays blocked only on G73.
   If reachable, record how, and ticket 127 keeps the hang named.

## Done when

- The answer is recorded in a decision with source citations, and the
  four docs say it.

## Log

- 2026-12-24: settled, decision 718. On Golem 1.6.5 a failed completion
  of an own promise traps the invocation (`v1x/mod.rs:241-252`) and
  never reaches JavaScript. `scripts/complete-trap.mjs` (shared part)
  pins it live. Its probe completes an own promise id that was never
  created: "Promise not found", the agent `Failed`, no answer from its
  JavaScript. Mutant `complete-returns` was caught. Two runs, logs in
  `/Users/john/.tmp/t127/`. The four docs now say the hang cannot happen
  on 1.6.5.
