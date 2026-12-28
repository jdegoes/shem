---
id: 177
title: "On Golem, a call whose actor's agent fails for good, with no send pending, may never end; and its interrupted end carries no defect report"
state: open
kind: bug
area: [provider-golem, core, provider-cluster, provider-cloudflare]
assignee: a823b6689371f217e (after ticket 111's IB checks pass)
created: 2026-12-27
updated: 2026-12-27
decisions: [391, 636]
resolution: null
closed_by: null
---

## Problem

High priority: a caller that may never hear an end is a hang.

On Golem, an actor's agent can fail for good: Golem leaves it
`Failed`, and every invocation sent to it after that is refused. A
call to such an actor may then never end:

1. **A read-only caller.** The router ends a call when an element's
   send fails (`gaveUp`, below). A caller that sends nothing more and
   only reads gives it no failed send to notice. Nothing is known yet
   to notice the failure then: not the router's poll of the call's
   inbox, not the call's lease, and not any read of Golem's own failure
   signal. This is unverified.
2. **No defect report.** When the call does end, its end is a bare
   `{"_tag":"Interrupt"}`. Under decision 636 a crashed callee's
   callers hear an interrupted end with a defect report naming it.
   Whether the other providers report one here is unchecked. A
   difference would be a bug under decision 391.

### Evidence: the send path already ends the call

Ticket 111's IB-G1 capture (`ib-g1c`, 2026-12-27, kept in
`/Users/john/.tmp/agent-a823-logs/t111/ibg1-capture/`). A test hook's
bug made the actor `ibecho`'s agent panic mid-call:

- 11:46:20.784: the agent fails (`Failed`, 2 invocations pending).
- 11:46:25.950: its sender (`ShemSender("pool-2-6")`) delivers the next
  element. Golem answers `RpcCallError remote-internal-error "Previous
  invocation failed: ..."`, so Golem does report the failure to a
  sender: this is not a Golem bug.
- 11:46:26.424: the call's inbox (`ShemInbox("pool-3-10")`) is sent
  `{"t":"end",...,"exit":{"_tag":"Interrupt"},"toCaller":true}`. That
  is the router's `gaveUp`: an element whose send failed ends the
  call, interrupted.
- 11:46:26.462: the router's poll reads that end, and the call closes.

### Evidence: two more cases of part 2 (ticket 111's `ib-all`, 2026-12-27)

Both are test-app bugs, since fixed, that crashed a callee. Each caller
heard a bare interrupted end and no report of what crashed
(`/Users/john/.tmp/agent-a823-logs/t111/ib-all.out`):

- **An actor's agent denied a host call.** `ibecho`'s turn read the test
  gate's log (`ShemLog.recentJson`), which its permission card did not
  grant. Golem denied the call, and the agent panicked and failed for
  good. Its sender's next delivery was answered "Previous invocation
  failed". IB-G1's caller heard only `{"interrupted":true}`.
- **A function run's defect.** `ibslow`'s pull ended, as a pull does,
  by failing with its `Done`. An `Effect.orDie` over the whole pull
  made that a defect (`ERROR: Error: {"_tag":"Done","value":30}` in its
  log), so the run died after taking all 30. IB-G3's sender heard
  `Cause([Interrupt(undefined)])`, and IB-G4's HTTP caller heard
  `{"interrupted":true}`.

## Expected

The law to propose: a callee whose agent has failed for good has
crashed. Under decision 636, its callers hear an interrupted end,
with a defect report naming the agent, within a bound derived from
what notices the failure and written down. This holds whether or not
the caller sends anything more.

## Plan

- A repro: a traced hook fails the actor's agent mid-call while its
  caller only reads.
- Find which part should notice (the router's poll, the lease, or
  Golem's own failure signal), quoting the code.
- Check whether core, Effect Cluster and Cloudflare end the call in
  their versions of this case (decision 391), and add the same check
  there if they lack it.
- A mutant: the router ignores the failure. Its exact set is recorded
  under ticket 171's rule.

## Done when

- The repro passes on Golem: the read-only caller hears an interrupted
  end with a defect report naming the agent, within the derived bound.
  It failed before the fix.
- The same check passes on core (memory and SQLite), Effect Cluster and
  Cloudflare.
- The mutant fails exactly its recorded set.
- Shem's guide and the website say what a caller hears when its
  callee's agent fails for good.
