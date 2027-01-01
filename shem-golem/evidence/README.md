# Evidence for the Golem provider's measured claims

The figures that `README.md` (Deploy, Call inboxes) and the comments in
`scripts/deploy-check.mjs` give for deploys on the main local Golem
server (1.6.1, macOS, 2026-12-12) come from the data here, and each
can be recomputed with the script named next to it. Tokens are
replaced by `<token>` and local paths by `<app>/`, `<scratch>/` or
`~/`; nothing else is changed. Every file is gzipped JSON or text.

## Data

- `runs/deploy-check-<id>.json.gz`: the results of 54 runs of
  `scripts/deploy-check.mjs` (each request: its send, status, answer
  time, and for router requests the router's trace, its receipt time
  `t0`, its agent id once traces carried it, and the creation Golem
  logged for that agent). The runs span the fixes of the fifth audit,
  so earlier runs show the code before them (a call's own inbox, no
  agent id).
- `runs/deploy-check-<id>-oplogs.json.gz`: for 51 of those runs, the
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
  `runs/deploy-check-1797182399635` and `-1797183494409`. They are
  from before the second round of fixes. For that round (the nine runs
  `1797191520855` to `1797205646371`), no sequence passed in full.
  `round2-*.log.gz` hold the last sequence with this provider code:
  `npm test` passed (`round2-t1-1797202211441`), then failed only
  `deploy-signal-while-loading` (`round2-t2-1797203705934`; the 9.9 s
  were Golem's deletion, `deploy/`). `npm run properties` and both
  separate suites passed. Then, after the check took that deletion off,
  `npm test` failed (`round2-t1-1797205646371`) on a router creation
  begun 73 ms after its send, a 60 s disconnect, and a move-guard case.
  The provider's README (Disconnects, Deploy) says why for each.
  `round3-*.log.gz`: the third round's sequence, 2026-12-14, each on a
  fresh server of its own (`scripts/golem-server.mjs`), with no code
  change between them: `npm test` twice (`round3-f-t1`, `round3-f-t2`,
  160 checks each, all passed), `npm run properties` (`round3-f-p`),
  and the two separate suites (`round3-f-pd`, `round3-f-pr`), all
  passed; no server or directory was left behind.

- `logged/`: Golem's own server-log records (round 3, 2026-12-14).
  `mover-update-2026-12-14.log.gz`: the DEBUG records naming one
  mover on an `npm test` server, its instance re-made for Golem's
  automatic update and its component compiled for 5,015 ms; the
  `shem-part-proof` check proves that pause from them.
  `router-interrupt-dropped-2026-12-14.log.gz`: the DEBUG records of a
  router on a throwaway server whose invocation Golem picked up, then
  dropped its interrupt as "idle" 18 ms later, and whose code went on
  running. `router-60s-main-2026-12-13.txt`: the main server's records
  of the router behind the 60,650 ms disconnect (its oplog at 5,097
  entries 60.5 s after the dropped interrupt). Each was found with
  `scripts/golem-log.mjs`; the provider's README, Disconnects, has the
  account. `move-guard-otick-main-2026-12-14.txt`: the main server's
  registry lookups around run `1797204847`'s move-guard actor: it was
  made at 00:13:33.17, about three seconds after the case before it
  switched the environment back to deployment 182 (the switches show
  as `Get deployment components` at 00:13:30.08 to 30.16), Golem
  looking its component up by id as it made it, and was on the newer
  deployment's revision (219, not 218); Golem logged no update of it.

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
  `watcher-remade-1797185648574.txt`: a slot's watcher deleted and
  made again for a new revision, its `watch` run 7.9 s after the
  router triggered it (Golem's creation hold), the gone caller's
  invocation ended 6,429 ms after it went; watchers were then updated
  by snapshot, never deleted (the pool and its watchers are gone now:
  README, Call inboxes). `interrupt-prompt.txt`:
  `scripts/interrupt-prompt.mjs` with the watch's look at the routers
  disabled (end wires 3,311 ms to 3,403 ms after Golem's interrupt of
  the router, failed) and with this code (37 ms to 64 ms); then with a
  sixth call whose router Golem ends between its send and its first
  poll, without the poll made before the send (one invocation still
  open 15 s later, failed) and with it (49 ms to 101 ms).
  `disconnect-prompt-proof.txt`: `deploy-disconnect-prompt` in run
  `1797195895497` before it took Golem's proven part off (three end
  wires 1,172 ms to 2,842 ms after Golem's interrupt, failed), and the
  same three replayed with the proof (989 ms to 2,563 ms of each
  Golem's, 168 ms to 279 ms left).

- `deploy/`: `scripts/deploy.mjs` with each mover's creation held 35 s
  by a proxy in front of Golem's REST API, on the main server,
  2026-12-13: `mover-creation-held-before.txt` with the creation
  bounded as a REST call (30 s: given up, exit 1) and
  `mover-creation-held-after.txt` with the load's bound (every new
  revision loaded before its deployment, exit 0).
  `signal-while-loading-delete-held.txt`: `deploy-signal-while-loading`
  failing at 9,928 ms after the signal, and the server log's 9,914 ms
  `delete_worker` of that mover, whose creation Golem's 33 s
  compilation held.

- `golem-502/`: Golem's 502 "Raw HTTP upstream failed", on throwaway
  servers (Golem 1.6.4), 2026-12-14.
  `rejected-session-2026-12-14.log.gz`: the server log's lines for the
  router of a `log` read that `npm run properties:delivery` got a 502
  for, four other servers busy on the machine: Golem made the router
  agent and ran its initialization, then rejected the request's
  invocation session 21 ms later ("Invocation session start was
  rejected", then the worker service's "HTTP invocation session was
  rejected, reason: 6, error: Runtime error: stream session index is
  newer than the requested horizon"), before any of the router's code
  ran. `router-defect-before.txt` and `-after.txt`: `die-probe.sh`
  (three requests whose router dies, by the traced `x-shem-test-die`)
  against the provider without and with the router's own 500: 502 each
  time, then 500 `{"defect":"the router failed"}`;
  `router-defect-before-server.log.gz` that server's lines for the
  first ("HTTP invocation session finished with failure", "Component
  trapped", the JavaScript error).

- `executor-stopped/`: two throwaway Golem 1.6.4 servers whose
  executor stopped taking calls in the middle of an `npm test` run,
  2026-12-14, each with three other full runs busy on the machine (load
  average about 19 to 25): one of four runs in each of two waves. Both
  stopped at the same point. `held-bound`'s HB-C1 had passed, and
  HB-C2's run was polling its tally. In each, Golem's executor began
  writing an agent's clean status checkpoint ("Writing clean status
  checkpoint", `write_status_checkpoint` in
  `golem-worker-executor/src/services/worker/worker_service.rs`, which
  first catches up the agent's durable stream session index) and never
  logged it written. Every later checkpoint write then never finished
  either: 14 in the first run from 18:32:08.69 UTC, and 14 in the
  second from 19:06:03.16, the first a pool inbox's after a `sweep`
  (`checkpoint-writes.txt.gz`: each write begun and each finished, from
  a second before). A router waiting on that inbox never got its
  answer. From then on no request was answered: each new router got as
  far as the worker service's "Calling agent ... on pod" and no
  further, HB-C2 to HB-CH2 each timed out at 3 minutes, and `throughput`
  was stopped as hung. In the first run, two requests sent by hand at
  18:54 (one to a tally that existed) were unanswered after 15 s, while
  the server's health check answered at once. `run1-test-run.txt.gz`
  is that run's output, and `run2-test-run.txt.gz` the second's, where
  `progress.mjs` found the server unanswering and failed the checks
  after it at once. `run1-server-log-18-32-08.6-to-end.log.gz` and
  `run2-server-log-19-06-02.9-to-19-10.log.gz` are the server logs from
  just before each stop. After it they hold only health checks,
  shard-lease renewals, a few agents' timer polls and the worker
  service's own records, about 50 lines a minute against tens of
  thousands before. `run1-sample-18-54.txt.gz` and
  `run2-sample-19-10.txt.gz` are `sample` of each server process, at
  0 % CPU: every thread parked (tokio workers, about 1,150 idle SQLite
  connection workers), none busy. So Golem's executor waited, idle, on
  a status write that never completed; no Shem code was running. Not
  seen in the runs before these two waves. `progress.mjs` now asks the
  server one new request after a check that hangs or fails. If that
  goes unanswered, it says so and fails every later check at once, not
  run. A third run, in a third wave after the fixes of that day, stopped
  otherwise, in `deploy-check`'s setup. From 19:53 UTC Golem began 379
  agent creations (`create_worker`, nearly all router agents) and
  finished 266, the slowest in 25.6 s. The rest, the probe's router at
  19:54:54 among them, never finished. After 19:55:13 the executor
  logged nothing but lease renewals, yet it still answered a call to
  interrupt at 19:55:56, so it was not stopped outright as in the first
  two runs. Every checkpoint write it began was written this time.
  `deploy-check` died on a setup request's timeout with no line of its
  own, and now says such a failure with its place in the script.
  `run3-test-run.txt.gz` is that run's output,
  `run3-creations-19-53-to-end.txt.gz` the worker service's records of
  each creation it asked for and each answer, and
  `run3-server-log-19-55-12-to-end.log.gz` the server log from just
  before the executor fell silent. No `sample` was taken before
  teardown.
- `oplog-read-during-delete/`: Golem 1.6.4 answering a read of an
  agent's oplog with 500 while the agent was being deleted, on a
  throwaway server with three other full runs on the machine,
  2026-12-14. `rerun-once`'s actor cut read the oplog of a function's
  worker, `ShemFunction("8206ff78-…")`, as its end came. Shem's reaper
  had asked for the worker's deletion at 19:17:47.068 UTC, and the
  read, sent at 19:17:47.133, failed at 19:17:47.155 with "oplog of
  … is unreadable: missing oplog entries in range [36..=36]", a
  "Non retryable executor error", one tenth of a millisecond after the
  deletion finished. An agent already deleted is answered 404 or 400
  "does not exist". `server-log-19-17-46.9-to-47.25.log.gz` holds every
  record naming that worker from 19:17:46.9 to 19:17:47.25. The read
  is part of the check only when the worker is the agent cut, and a
  failed read now fails the check only then.
- `watch-slice/`: a deploy's `pool` held behind a pool inbox's watch,
  on a throwaway Golem 1.6.4 server during a parallel run (the
  machine's load about 28), 2026-12-14. `deploy-check`'s deploy asked
  the reaper's `pool` at 23:04:00. At 23:04:16.457 the reaper called
  `ready` on `ShemWatcher("pool-2-1")`, whose `watch` (started at
  23:04:11.9 by a router of the check's streams) ran on while calls kept
  coming. The watcher stayed `Running` until the server stopped at
  23:08:19, `ready` never ran, and the check was stopped as hung after
  4 minutes without progress. `server-log-watcher-and-pool.log.gz`
  holds the records naming that watcher or that reaper from 23:04:00 to
  23:04:30 and from 23:08:10 on. After it, one `watch` lasted at most
  `WATCH_SLICE`, until the pool and its watchers went (README, Call
  inboxes).
- `state-actor-panic/`: a throwaway Golem 1.6.4 server aborting
  (SIGABRT) during a parallel run (`npm run test:parallel`, the
  machine's load about 28 of 32 cores), 2026-12-14. `old-agents-check`
  polled the metadata of a mover, `ShemMover("51be6162…")`, once a
  second until it was gone. The mover deleted itself: Golem fenced it
  for deletion at 23:03:34.432 UTC, while an invocation loop of it was
  still stopping (34.458), and logged the deletion's cascade done at
  34.663. The next poll, `get_metadata` at 23:03:35.628, panicked the
  executor: "Worker state actor for … ShemMover(…) terminated
  unexpectedly" (`state_actor.rs:1061`). Every later request was
  refused, and each later check failed. A request for an agent being
  or just deleted should be answered 404, not abort the server; Shem
  cannot prevent this. `server-log-23-03-33.9-to-end.log.gz` holds the
  server log from 23:03:33.9 to the panic. `S1-output.txt.gz` is that
  server's output.
- `create-init/`: `scripts/create-init.mjs` (ticket 404) run alone
  through `scripts/golem-server.mjs --deploy` and `scripts/progress.mjs`
  on a throwaway Golem 1.6.5 server: a create over HTTP, its `init` in
  the agent's oplog. Each run's server log (`SHEM_GOLEM_KEEP_LOG`) is
  `server-<run>.log.gz`. Run 1798687761 (2026-12-31, on the fix's
  first commit) printed 1 ok; its exit code was not captured. Run
  1798692222 (2026-12-31, on e233ea872) exited 0, its exit code
  captured directly: `run-1798692222.txt` holds its result lines and
  the runner's summary, "1 ok, 0 not ok, 0 skipped".
- `console-overview/`: the console's Overview past 10 000 agents
  (ticket 198, decision 1021), `npm run golem` in `code/shem-console`
  on a throwaway Golem 1.6.5 server of `scripts/golem-server.mjs
  --deploy`. Run 1798694237 (2026-12-31) exited 1, its exit code
  captured directly. After 500 to 1000 counters made through the
  router, the server reached 127.9 of 128 GiB usable in about 100 s,
  and its ephemeral routers trapped "Out of memory" (G60, ticket 109;
  G58, ticket 106). The files are `run-1798694237.txt.gz` (the run's
  output), `server-1798694237.log.gz` (the server log, from
  `SHEM_GOLEM_KEEP_LOG`), `server-oom-lines-1798694237.log.gz` (its
  memory, eviction and trap lines) and `rss-1798694237.log.gz` (the
  RSS every 10 s).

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

## Checks ended by the clock (ticket 405)

`clock-405/<run>.txt.gz`: the result lines of each proof of ticket 405
and 420 (each check's `ok` and `not ok`, the planted stall, the part's
summary and load), one per run through `npm test` under the suite lock,
2026-12-31 and 2027-01-01. `tp-*` are `throughput` (`check` idle,
`plant` stopped 50 ms of every 100, `2xb` the mutant `stream-2x`,
`2x-plant2` that mutant stopped 25 ms of every 100); `os-*` the old
and shared parts planted and as the mutant `calibrated`, before the
lasted-its-time assertion; `osf-*` the old part after it; `mc-*`
`mid-call` planted and as the mutant; `ss-plant` `spin-stop` with the
server stopped 150 s. The server logs are not kept here.
