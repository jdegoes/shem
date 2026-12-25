---
id: 153
title: "Golem: the shared part fails 31 checks on main under load (timeouts, interrupted streams, a hung timers check)"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-25
decisions: []
resolution: null
closed_by: null
---

## Problem

Golem's shared part, run on `origin/main` (e6106372, before tickets 113
and 151; the worktree `/Users/john/.tmp/t126-base`) as ticket 126's base
comparison, failed 31 checks under load. Its setup passed (1119 s); the
shared part failed after 5143 s, 823 checks ok
(`SHEM_GOLEM_PARTS=setup,shared node scripts/per-part.mjs`, log
`/Users/john/.tmp/t126-logs/base-golem-parts-1.log`; the server's run is
kept in `/private/tmp/shem-golem-failed/2026-12-25T09-13-37-198Z-72940`).

## Load and what else ran

The shared part ran from 02:49 to 04:14 (EST) on 2026-12-25, with load
averages around 6 (6.08, 6.17, 6.90 at 03:30). Beside it ran:

- Cluster full suites (`npm test` in `code/shem-cluster`), one at a time
  at first, then two at once (`origin/main` at db4d461e and ticket 126's
  branch, both with ticket 113's stage A, which hung widely: ticket
  113), then one alone, then single files and repeated runs of Cluster's
  `same-key` checks;
- ticket 113's agent's Cluster runs in its own worktree, and other
  projects' builds.

No other Golem suite ran (the Golem run lock was held for this run).

## The checks that failed, in their own words

- router-stream-live: the first element came 48921 ms in, the end
  49149 ms in.
- receipt-retention-bounded: `ReceiptNotFound`: no record is kept for
  otick.count receipt rc-ca0cf8c2-… (never submitted, or deleted after
  its retention).
- DR-6 a function call's worker and input slot reach their closing
  gates: `TimeoutError`, `0 !== 200`.
- DR-7 a starter's release waits for its calls to the input slot still
  under way, from any fiber: the owned call held on its latch: not
  within 60 s.
- DR-8 a call its owner interrupts deletes its agents only once its run
  has ended, and its owner waits for that end: the owned call held on
  its latch: not within 60 s.
- DR-10 a worker stopped with a read of its call's inbox under way, the
  call fenced and its time up meanwhile, hears interruption: the call's
  slot in a pool inbox: not within 60 s; the waiter answered 200
  "interrupted".
- DR-12 a caller's slot is freed only once both its reader and its
  writer have released it, and is not held again: `TimeoutError`.
- router-openapi: `TimeoutError`.
- golem-actors-list: `503 !== 200`.
- golem-actors-times: `TimeoutError`.
- golem-actors-paged: the pages listed other keys than expected
  (`arg:{"start":179818503261}`, `arg:{"start":1798185032}` where
  `arg:{"start":17981850322}` was expected).
- golem-actors-cli: `arg:{"start":17981850322}` printed.
- golem-calls-list, golem-calls-ended, golem-calls-scope,
  golem-calls-cancelled: `TimeoutError`.
- golem-calls-queued: the queued trigger calls-q-1798185032-2 listed
  (seen: []).
- golem-calls-in-agent-fired: the triggerAt t-5b0b42cf-… listed before
  its time.
- stream-paths-shem-call-long: no answer after 81545 ms:
  `{"interrupted":true}`.
- stream-paths-shem-call-url-long: no answer after 77216 ms:
  `{"interrupted":true}`.
- stream-paths-router-http-long, -rest-invoke-long, -bridge-stream-long,
  -bridge-invoke-long, -golem-cli-invoke-long: each answered
  `{"elements":[1,2],"end":{"tag":"Interrupt"}}` after 79878 to
  96536 ms, not `{"elements":[1,2,3],"end":{"tag":"Success","value":"done"}}`.
- oplog-page-answer: the router answered 0, `TimeoutError`.
- golem-timers-actor, golem-timers-in-agent-actor: `cancelled: false`
  where `cancelled: true` was expected.
- timers-snapshot: no progress for 2 min: stopped as hung.
- rerun-turn-cut-once: the oplog of
  `ShemTurnonce("arg:{\"run\":\"1798185032-cut\"}")` has no interruption
  and resume made during the cut.
- tree-unwritten: the tree changed while the part ran, under
  `shem-golem/.agents/skills/` (`SKILL.md` files). Nothing else of the
  suite ran in that worktree, so something the part runs (the Golem CLI,
  unverified) wrote them.

