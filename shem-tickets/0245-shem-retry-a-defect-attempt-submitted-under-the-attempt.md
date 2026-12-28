---
id: 245
title: "Shem: retry a defect attempt, submitted, under the attempt's key (S4)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-28
decisions: [481, 714, 720, 747, 762, 780, 784, 813, 818, 822, 825, 826, 860]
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

- S4 per the map on every provider, memory included (it has Retry; it has no
  "Retry anyway", decision 747).

## Plan

- Part of #187 (the umbrella).
- Depends on: #240 (a turn journal on `shem dev`).
- Map items: S4 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: a double click, a bulk job or a redelivery
  applies it once, a given key's requests are not rerun, an evicted one
  answers `Unconfirmed`, one interrupted at the crash runs again only to a
  function callee, a keyless
  attempt's are rerun, the end replaces the kept end.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
