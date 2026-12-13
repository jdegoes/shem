# Evidence for the Golem provider's measured claims

The figures that `README.md` (Deploy, Pool inboxes) and the comments in
`scripts/deploy-check.mjs` give for deploys on the main local Golem
server (1.6.1, macOS, 2026-12-12) come from the data here, and each
can be recomputed with the script named next to it. Tokens are
replaced by `<token>` and local paths by `<app>/`, `<scratch>/` or
`~/`; nothing else is changed. Every file is gzipped JSON or text.

## Data

- `runs/deploy-check-<id>.json.gz`: the results of 33 runs of
  `scripts/deploy-check.mjs` (each request: its send, status, answer
  time, and for router requests the router's trace, its receipt time
  `t0`, its agent id once traces carried it, and the creation Golem
  logged for that agent). The runs span the fixes of the fifth audit,
  so earlier runs show the code before them (a call's own inbox, no
  agent id).
- `runs/deploy-check-<id>-oplogs.json.gz`: for 31 of those runs, the
  oplogs of the check's actors and the trails of its slow requests.
- `creations-main-2026-12-12.tsv.gz`: every router-agent creation
  (`ShemHttp(...)`) in the main server's log of that day, one per line
  (end, duration in ms, agent), extracted with
  `scripts/creations.cjs`. The log itself (670 MB) is not kept.
- `stall/server-log-09-10-20-to-09-10-50.log.gz`: the main server's
  log from 09:10:20 to 09:10:50 UTC, around the invocation pause of run
  `1797066607729`.
- `crash/`: what a simulated crash leaves on the agent it lands on
  (`crash-probe.mjs`, run on a second server): `cp-crash.txt` (a crash
  while the agent waits inside its invocation) and `cp-none.txt` (no
  crash). Both have the same oplog entries and metadata but for times
  and ids; only the server-wide restart count differs. So no record on
  the agent proves that a crash landed on it, which is why
  `properties-delivery.mjs` and `trigger-at.mjs` now interrupt and
  resume instead, proven by the agent's own `Interrupted` entry.
  `server-count-demo.mjs` (output in `server-count-demo.txt`) shows the
  old proof wrong: two triggered runs wait inside their invocations,
  only the first is crashed, and the server-wide restart count rises
  (73 to 74), which the old check took as proof for either run; neither
  agent's oplog has an `Interrupted` entry.
- `snapshot-g2/`: a pool inbox held 16.1 s after an invocation on the
  second server (`-vvv` logging), during a deploy check:
  `oplog-pool-2-9.txt` (its oplog from 14:16:30 to 14:16:55 UTC: the
  invocation that ended at 14:16:35.939, then only queued requests
  until its snapshot entry at 14:16:52.025), `server-log-pool-2-9.txt`
  (its lines in the server log then: "Scheduling ArchiveOplog" at
  35.940, the next "Writing clean status checkpoint ... reason:
  snapshot" at 52.025) and `server-log-14-16-35.9.log.gz` (the server
  log around 35.94, where "Periodic snapshot saved successfully"
  follows its last invocation at once).

- `watch-held/`: `scripts/watch-held.mjs` on the second server,
  2026-12-12. `without-fix.txt`: two runs with the sweep and `check`
  judging as of when they run (`g2-deploy.sh nofix` makes that copy);
  `with-fix.txt`: three runs of this code.

- `final/`: the final runs of 2026-12-13 on the restarted main
  server, with no code change between them: `npm test` twice
  (`final3-t1.log.gz`, `final3-t2.log.gz`) and `npm run properties`
  (`final3-p.log.gz`); their deploy checks are
  `runs/deploy-check-1797182399635` and `-1797183494409`.

- `timer/`: `scripts/timer-prompt.mjs` on the main server,
  2026-12-13. `without-fix.txt`: the provider with each wake-up only
  scheduled (the waker's trigger left out), all 24 wake-ups 1,535 ms
  to 1,825 ms late; `with-fix.txt`: this code, 2 ms to 76 ms.

- `watch/`: how long after a gone caller its invocation was
  interrupted (`interrupt-latency.mjs <run>`, read from the
  `ShemHangs` agent's and the inboxes' oplogs on the main server).
  `interrupt-latency-1797090711796.txt`: each sweep a scheduled
  invocation, median 5.9 s, at most 14.9 s. `-1797091450658.txt`: the
  watch one sleeping invocation without a backstop, two calls never
  ended (`deploy-check-1797091450658-failed.txt`), and
  `pool-2-10-1797091450658.txt` that inbox's oplog: its last sweep at
  16:05:19.149, the deploy's update at 19.229, no sweep after it.

## Figures and their scripts

Run from `code/shem-golem`.

- Shem's part of each router request to an existing actor (its
  receipt to its answer's end, its actor's move apart), per run:
  `node evidence/scripts/shem-part.cjs evidence/runs/*.json.gz`. With
  the pool inboxes, 19 runs and 4,119 requests: at most 3,277 ms in 18;
  in run `1797066607729`, seven requests took 9,843 ms to 15,267 ms.
  Before them, up to 17,679 ms.
- How late Golem ran each of those requests' 100 ms timer (the schedule
  call to the first tick after it in the actor's queue), per run, and
  Shem's part with and without it:
  `node evidence/scripts/timer-lateness.cjs evidence/runs/*.json.gz`.
  23 runs with actor oplogs, 2,440 requests: median 1,143 ms late, 109
  over 2 s; at most 2,674 ms in 21 runs, 4,150 ms in `1797061520159`
  and 4,068 ms in `1797090084508` (this code, failed on it).
- The pause behind that run: `node evidence/scripts/pauses.cjs
  evidence/runs/*-oplogs.json.gz` (add `--activations` for the gaps
  before an agent-to-agent call's `activate` only). 79,939 gaps between
  two host calls of an invocation in 31 runs; one over 141 ms: 14,241
  ms, from +21.51 s, in `ShemOtick("arg:{\"run\":\"d1797066607729-3\"}")`.
  The server log in `stall/` shows the creations Golem held released
  from 09:10:47.8, as that invocation went on (09:10:47.75).
- The margins of `deploy-router-within-golem-hold`, matched by agent
  id: `node evidence/scripts/margins.cjs evidence/runs/*.json.gz` (7
  runs, 1,268 requests, 135 received over 3 s after their send: Golem
  began each creation 1.1 ms to 32.2 ms after the send; the router
  received the request 9.6 ms to 684.7 ms after its logged end).
- The same, matched by time, for the 10 runs before traces carried the
  agent id: `node evidence/scripts/time-matched.cjs
  evidence/creations-main-2026-12-12.tsv.gz evidence/runs/*.json.gz`
  (874 requests: 1.5 ms to 40.1 ms; 59.1 ms to 828.3 ms, and 9,001.6 ms
  for router #49 of run `1797064074738`). Router #86 of run
  `1797073701519` (a 15,067 ms creation, begun 3.9 ms after the send,
  ended 59.1 ms before the receipt) is in its output.
- Receipts and existing-actor invocations: `node
  evidence/scripts/receipts.cjs evidence/runs/*.json.gz` (22 runs with
  traced routers, 4,934 router requests, 584 sent before the deploy
  began, none of those received over 3 s after its send; receipts within
  3 s at most 2,977 ms after the send; 7,169 `exists` invocations, the
  longest 560 ms).
