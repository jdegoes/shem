---
id: 492
title: "Golem: agent creation is capped near 40 a second, and finished ephemeral agents stay resident"
state: open
kind: bug
area: [provider-golem, tests]
assignee: null
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 467's measurements, on a fresh throwaway Golem 1.6.5 server,
alone under the suite lock, found two things. In both, each HTTP
request makes one ephemeral router agent (`ShemHttp`, decision 414).

- **Creation is capped.** With C requests in flight at once, the server
  answered 13.3 a second at C = 1, 34.8 at 4, 41.7 at 16 and 38.3 at
  64. Past about 40 a second the answer time grows with the requests in
  flight, as one queue's would: the median was 67, 105, 340 and 1598 ms.
  The server used at most 5 of the machine's 32 cores. A second run, on
  a busier disk, capped at 15 a second, with a median of 3.5 s at 64.
  A stack sample at 64 in flight has about three threads waiting all
  the time on SQLite's process-wide locks. These are `unixShmBarrier`
  when transactions begin and commit, `pcache1`, SQLite's malloc, and
  `findReusableFd` on opening a database. At 1 in flight there are
  almost no such waits.
- **Finished agents stay resident.** After 1,500 requests one at a
  time, each answered in 77 ms on average, the server held 16,820
  SQLite files open (1,384 at start) and 6,445 threads (574). That is
  about 16 files and 6 threads for each finished agent. The growth
  stopped near 950 agents, with no log record saying why. The answer
  time did not grow with it.

So Shem-on-Golem's HTTP throughput is capped near 40 calls a second on
this machine, whatever the load Shem puts on it: every HTTP call pays
one agent creation. The cap alone does not explain ticket 289's shared
part: it made only two or three agents a minute while each took 12 to
17 s, so there each creation was slow, not queued behind hundreds.
289's single 12 to 17 s creations are unexplained. The measured
counterpoint: held databases alone do not slow a creation, since a
lone one stayed at 77 ms with 16,820 SQLite files open, more than
289's server held. That the busy disk slowed each creation (other
suites shared it; on a busier disk the cap fell to 15 a second) is a
hypothesis, not tested. Diagnosing it is Golem's: Shem runs no load
experiment to settle it.

Golem's own fault: the router must be an ephemeral agent per request
(decision 414), and the time and the held files are in Golem's agent
setup. The report for John is G78 in
`~/Documents/golem-bug-reports-2026-12-16`, updated with these
findings, the two scripts that reproduce them, and the stack samples
in `evidence/G78/`. It has not been sent.

## Plan

- Shem does not emulate around it: no router pool, no batching of
  requests into fewer agents, no cache of agents.
- Checks that send many requests judge by progress, not by a wall time
  this cap cannot meet (ticket 467's test side).
- Close this ticket when a Golem release fixes G78, with ticket 467's
  two scripts rerun to show it.

## Log

- 2027-01-01: filed from ticket 467's measurements (agent a823, at the
  coordinator's ruling); G78 updated with both findings. The scripts
  and logs are in `/Users/john/.tmp/agent-a823-logs/t467/`.
