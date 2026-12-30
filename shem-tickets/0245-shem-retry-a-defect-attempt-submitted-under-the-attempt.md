---
id: 245
title: "Shem: retry a defect attempt, submitted, under the attempt's key (S4)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [481, 509, 714, 720, 747, 762, 780, 784, 813, 818, 822, 825, 826, 860, 915, 916]
resolution: null
closed_by: null
---

## Problem

Retry re-invokes a journaled defect attempt's method with the same argument as a
submission under a handle derived from the actor and the attempt (with
`--current`, the expected turn too). It runs under the attempt's own invocation
key, past the actor's kept end for that key: a bypass of the actor's table of
calls by key (decision 714) that Shem does not do today. The retry's end
replaces the kept end. Under a given key its requests are answered from the
callees' tables (decision 818); under a key that was not given they run again
(decision 720; decision 822, which amends 818). Whether that case
should change is S16, which does not block this.

A second change (decision 825): each request the retry re-sends that the first
run already sent carries the first run's send time, read from the journal's
turn that sent it, not now (`internal/host.ts:632` stamps now today), so a
callee that evicted it answers `Unconfirmed` (`internal/call-table.ts:63`)
instead of running it again. S1 must record that send time exactly (decision
826). A request open at the crash depends on its callee (decisions 826 and
860): to an actor, nothing runs and the retry hears the callee's end for the
call, interrupted or its own end if it finished or is still running, so it must
not rest on today's interrupt on the caller's departure, which ticket 101
removes (decision 509); a function may run it again, unless it ended first; an
unsafe function answers `Unconfirmed`. Replacing the
kept end with the retry's needs a change to `record`, which keeps the first end
(`internal/call-table.ts:72-76`).

## Expected

- **The retry** (S4): the method of a journaled defect attempt invoked again
  with the same argument, as a submission under a handle derived from the actor
  and the attempt (and with `--current`, the expected turn), whose caller is the
  operator; a double click, a bulk job or a redelivery applies it once.
- **Under the attempt's own key,** past the actor's kept end for that key: the
  one exception to the idempotency-key law (decision 714), and its end replaces
  the kept end for that key alone, so a later same-key resend hears the retry's
  end (decision 822).
- **Its requests:** under a given key, answered from the callees' tables
  (decision 818); one the callee evicted answers `Unconfirmed`, since each
  request the first run sent carries the first run's send time, read from S1's
  `sent` (decision 825); a request the first run never made carries now; under
  a key that was not given, they run again (decisions 720 and 822).
- **A request open at the crash** (decisions 826 and 860): to an actor, nothing
  runs and the retry hears the callee's end for the call; to a function, it may
  run again unless it had ended; an unsafe function answers `Unconfirmed`. None
  of it rests on today's interrupt on the caller's departure, which ticket 101
  removes (decision 509).
- **Guards:** `--attempt n` is refused once a newer attempt exists; it is
  refused if a turn other than an operator turn (S2, S3) was stored since the
  attempt; "Retry on the current state" runs under the original key on the actor
  as it is now. A rerun while it runs follows it; after it ended, it gets S2's
  answer with how the invocation ended.
- **On every provider,** memory included (memory has Retry and no "Retry
  anyway", decision 747).

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build"; after #240. #257 (S16) does not block
  it.
- Unblocks (needed by, or a gain for): #209, #266, and on the terminal #353.
- Depends on: #240 (a turn journal on `shem dev`), #118 (a handle runs at most
  once: the function tables on Cloudflare and Golem that a retry's requests are
  answered from).
- Map items: S4 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/retry-attempt.ts`, owned here; #257 adds a "keyless
  attempt" section): on memory, a double click, a bulk job or a redelivery
  applies it once; a given key's requests are answered from the callees' tables;
  an evicted one answers `Unconfirmed`; a keyless attempt's are rerun; each
  re-sent request carries its first send's time; the end replaces the kept end
  and a later same-key resend hears it; the newer-attempt and stored-turn
  guards refuse.
- **Integration:** `code/shem/test/cli-retry.ts` (owned here; #257 adds a
  section), on a real `shem dev` SQLite app the test starts (route, CLI and MCP
  tool); per provider, `code/shem-cluster/test/retry-attempt.ts`,
  `code/shem-cloudflare/test/retry-attempt.mjs` and `scripts/retry-attempt.mjs`
  in `code/shem-golem/test.sh`'s `shared` part, each starting its own throwaway
  server, with the crash cases: a request open at the crash runs again only to a
  function callee, and an actor callee answers its own end for the call.
- **Property** (`code/shem/test/properties/retry-attempt.ts`): generated
  attempts over callee kinds (actor, safe function, unsafe function), key given
  or not, and each request's state at the crash (ended, open, evicted), with
  duplicate deliveries: the outcome matches decisions 818, 822, 825, 826 and
  860, with a coverage check over every combination.
- **The law amended:** the guide's idempotency-key law ("within the window, the
  same key after its end ... nothing runs again") gains its one exception, the
  operator's retry, and `properties/call-table`, `properties/function-table`
  and `properties/receipts` are amended to it and stay green.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("retry an attempt (#245)")` block in #209's
  `code/shem-console/test/system/web/retry.walk.ts` (Playwright over `shem
  console --web`) and in #353's
  `code/shem-console/test/system/tui/retry.frames.ts` (Bun under a pty), landing
  with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
