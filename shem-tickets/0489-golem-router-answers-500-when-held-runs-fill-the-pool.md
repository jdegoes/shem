---
id: 489
title: "Golem: the router answered 500 \"the router failed\" in function-table runs whose earlier checks left runs held"
state: open
kind: bug
area: [provider-golem]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-01
updated: 2027-01-02
decisions: [1082, 1086, 1402]
resolution: null
closed_by: null
---

## Problem

Ticket 118's F4 records the exact sets of Golem's function-table mutants
(`scripts/function-table-mutants.mjs`), each on a throwaway server. In
two mutated runs GFT14, the last check, failed on a call through the
router: `http://shem.localhost:<port>/shem answered 500:
{"defect":"the router failed"}`:

- refusal-sent, take A:
  `/Users/john/.tmp/t126-logs/f4-sets/A/refusal-sent.out`, server log
  `refusal-sent-server.log.gz` beside it;
- left-goes-on, take C:
  `/Users/john/.tmp/t126-logs/f4-sets/C/left-goes-on.out`, server log
  `left-goes-on-server.log.gz` beside it.

The same mutants' other runs passed GFT14, and every control passed it.
In those runs, earlier checks had failed under the mutant without
letting their held runs go (`hold: true`, each waiting on its `-go`
note), so each held run kept its pooled worker. That the held runs used
up the pool, and that this is what the router met, is inferred, not
shown. The router's cause (`failed500`, kept in `ShemLog("router")`)
was on the server, and it went with the server. F4's
`scripts/function-table.mjs` now prints the router's kept failures
when a run fails.

A 500 is the router's answer to a defect of its own. A call that finds
the pool full must hear a typed refusal (`Unavailable`) or wait its
turn, never a 500.

## Expected

With every pooled worker held by a run, a new call through the router
waits for a worker within its bound, or is refused typed, as the pool's
exhaustion is elsewhere (`exhaustedIn`, `unavailableResponse`). It
never answers 500.

## Plan

- Reproduce it on purpose, under the suite lock: hold every pooled
  worker of a component (a held run per worker, `ftsafe` with `hold`),
  then call through the router, keeping the server log and the
  router's `/~log`.
- Name the cause from the router's kept failure, fix it where the pool's
  exhaustion escapes as a defect, and add the check with its mutant.

## Done when

- The reproduction gives a typed refusal or a wait, never a 500, checked
  by a live test with its fail-first mutant.

## Log