## Also seen on ticket 126's branch, under other load

Ticket 126's own full run (`/Users/john/.tmp/t126-logs/golem-parts-4.log`,
its shared part beside two Cluster suites at once) failed
golem-actors-list, golem-actors-paged, golem-actors-cli,
golem-calls-list and golem-calls-ended as here, and scribe, workspace,
http-client ("Golem did not start an agent the call needs in time"),
client-api, client-api-http, unstartable-callee (each ending
`Interrupt`) and creation-under-load, which passed here. Ticket 126
reruns its shared part at matched load before it lands.

## A likely common cause, unverified

Ticket 139's executor-starvation probe (`spin-starve`, queued on ticket
139's agent's branch, worktree `agent-ae3e45c1ff0b4a32a`) measures
whether the Golem server's executor is starved under load. Interrupted
streams near 80 s, timeouts and agents not started in time fit that,
but nothing here measures it.

## Ticket 139's findings (2026-12-25)

- **No starvation by a busy guest.** `scripts/spin-starve.mjs` (no
  Shem code, run ss3, Golem 1.6.5) ran 120 sleeps of 250 ms beside a
  60 s CPU-busy agent. None was over 1 s late, and the longest was
  670 ms. A fresh agent answered in 160 ms beside the spin, against
  120 ms alone. So one busy agent does not starve the executor. The
  same probe on the same server type 40 minutes earlier (run ss2,
  just after another full suite) took 3.8 s for a fresh agent alone.
  So the server's speed varies widely with the machine's state, not
  only with its load average (3.5 to 5 then).
- **A traced router stalled itself** (decision 774). Before ticket
  139, a traced router whose poll took 1 s or more wrote it into
  ShemLog `poll-slow-<k>s` at once, while it held its call. The first
  write made the log: a host call that held the router 20 s on a slow
  server. Each later write cost about 1 s of host calls. A router that
  does not poll for `CALLER_LEASE` (10 s) has its live call fenced, and
  its caller hears `{"interrupted":true}`, or `Interrupt` as the end
  of a stream. Inference, not verified: the shared part runs traced,
  and its streams answered `Interrupt` near 80 s and `{"interrupted":
  true}` (`stream-paths-*-long`) fit this. Those runs were on main
  before decision 774, so a rerun on main after it is the test.
- **Server-wide slow stretches remain.** In ticket 139's mutant run,
  every agent but a frozen worker advanced about once every 220 ms for
  a second or more at a time. Neither a busy guest (above) nor SQLite
  (no slow statement logged then) explains it. Unexplained.

## A server-wide stall in ticket 144's run mc-g1 (2026-12-25)

- `scripts/mid-call.mjs` run mc-g1 (log `/Users/john/.tmp/t127/mc-g1.log`,
  server log kept at
  `/private/tmp/shem-golem-failed/2026-12-25T12-55-17-724Z-74992`)
  answered five live router calls 409 interrupted, 82 s to 92 s in:
  each one's router went about 10 s without polling (the slowest poll
  10.5 s, then 9.7 s, 9.6 s, 7.4 s, 6.3 s), so its caller's lease
  (`CALLER_LEASE`, 10 s) lapsed and the inbox fenced the call.
- Golem's server log shows the whole server slowing at once, not one
  agent: about 1,000 lines a second until 12:53:03Z, then about 50 a
  second for 11 s and more, every agent at once (routers, inboxes,
  workers). The one minute load rose from 6.4 to 8 to 9 at 12:53:08Z;
  RSS was flat at 7 GiB. No agent was being made, and the one actor turn
  busy in its own code (`longturn.spin`) had ended at 12:52:24Z.
- Inference, unverified: the same server-wide slow stretch as the
  mutant run's above. Ticket 144's checks ran unchanged code paths for
  these calls, which passed in runs mc-f2 and mc-f3 just before.

## Done when

- Each failure above is traced to its cause: the server starved (by
  ticket 139's probe or another measure), a check's bound not derived
  from what it waits on, or a defect, and each defect is fixed or has a
  ticket of its own.
- The shared part passes on main at the load above.
- tree-unwritten's writes under `.agents/skills/` are explained, and the
  part writes nothing to the tree.

## Log

- 2026-12-25: filed by ticket 126's agent.
- 2026-12-25: ticket 139's probe and the slow-poll stall added (decision 774).
- 2026-12-25: ticket 144's run mc-g1 added, a server-wide stall that
  fenced five live calls.