- 2027-01-01 (third sighting, the cause now kept): F4's take D, with
  each check letting its held runs go and a failed run printing the
  router's `/~log`, met it again under unsafe-start-unrecorded, GFT14
  (`/Users/john/.tmp/t126-logs/f4-sets/D/unsafe-start-unrecorded.out`,
  server log beside it). The router's two kept failures say: "could not
  send to hbnote/arg:{"name":"ft-1798797026-14-go"}:
  RpcCallError remote-internal-error: Previous invocation failed: error
  while executing at wasm backtrace", the trap in a guest function taking
  a `PromiseId` and a `UInt8Array`. So what the router met was not a
  full pool: the note actor it sent to (GFT14's `-go` note) had failed in
  an earlier invocation, and the router answered that agent's failure
  500. The server log names that agent leasing `ShemInbox("pool-3-13")`
  in the same seconds. Why its invocation trapped is not yet read. The
  plan's first step stands (hold the pool, then call), and the trap is
  read from the server log before any fix.
- 2027-01-01 (agent a823, at the coordinator's request): a second
  router 500, from ticket 490's lg1. This was a fresh Golem 1.6.5 server
  held at its memory limit (RSS about 137 GB, 128 GiB usable for
  agents, from 12:37Z on), making counters through the router 16 at a
  time. Ephemeral routers trapped "Out of memory" (G60), which gave
  1,931 502s from Golem's gateway. Around counter 6870 the router itself
  answered 3 requests 500, 12 503 and 4 409. Golem logged counter
  6870's request (`/shem/counter/arg:{"start":9006870}/next`, router
  `ShemHttp()[973af2f2-...]`) as "API request succeeded" after
  57,044 ms, so the 500 was the router's own. It leased
  `ShemInbox("pool-3-10")`, then ensured `ShemSender("pool-2-11")` at
  13:02:33.9, 13:02:35.6 and 13:03:16.4 (41 s apart), invoked the inbox
  at 13:03:22, and answered at 13:03:30. The body was not recorded, so
  which Unavailable it was is unknown. End parity answers Unconfirmed
  with 500, which fits but is not shown. Evidence:
  `/Users/john/.tmp/agent-a823-logs/t490/lg1.log`, the server log
  `lg1-server.log.gz` beside it (the trace near line 27,369,000), and
  RSS and load in
  `/Users/john/.tmp/shem-golem-failed/2027-01-01T13-06-54-126Z-84318/`.
  This is a third path to a router 500, separate from the Failed agent
  (part 1) and the element send. It is read from the server log before
  anything is decided about it.
- 2027-01-01: the trap read (F4's tree at 9981069f6, control and
  `unsafe-start-unrecorded`, one take of the suite lock, 08:06 to
  08:14) answers the question of whose trap it is: Golem's. In the
  control, GFT14 deleted `ShemFunction("w-3-5-0")` at 13:09:28.957Z.
  At 13:09:29.011 the note actor `ShemHbnote(...-14-go)` failed in its
  `deliver`, completing that worker's promise. Its `lastError` is a
  trap in the `complete_promise` host call (the guest's
  `js_complete_promise` binding) with "Worker not found" for the
  deleted owner. The note actor stays Failed. That is a host call that
  traps, the case set aside as Golem's. The report is G43 in John's
  package (extended with this case) and the TODO is ticket 502. So
  there is no guest entry-point catch part: no catch in the guest is
  below the host call. This ticket's remaining parts are the ones
  already planned: the Failed-agent guard (part 1) and the element
  path's mutant.
- 2027-01-01: part 1 landed (decision 1082). A later call to an actor
  whose Golem agent is Failed answers 503 `Unavailable` `NotHosted`,
  `ran: false`, never a router 500. The call whose invocation failed
  ends 409 interrupted, by the router's look at the agent's status
  (`actorAgentFailed`), since a triggered `deliver` has no invoker to
  hear its failure. The check is `scripts/failed-agent.mjs` in the
  guard part, with a traced-only knob. The other component's untraced
  `ofail` shows a default deploy ignores the knob. Take fix4 caught
  `failed-agent-unwatched`, `failed-agent-500` and
  `fail-knob-untraced`, and their sets are recorded (decision 1082's
  evidence). Still to land: the element part's mutant
  `end-unwritten-on-rpc-failure`, then parts 2a and 2b (the
  coordinator's rulings). Part 2a drops a crashed turn of a triggered
  method as host.ts `crashed` does. Part 2b answers a crashed turn of
  an awaited method to its caller as a typed `CalleeDefect`, at
  protocol 15.
- 2027-01-01: part 2a landed (decision 1086). Core's host has
  `receiveCrashed(wire, defect)`, and Golem's `steady` catches a defect
  out of a triggered method (`crashedTurn`): the state `Ref` set back,
  the wire received as crashed, the agent not failed. The fail knob now
  crashes a turn (router-crashed-turn); Golem's own Failed path is
  reached by a second knob, `x-shem-test-trap-invocation;`, an
  interruption raised out of the invocation (router-failed-agent).
  Takes, each with its control passing: c2b recorded
  `fail-knob-untraced` (["router-failed-agent-untraced"]) and
  `steady-no-catch` (["router-crashed-turn", "router-failed-agent"]).
  c2b's `state-not-restored` also failed watch-moved ("the open calls
  could not be read 20 s after the last caller went", its deploy 77 s,
  126 hang calls), which c2c's rerun did not (logged in ticket 481).
  c2c recorded `state-not-restored` and `carried-call-not-ended`, each
  ["router-crashed-turn"]; the latter's words are now its claim, "not
  409 interrupted" (in c2b it answered 500 `{"defect": "Unavailable
  ..."}`, core's own end status for a mid-call-bound Unavailable).
  `failed-agent-500` and `failed-agent-unwatched` keep fix4's sets,
  recorded with part 1's knob; their check now uses the trap knob, so
  they are taken again with el1. Logs: `t126-logs/t489/c2b`, `c2c`.
  Still to land: the element mutant `end-unwritten-on-rpc-failure`
  (take el1) and part 2b.
- 2027-01-01: part 2b's take b2 failed at deploy. Golem refused every
  agent type: an enveloped method's declared error,
  `Schema.Union([Refused, CalleeDefect])`, is "ambiguous union: multiple
  object members without distinct `_tag` discriminators". Decision 1402
  (option A, the coordinator's): the declared error stays `Refused`,
  and a crashed turn answers it marked (`DEFECT_MARKER`), read back by
  `readRefused`. Both conditions the coordinator set are shown with the
  code lines, and `scripts/refusal-text-gate.mjs` checks them in setup,
  its four mutants each caught.
- 2027-01-02: part 2b live, at b3f1b481a under the suite lock. Take b3
  (00:55 to 01:15): the control (guard) passed; `defect-untyped` failed
  exactly router-awaited-crash ("the actor's agent is Failed"), its set
  recorded (`evidence/ticket-489/b3-defect-untyped.out.gz`); the
  router-checks file passed. The history files (calls, events,
  create-init, history; 02:00 to 02:02) passed, 18 oks. Still to land:
  the element mutant `end-unwritten-on-rpc-failure`, in ticket 578's
  take. 2b takes Golem's protocol 16 at its rebase, after F4's 15.
- 2027-01-02: the protocol order changed (the coordinator): with F4
  held on ticket 616, numbers are taken at the landing rebase by the
  ticket that lands first. Main is at protocol 14, so 2b lands with 15,
  as its tree already says, and F4 renumbers to 16 at its rebase. 2b
  lands now, rebased onto main: DECISIONS.md conflicted (resolved by
  appending); `test.sh` and Golem's README changed on both sides, so
  the setup part, markdownlint and check-landing ran again. The element
  mutant `end-unwritten-on-rpc-failure` still waits for ticket 578's
  take, so this ticket stays open.
