// The server mutants of scripts/receipt-retention.mjs's ticket 32 checks, each applied to src/shem-golem.ts (or the
// file it names) in a private copy of the package, where the caller's command (a build, a deploy and the check) runs;
// the package's own source is never edited (ticket 329: core's runOnCopy). Each must fail its check:
// - `lapsed-no-leave`: a reader's port told its record is gone sends no `leave` (receipt-retention-reader-lapsed: no
//   leave in the record's oplog, or with deletion on the record kept);
// - `router-lost-interrupted`: a router told so mid-stream ends `{"interrupted":true}` (receipt-retention-router-lapsed:
//   not Http.handler's line tagged ReceiptNotFound);
// - `router-lost-no-close`: a router told so mid-stream sends no `close` (receipt-retention-router-lapsed: no leave in
//   the record's oplog, or with deletion on kept);
// - `empty-record-kept`: an empty record's `leave` never closes it (receipt-retention-empty-record: kept);
// - `empty-delete-on-first-leave`: an empty record deletes itself on its first leave, over no holder
//   (receipt-retention-empty-record: gone too soon). These two and `record-reader-unheld` with deletion on
//   (SHEM_GOLEM_DELETE_HELPERS=1, `deleteHelpers: true`) only: off, nothing is deleted;
// - `waker-without-switch`: a record's deadline waker made with deletion off (receipt-retention-deadline-waker: a
//   waker known);
// - `default-scheduler`: the provider's handlers run on Effect's default scheduler, `steadily` the identity
//   (deletion-replay.mjs's DR-13: steadyops's own fiber not on the sync scheduler with its yields prevented,
//   decision 690).
// - `turn-not-begun`: no handler empties the turn-scoped caches (`inTurn`), as before ticket 32's fix 1
//   (deletion-replay.mjs's DR-5: the replay from a snapshot diverges, said by Golem or by no snapshot loaded);
// - `slot-released-past-bound`: an owner that interrupted a call releases its input slot past \`FIRST_START\` all
//   the same, as before ticket 425 (deletion-replay.mjs's DR-8: no "stays held" line past the mid-call bound);
// - `release-unsettled`: a starter's release of its input slot sent without waiting for its calls under way
//   (deletion-replay.mjs's DR-7: no "waits" line).
// - `watch-not-pulled`: a new call watched leaves the look already armed where it was, as before decision 681
//   (watch-new-call.mjs's watch-new-call: the new call's first look at its router comes about 8 s after its wire);
// - `router-in-hold` (applied to scripts/deletion-replay.mjs, the check itself): DR-7's go latch released through the
//   router while its hold of the input slot's pool inbox is live, as before the landing's fix (DR-7: refused by name,
//   "a router call while a hold of … is live");
// - `no-event`: a reader's close does not tell its writer (`tellClosed` dropped): watch-events.mjs's
//   watch-event-prompt (the writer's letGo waits for the watch's backed-off look);
// - `always-tell`: a reader tells its writer at every close, however short its call (watch-events.mjs's
//   watch-short-untold: a `~closed` at the actor for a call under `TELL_AFTER`; and sender-invocations-per-call);
//   (`tell-kept`, a reader telling its writer with deletion off too, is gone: with decision 591 every reader tells, as
//   a slot is freed by its writer's `letGo`, so it was the code itself);
// (`no-writer-watch`, the actor's `~watch` never armed, is gone: its checks, watch-cancel-prompt and
//   interrupt-prompt.mjs, require a call interrupted when its caller goes away, which decision 509 no longer promises;
//   ticket 101 changes them, and removes the watch)
// - `no-backoff`: the watch's gap kept at `ROUTER_SWEEP` (watch-events.mjs's watch-backoff: looks over the bound);
// - `closed-clears-watch`: a look out of turn (`~closed`) clears `watchAt` with its look still armed, as before decision
//   701 (watch-events.mjs's watch-armed-once: a snapshot with a `~watch` timer and no `watchAt`; the overdue path's
//   mutant, `watch-armed-overdue`, is watch-pace-check.mjs's, offline);
// - `closing-failed-traced-only`: closingFailed counts a failure only when traced, as before (test.sh's
//   closing-none-failed: ShemOtherLog's probe not read, its component untraced);
// - `record-unbounded`: no look at a record judges its writer, as before ticket 144 (MC-8: "the frozen submission was
//   not taken as lost");
// - `record-loss-stored-peek`: a peek's loss stored as the record's end (MC-8's later attach: "the real end was not
//   kept");
// - `turn-beat-dropped`: an actor's turn gives its writer's sign of life only as it starts, not before each awaited
//   host call (src/turn-beat.ts), as 144 (b) had it (mid-call.mjs's MC-10: "answered 500");
// - `wake-inline`: a router's wake of its producer awaited on its poll path again, as before ticket 145 (wake-paths.mjs's
//   WP-1 and WP-2: "the call ended before its producer did");
// - `room-offered-once`: a producer's wait answered `room` once, its wake never offered again, as before ticket 145
//   (WP-3 and WP-4: "did not end within");
// - `fork-failed-held`: a router's touch failure written into its log by the router at once, while it holds the call,
//   as before ticket 145 (WP-5 and WP-6: "but its router handed off none to its sender", the failure in the log with
//   no hand-off, or "the call ended before its producer did");
// - `held-failure-dropped`: a router's touch failure said and counted, never handed off to its sender (WP-5 and WP-6:
//   "is not in the log fork-failed");
// - `record-untouched`: the actor's watch touches no running record (MC-9: "answered 500");
// - `fence-late`: a lapsed lease fenced as of the look that finds it, not as of the lapse (leases.mjs's LS-1: "fenced as
//   of");
// - `sink-unlisted`: a keyed trigger's wire listed as kept, its reply-to a sink (`asKept` the identity), as 10fcd8fb had
//   it: no keyed trigger or timed call in `GET /?calls` (calls.mjs's golem-calls-queued: "listed (seen:");
// - `actor-call-unarmed`: an actor's lease reads no sign of life, as before ticket 144 (MC-6: "the frozen actor call
//   was not taken as lost");
// - `actor-watch-not-life`: the actor's watch's lease reads no sign of life (MC-7: "answered 500");
// - `worker-call-unarmed`: a call from a worker armed only by its watch's first lease read, as before ticket 144
//   (mid-call.mjs's MC-4: "the frozen call was not taken as lost");
// - `actor-fn-unwatched`: a worker's claim agent judges no actor's call's silence, as before ticket 146 (mid-call.mjs's
//   MC-12: "the frozen call was not taken as lost");
// - `worker-beat-dropped`: a worker running an actor's call gives its claim slot no beat (MC-13: the live call cut at
//   the bound, "failed: fnsleep: Unavailable");
// - `beat-after-cancel`: the beater never told its run is over, so it beats on after a cancel and the run waits on it
//   (fn-cancel.mjs's fn-cancel-resident: its worker "was not let go", still Running past suspend_after and its slack);
// - `poll-slow-kept-for-later`: a router keeps each slow poll and writes it itself once its call's end is in, as
//   before ticket 163 (mid-call.mjs's MC-11: "the slow poll was lost when its client left");
// - `mid-call-unbounded`: a started function call's inbox never takes its writer for lost, as before ticket 81
//   (mid-call.mjs's MC-1: the frozen call answered only once its freeze ends, "the frozen call was not taken as lost");
// - `fresh-unrecorded`: fresh keys from a count kept in instance memory (fresh-key-replay.mjs, if recovery starts
//   from a snapshot).
// - `deleted-router-kept`: `routerEnded` reads a router's absent metadata (its agent deleted) as not ended, decision
//   586 (router-deleted.mjs: the call stays open);
// - `actor-listing-reads-fn-timers`: one actor's calls listing reads every function's timed workers again, so a
//   function worker's refusal answers for the actor (old-agent-skew-actor-calls-refused's timed name; decision 589);
// - `helper-named-actor`: a record or function worker that refuses named "the actor <its type>" again
//   (old-agent-skew-listing-refused; decision 586);
// - `input-failure-swallowed`: the run's input poller's failure dropped, as before decision 584's ruling 3, and
//   `input-stale-unread`: the worker reads a stale answer of its input slot (freed under its run, decision 591) as no
//   elements yet (fn-cancel.mjs's input-read-failed, each: the run waits on, the response never ends);
// - decision 584's, each failing its check in old-agents.mjs: `refusal-untyped` (the provider's operations let a
//   refusal through raw: old-agent-skew-nested-refused, the user hears `{"interrupted":true}`); `route-refusal-500`
//   (the router's timer cancel route answers a refusal 500: the same check); `router-refusal-500` (the router's guard
//   answers one 500: old-agent-skew-exists-refused, -receipt-refused, -record-refused); `listing-refusal-500` (the
//   calls listing answers one 500: old-agent-skew-listing-refused); `refusal-as-absent` (`exists` reads a refusal as
//   no such actor: old-agent-skew-exists-refused, 404); `admit-refusal-trapped` (an actor's look lets its record's
//   refusal of `admit` trap it: old-agent-skew-record-refused); `inspect-refusal-500` (an inspection of an actor of
//   another protocol answered 500: old-agent-skew-inspect-refused); `actor-open-refusal-skipped` and
//   `actor-timed-refusal-500` (one actor's calls listing reads its refusal as serving nothing, or answers 500:
//   old-agent-skew-actor-calls-refused);
// - `pool-refusal-fatal`: the pool fails on a sender of another protocol that refuses `ready` (decision 566; the old
//   part's skew deploy: its pool not made, old-skew-deploy-pool, as ticket 32's first run of the old part with the
//   skew build did, before b10bc79b);
// - `refuseTo-not-derived` (applied to src/refuse-to.ts): no call's origin derived from its wire, so a callee that
//   refuses tells no one (decision 581), and `refused-not-failing-call`: an inbox told of its call's refusal does not end
//   it (decision 569; old-agents.mjs's old-agent-skew-refused: the router's call hears no refusal within its bound);
// - decision 669's, each failing its check in deploys.mjs's DG13 (`SHEM_GOLEM_DEPLOYS_ONLY=DG13` runs it alone):
//   `inbox-moved-empty` (an inbox's snapshot restores it without its record: a record kept across the move is not
//   there after it) and `deliver-no-rearm` (an actor refusing an old waker's wake-up arms nothing again: the timer kept
//   across the move never fires); and decision 670's: `drain-skipped` (applied to deploy.mjs, the library: the deploy
//   across the protocol deploys without draining, so the call in flight when the gate shut is answered by code of the
//   other protocol: refused, not answered) and `waker-ignores-gate` (a waker sends its wake-up while the gate is shut:
//   the timer due then fires during it), and `gate-recheck-enqueues` (a held waker's queue growing with the gate's
//   length, DG16's count comparison: the held waker nudges its actor at each recheck with a wake-up the actor refuses,
//   and the actor arms that waker again from its state. Its direct forms have no live mutant: a waker scheduling itself
//   again is refused before any part runs by q-gate's rule 4, "a schedule into a deletable agent (wake)", and one
//   triggering itself by rule 13, "gets a client of its own type in its own implementation (an RPC to itself, which
//   Golem refuses)", each with q-gate mutants of its own; through an alias, past rule 13, Golem failed the invocation at
//   the self-trigger, 2026-12-21, and nothing more ran on the waker);
// - `protocol-unchecked`: a callee takes a call of another protocol as its own (decision 566; old-agents.mjs's
//   old-agent-skew-refused: the skew build's agent, of the previous protocol, serves the current router's call);
// - `skip-ignored` (applied to deploy.mjs, the library; `git checkout deploy.mjs` puts it back): the deploy moves
//   the agents with `--skip-agent-updates` too (old-agents.mjs's old-agent-behind-serves: found on the current
//   revision);
// - `actors-unmoved` (applied to update-agents.mjs, the library): no actor type found, nothing moved (old-agents.mjs's
//   old-agents-moved-by-deploy: still on the earlier revision);
// - `late-unnamed` (applied to update-agents.mjs, the library): an agent whose update is still queued past the move's
//   bound is not named (old-agents.mjs's old-agents-moved-by-deploy: the agent busy in its own call not named as not
//   yet moved, ticket 102);
// - `waker-unowned` (applied to update-agents.mjs, the library): every waker moved as a plain helper, with its owner or
//   not, as the move did before decision 672 (old-agents.mjs's old-agent-behind-serves: create-skew's move of the
//   helpers takes the left-behind actor's wakers to the skew protocol, which refuse its wake-ups, and its ring is
//   never answered);
// - `actor-moves-alone` (applied to update-agents.mjs, the library): an actor moved, its wakers held back (deploys.mjs's
//   DG13: the old waker's wake-up is refused by the moved actor, whose re-arm the old waker refuses in turn, so the
//   timer kept across the move never fires);
// - `mid-unasked` (applied to update-agents.mjs, the library): an agent mid-invocation is named but never asked its
//   update (deploys.mjs's DG13: still behind once its invocation has ended);
// - decision 674's, each applied to deploy.mjs, the library (`SHEM_GOLEM_DEPLOYS_ONLY=DG15` runs DG15 and DG17 alone):
//   `rollback-skips-drain`, a rollback that crosses no gate (deploys.mjs's DG15: no 503 Deploying before its switch);
//   `rollback-lease-only`, a rollback that keeps `moved` as it was when it shuts the gate (DG15: past the lease's end,
//   its process stopped, the target's routers admit calls); `rollback-rerun-refused`, the rerun of a rollback that
//   died after its switch refused as a usage mistake (DG17: the move never finished);
// - decision 677's, each failing deploys.mjs's DG15K (`SHEM_GOLEM_DEPLOYS_ONLY=DG15` runs DG15, DG15K and DG17):
//   `kept-ignored` (applied to src/deploy-gate.ts: a reader's `kept` not read) and `kept-excludes-queued` (applied
//   to update-agents.mjs, the library: the move's queued agents left out of `kept`), each leaving the waker held above
//   the target by the rollback behind the gate for good, its timer never firing;
// - `timer-behind-sleeper`: an actor's wake-up always sent to its first waker, whatever that waker sleeps toward
//   (deploys.mjs's DG13: Q13's timer, set after its first waker is asleep in its record's 24 h retention, queued
//   behind that sleep, due before it ends);
// - `waker-skips-sleep`: a waker's `wake` sends its wake-up at once, not at its due time (timer-prompt.mjs's
//   timer-early: a wake-up in the actor's queue before its due time; the actor fires nothing early, so the timer
//   itself still rings on time);
// - `tick-loop`: a `~tick` that finds no timer left arms another wake-up all the same (timer-ring.mjs's timer-rings:
//   more deliver invocations than one ring's wires);
// - `own-promises-kept`: a worker completes none of its own promises still awaited at its end, `releaseOwn` a no-op
//   (leases.mjs's LS-6: a fenced call's end await is left open and the worker's invocation never finishes, G52; the
//   room and cancel awaits are released by `stopRun` and the run's end themselves since decision 692).
// - `closing-ignored`: a claim gives a slot freed by its run's last word to its worker while Golem does not yet say
//   it is idle (await-watch.mjs's await-watch-reuse: the user case's worker, left in its invocation by G52, is given
//   a call of the flood after it, which queues behind that invocation and is fenced 503 NotStarted, ticket 164).
// - `own-release-skipped`: a run stopped early (its exit interrupted) skips completing its cancel await before
//   joining it (await-watch.mjs's control case: its caller gone, the run stopped, and its invocation never finishes:
//   decision 692's guard, an uninterruptible await nothing completes).
// - `stop-unreleased`: `stopRun` interrupts the run without completing its room await first (await-watch.mjs's room
//   case: the interrupt waits on the uninterruptible await, and the invocation never finishes, decision 692).
// - `restore-drops-winc`: a pooled worker's snapshot drops its incarnation (`winc`), so the run replayed from it draws
//   a key where its oplog holds none (await-dropped.mjs's await-dropped-restore, decision 699: Golem abandons the
//   snapshot, its replay diverged, and falls back to the whole oplog, which redraws the same incarnation, so the run
//   ends and is addressed as before; offline, snapshot-check.ts's worker-snapshot-round-trip names the field);
// - `await-dropped-old`: the code before decision 692, the run's cancel await interruptible and interrupted at the
//   run's end, then completed by `releaseOwn` (await-dropped.mjs's await-dropped-order: a host call between an own
//   await's completion and its return, as in each of run c's 7).
// - `cut-pre-read`: `shem restart -L` (code/shem's cli/restart.ts, the CLI rebuilt with it) taking `cut` from a
//   status read before the command again, as before decision 708 (restart-actor.mjs's restart-actor-idle: its
//   --crash round answers a boolean, not null, whatever Golem did).
// - (`released-unchecked`, `awaitOwn` without decision 707's released mark, is offline only since decision 713:
//   scripts/own-release-check.mjs --mutants. Live, the late registration it lets through and a lawful early await look
//   the same in the oplog, an early Start and the marker's End, unless a completion fails, which no live case can make
//   happen; await-dropped-order no longer fails an early await.)
// - `timer-id-unkept`: a pending timer's id left out of the actor's snapshot schema (`PendingTimer`, its type kept), so an actor
//   loaded from its snapshot has its router-made timers with no id (timers-snapshot.mjs's timers-snapshot-kept: the
//   cancel answers false, and the timer runs);
// - `timed-run-unchecked`: a timer agent's `run` does not look for its entry, so a cancelled timed call runs all the
//   same (timers.mjs's golem-timers-fn, golem-timers-in-agent-fn, golem-timers-race, golem-timers-cli-url: each a
//   cancelled function timer);
// - `input-made`: every call's worker reads its input, a call of a function that does not receive too, so an actor's
//   call of one claims an input slot (A.4; fn-cancel.mjs's fn-cancel-no-input: a slot held for it while it runs);
// - `cancel-unawaited`: the cancel's promise never awaited (fn-cancel.mjs's fn-cancel-prompt: the call sleeps on);
// - `cancel-wanted-dropped`: an actor drops a cancel asked before its call's worker told the promise (fn-cancel.mjs's
//   fn-cancel-early: the call runs on);
// - `unbounded-early-input`: what an actor keeps for a call's input before its worker says the slot has room always
//   (early-input.mjs's early-input-bounded: no turn waits);
// - `fence-unanswered-not-started`: a run whose refusing fence goes unanswered is answered `NotStarted` (router-
//   unconfirmed.mjs's router-unconfirmed: the reason is not Unconfirmed, ran false);
// - `inspect-control-timers`: inspect lists an actor's control-wire timers, Shem's own (inspect.mjs's
//   golem-inspect-state: the second GET differs, a `~watch` timer gone);
// - `fired-entry-kept`: a timer agent's run leaves its entry pending, so a second delivery of its schedule runs the
//   call again (timers-pending.mjs's timers-pending-fired: the entry stays listed after its run);
// - `cancel-missed`: a timer agent's cancel never finds its entry (timers-pending.mjs's timers-pending-cancelled: the
//   cancel answers false, the entry stays listed, the call runs);
// - `deleted-worker-call-hangs`: a claim agent's watch never ends a begun run whose worker Golem no longer has
//   (worker-pool.mjs's pool-worker-deleted: its caller does not end within its bound);
// - `worker-exhausted-at-once`: a worker claim that finds every slot held ends at once, not at its bound
//   (worker-pool.mjs's pool-worker-exhausted: it ends before its bound);
// - `exhausted-old-body`: an `Unavailable` end before or while its call was sent (`unavailableResponse`, the path a
//   worker pool's `Exhausted` takes) answered in the router's body before ec203814, `{error, ran, unavailable}`, not
//   Http's documented `{defect, unavailable}` (worker-pool.mjs's pool-worker-exhausted, decision 635);
// - `resend-runs-again`: a submitted invocation's invoke delivered again once it has ended runs again, as
//   before the fix (the host forgets an ended handle): resend-ended.mjs (a second add counted);
// - `never-retire`: a pooled worker is never retired, its run count growing (worker-pool.mjs's
//   pool-worker-retired-storage: its oplog past the bound after 2 WORKER_RETIRE runs). With deletion on only;
// - `retire-same-name`: a retired worker's slot keeps its name, so its next claim reaches the agent deleting itself
//   (worker-pool.mjs's pool-worker-retire-race: a run after the retirement on the deleting agent). With deletion on only;
// - `worker-generation-unsnapshotted`: a worker's snapshot drops the last generation it accepted (worker-pool.mjs's
//   pool-worker-restart-generation: restored from it after a restart, the worker accepts a stale run, which its slot
//   refuses instead). Not runnable: G61 (ticket 112): on Golem 1.6.4 a pooled worker never snapshots, so the check is
//   skipped there and has nothing to restore from;
// - `claim-own-agent`: a call's inbox is an agent of its own, named by its handle, as before decision 591
//   (inbox-pool.mjs's inbox-per-call: inbox agents made per call);
// - `empty-record-back`: the router's first look at a receipt goes straight to the record's agent, not through the
//   actor (inbox-pool.mjs's receipt-gets: an agent made per handle never kept);
// - `slot-gen-unchecked`: a pool inbox takes a word's generation for its slot's (inbox-pool.mjs's slot-stale: a late
//   push reaches the slot's later call);
// - `stale-unlogged`: a refused slot word is not recorded in ShemLog `inbox-stale` (inbox-pool.mjs's slot-stale);
// - `inbox-exhausted-at-once`: an inbox claim that finds every slot held ends at once, not at its bound
//   (inbox-pool.mjs's slot-exhausted: it ends before its bound);
// - `inbox-fallback`: a full inbox pool gives the call an agent of its own (inbox-pool.mjs's slot-exhausted: no 503);
// - `slot-never-freed`: a slot's last word leaves it held (inbox-pool.mjs's slot-leak: slots still held);
// - `incarnation-unsnapshotted`: a pool inbox's snapshot drops its incarnation (inbox-pool.mjs's pool-inbox-restart:
//   restored from it after a restart, it draws another);
// - `incarnation-unchecked`: a pool inbox does not compare a word's incarnation (pool-inbox-deleted.mjs: the deleted
//   inbox's calls end interrupted, "ended interrupted, "). It shares that signature with `deleted-inbox-interrupted`:
//   both make a stale poll be heard as interrupted, one by not refusing it for its incarnation, the other by not
//   naming the incarnation refusal Unconfirmed, and the check fails on the first end, before its ShemLog reads;
// - `deleted-pool-call-hangs`: a router's poll answered stale does not end its call (pool-inbox-deleted.mjs: the
//   requests do not end);
// - `firstlook-unconfirmed-on-wait`: a receipt's first look bounded at REQUEST_BUDGET, its expiry the attach's
//   `Unconfirmed` (attach-past-budget.mjs: an attach during a long turn ends 500, not "still running" at its bound);
// - `firstlook-unbounded`: a receipt's first look not bounded at ATTACH_BOUND (attach-past-budget.mjs: one request
//   waits out the turn, never "still running", decision 517);
// - `bound-ignored` (ticket 392): a call's writer is never taken as lost, the mid-call bound ignored (attach-past-budget's
//   turn-past-bound: a turn that never awaits answers still running past the bound and an attach, the bound not kept);
// - `bound-restarted` (ticket 392): an attach's bound counted from the end of its first look, not from its request
//   (attach-past-budget: during a call of turns, a first look answered between turns gives the attach a whole bound
//   more, "not at its bound");
// - `left-router-gone`: the actor's watch takes a router that left at its bound for a caller gone
//   (attach-past-budget.mjs's attach-past-budget, whose claim it removes: a call left at its bound runs on and its end
//   comes through re-attach, there a 409; attach-past-bound-running fails too, in its set. Ticket 481: it named
//   attach-past-bound-running, which fails otherwise, "only 1 attaches answered still running");
// - `snapshot-saves-holder`: no agent gives the SDK a snapshot strategy, so the SDK encodes each agent's `Ref` itself
//   (snapshot-restart.mjs: an actor's save fails, "Missing key"; how Golem then goes on is what its log says; the
//   check fails on its snapshot or its state after the restart). Its run is the one that shows what Golem 1.6.5 does
//   with a snapshot save that fails;
// - `waker-per-wakeup`: an actor makes a waker for each wake-up, never reusing a free one (soak.mjs: a lane actor's
//   waker at index 2 or more, over the bound of 2 per lane actor);
// - `leave-after-end`: a router past its bound sends its leave from a fiber after its answer, so the leave is not at the
//   record when the router ends (LEAVE-ORDER broken; attach-past-bound-running, as left-router-gone);
// - `poll-failure-500`: a router's poll that fails is re-raised, so its call ends the router's 500
//   (router-poll-bounded.mjs's router-poll-failed, decision 615);
// - `poll-unbounded`: a router's poll unanswered within POLL_BOUND is asked again, for good, instead of ending its
//   call, so a held inbox's call is answered after the hold (router-poll-bounded.mjs's router-poll-bounded, decision
//   614): caught only by "ended after its hold released (at T ms, release at R ms), not Unconfirmed within the poll
//   bound". A request cut off by its own limit is a harness error, no verdict. (Before decision 703 it was the bound
//   ten times as long, 600 s: Golem traps an ephemeral router whose one wait asks for that, G27, so every routed call
//   ended 502 within 0.4 s and the mutant could never show its own behaviour. Each wait now stays within POLL_BOUND,
//   which scripts-check.mjs holds within Golem's ephemeral wait.);
// - `deleted-inbox-interrupted`: a router's call whose pool inbox was deleted under it ends interrupted, not
//   `Unconfirmed` with the inbox named (pool-inbox-deleted.mjs: each call's end, decision 613);
// - `actor-release-dropped`: an actor never releases its function call's input slot at the call's end
//   (deletion-replay.mjs's DR-6: the slot's release never comes);
// - `fired-timer-kept`: an actor keeps a timer after it fires, so its next wake-up fires it again (deploys.mjs's DG6:
//   the kept add runs twice);
// - `timer-never-woken`: an actor's timer gets no wake-up (deploys.mjs's DG6: neither timer runs);
// - `timed-arm-unscheduled`: a timed worker's `run` is never scheduled (deploys.mjs's DG9: neither kept call runs);
// - `table-bounds-unread`: an actor's transport gives its host no `tableBounds`, as before ticket 118's stage 5 A2;
// - `table-bounds-option-ignored`: `host`'s `callTableBounds` read as the defaults.
// - `timed-at-once` (ticket 284): a timed function call's `run` scheduled now, its time ignored (trigger-at.mjs's
//   trigger-at-kept, judged from the two runs' oplogs: "ran before its time").
// - `timed-run-late` (ticket 284): a timer agent's run of a timed call keeps a second run of it, under a handle of its
//   own, 60 s on, and schedules it (trigger-at.mjs's trigger-at-kept: "still kept to run again", where a 4 s sleep
//   before the count passed it).
//   Each leaves the other component's table at the defaults, so it fails exactly the checks that read the bounds
//   (`exact`): same-key.mjs's GSK4 (the window of 2 not kept, the evicted key heard again), GSK9 both ways (an end
//   of more than 256 bytes kept, not "ran") and GSK10 (an actor's request first sent below the watermark run).
//   node scripts/receipt-retention-mutants.mjs <mutant> -- <command ...>   runs the command in a copy with it applied
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { spawnSync } from "node:child_process"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { applied, checkEdits, controlVerdict, runOnCopy } from "../../shem/test/mutant-run.mjs"

const MUTANTS = {
  "inbox-moved-empty": ["    snapshot: Snapshot.ref<InboxState>()", "    snapshot: Snapshot.strategy({ save: (r: any) => Ref.get(r), restore: (x: any) => Ref.make({ ...x, elements: [], end: undefined, kept: undefined, keptUntil: undefined } as InboxState) }) as never"],
  // (decision 670's: the deploy across the protocol drains nothing; a waker sends its wake-up through the gate)
  "drain-skipped": ["  for (const t0 = Date.now(); ;) {\n", "  for (const t0 = Date.now(); ;) {\n    return { end }\n", "../deploy.mjs"],
  "waker-ignores-gate": ["        // (decision 670: held, asleep, while a deploy's gate is shut; then sent, on this waker's code)\n        yield* whileGated\n", "        // (mutant waker-ignores-gate: sent whatever the gate)\n"],
  "gate-recheck-enqueues": ["        // (decision 670: held, asleep, while a deploy's gate is shut; then sent, on this waker's code)\n        yield* whileGated\n", "        // (mutant gate-recheck-enqueues: held by nudging its actor at each recheck with a wake-up it refuses, which arms\n        // this waker again from its state: a held waker's queue growing with the gate's length)\n        for (let g = yield* readGate; g.gated; g = yield* readGate) { yield* Effect.sleep(GATE_RECHECK); yield* Effect.scoped(Effect.flatMap(agentOf(actor)!.client.get({ key }), (c: any) => c.deliver.trigger({ wire: JSON.stringify({ t: \"~tick\", at, p: PROTOCOL - 1 }) }))) }\n"],
  "deliver-no-rearm": ['        [ON_REFUSED]: (method: string) => method !== "deliver" ? Effect.void :', '        [ON_REFUSED]: (method: string) => method === method ? Effect.void :'],
  "default-scheduler": ["  e.pipe(Effect.provideService(Scheduler.Scheduler, SYNC_SCHEDULER), Effect.provideService(Scheduler.PreventSchedulerYield, true))\n", "  e\n"],
  "lapsed-no-leave": ["          gone: leave,\n", ""],
  "router-lost-interrupted": ["          return Stream.concat(lines(got.elements), line(o.lost()))\n", "          return line({ interrupted: true })\n"],
  "router-lost-no-close": ["          mark(\"router: its record gone for it\")\n          yield* close\n", "          mark(\"router: its record gone for it\")\n"],
  "waker-without-switch": ["      const expireAt = (at: number, rearm = false) => !deleting ? Effect.void : ", "      const expireAt = (at: number, rearm = false) => false ? Effect.void : "],
  "closing-failed-traced-only": ["      Effect.flatMap(revisionOf(agent), (revision) =>\n", "      Effect.flatMap(revisionOf(agent), (revision) => !traced() ? Effect.void :\n"],
  "no-event": ["      : Effect.andThen(closed, Effect.suspend(() => Date.now() - writer.since < TELL_AFTER ? Effect.void : tellClosed(writer.actor, writer.key, slotOf(handle)?.handle ?? handle)))\n", "      : closed\n"],
  "always-tell": ["Date.now() - writer.since < TELL_AFTER ? Effect.void : tellClosed", "false ? Effect.void : tellClosed"],
  "pool-refusal-fatal": ["          Effect.catch((e) => e instanceof ShemProtocolRefused ? Effect.logWarning(`shem-golem: pool: ${slot}'s sender is there", "          Effect.catch((e) => (false as boolean) && e instanceof ShemProtocolRefused ? Effect.logWarning(`shem-golem: pool: ${slot}'s sender is there"],
  "refusal-untyped": ["  Effect.catchCause(e, (cause) => { const u = refusalIn(cause, who); return u === undefined", "  (true as boolean) ? e : Effect.catchCause(e, (cause) => { const u = refusalIn(cause, who); return u === undefined"],
  "route-refusal-500": ["      if (refused !== undefined) return unavailableResponse(refused)\n      if (asked._tag", "      if ((false as boolean) && refused !== undefined) return unavailableResponse(refused)\n      if (asked._tag"],
  "router-refusal-500": ["      return refused !== undefined ? Effect.succeed(unavailableResponse(refused)) : failed500(", "      return (false as boolean) && refused !== undefined ? Effect.succeed(unavailableResponse(refused)) : failed500("],
  "listing-refusal-500": ["        const refused = refusalIn(listed.cause, whoOfAgent)\n        if (refused !== undefined)", "        const refused = refusalIn(listed.cause, whoOfAgent)\n        if ((false as boolean) && refused !== undefined)"],
  "refusal-as-absent": ["        if (refused !== undefined) return Effect.die(refused)", "        if ((false as boolean) && refused !== undefined) return Effect.die(refused)"],
  "admit-refusal-trapped": ["        }).pipe(refusalAnswered(name, \"look\")),", "        }).pipe(Effect.orDie),"],
  "inspect-refusal-500": ["        const refused = refusalIn(read.cause, { kind: \"actor\", name: d.name, key: id.key })\n        if (refused !== undefined) return unavailableResponse(refused)\n        yield* Effect.logError(`inspecting", "        const refused = refusalIn(read.cause, { kind: \"actor\", name: d.name, key: id.key })\n        if ((false as boolean) && refused !== undefined) return unavailableResponse(refused)\n        yield* Effect.logError(`inspecting"],
  "actor-open-refusal-skipped": ["            if (refusedOpen !== undefined) return", "            if ((false as boolean) && refusedOpen !== undefined) return"],
  "actor-timed-refusal-500": ["              if (refused !== undefined) return noStore(unavailableResponse(refused))\n              yield* Effect.logError(`listing", "              if ((false as boolean) && refused !== undefined) return noStore(unavailableResponse(refused))\n              yield* Effect.logError(`listing"],
  "deleted-router-kept": ["const routerEnded = (meta: { readonly status: string } | undefined) => meta === undefined || [\"interrupted\", \"failed\", \"exited\", \"idle\"].includes(meta.status)", "const routerEnded = (meta: { readonly status: string } | undefined) => [\"interrupted\", \"failed\", \"exited\", \"idle\"].includes(meta!.status)"],
  "actor-listing-reads-fn-timers": ["timers: scope.actor === undefined && asked.state !== \"ended\"", "timers: asked.state !== \"ended\""],
  "helper-named-actor": ["const shemPart = (role: string, type: string, key: string, method?: string): Who => ({ kind: \"shem\", name: `${role} ${type}(${JSON.stringify(key)})`,", "const shemPart = (role: string, type: string, key: string, method?: string): Who => ({ kind: \"actor\", name: type || role || key,"],
  "input-failure-swallowed": ["})).pipe(Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.gen(function* () {\n          readFailed = cause\n          yield* forkFailed(`${call.name}'s call ${call.handle}: its input", "})).pipe(Effect.catchCause((cause) => (true as boolean) ? Effect.void : Effect.gen(function* () {\n          readFailed = cause\n          yield* forkFailed(`${call.name}'s call ${call.handle}: its input"],
  "input-stale-unread": ["              if (sent.stale === true) return yield* Effect.fail(", "              if ((false as boolean) && sent.stale === true) return yield* Effect.fail("],
  "protocol-unchecked": ["    if (input?.p !== PROTOCOL) {\n      const refused = refuseTold(", "    if ((false as boolean)) {\n      const refused = refuseTold("],
  "refuseTo-not-derived": ["  if ((w?.t !== \"invoke\" && w?.t !== \"call\") || typeof w.handle !== \"string\" || w.replyTo === undefined) return \"\"", "  if (true) return \"\"", "../src/refuse-to.ts"],
  "refused-not-failing-call": ["          return (at === undefined ? refusedCall(callId, text) : viaSlot(\"refused\", at, () => refusedCall(callId, text))).pipe(Effect.orDie)", "          return Effect.logWarning(`ignored: ${callId} ${text}`)"],
  "skip-ignored": ["    if (skipAgentUpdates) say(", "    if (false) say(", "../deploy.mjs"],
  "timer-id-unkept": ["const PendingTimer = Schema.Struct({ at: Schema.Number, seq: Schema.Number, wire: Schema.String, id: Schema.optional(Schema.String) })", "const PendingTimerKept = Schema.Struct({ at: Schema.Number, seq: Schema.Number, wire: Schema.String, id: Schema.optional(Schema.String) })\nconst PendingTimer = Schema.Struct({ at: Schema.Number, seq: Schema.Number, wire: Schema.String }) as unknown as typeof PendingTimerKept"],
  "timed-run-unchecked": ["          if (x.pending?.[call.handle] === undefined) return\n", ""],
  "fired-timer-kept": ["            const rest = (s0.timers ?? []).filter((t) => !due.includes(t))\n", "            const rest = (s0.timers ?? [])\n"],
  "timer-never-woken": ["      const wake = (at: number) => Effect.scoped(Effect.gen(function* () {", "      const wake = (at: number) => (true as boolean) ? Effect.void : Effect.scoped(Effect.gen(function* () {"],
  "timed-arm-unscheduled": ["    yield* worker.run.schedule(when, { wire })\n", ""],
  "unbounded-early-input": ["            return c === undefined || c.input !== undefined || hasRoom(", "            return (true as boolean) || c === undefined || c.input !== undefined || hasRoom("],
  "fence-unanswered-not-started": ["fenced.ran ? \"its run's refusing fence was not answered by its deadline, so whether the run began is not known\" : undefined", "undefined"],
  "inspect-control-timers": ["return w === undefined || (w as { readonly t?: unknown }).t?.toString().startsWith(\"~\") === true ? [] :", "return w === undefined ? [] :"],
  "fired-entry-kept": ["          delete rest[call.handle]\n", ""],
  "cancel-missed": ["        const e = x.pending?.[handle]\n        if (e === undefined", "        const e = x.pending?.[`missed-${handle}`]\n        if (e === undefined"],
  "resend-runs-again": ["          if (pre?.t === \"invoke\" && s.host !== null && rec !== undefined && s.receipts?.[rec.inbox]?.until !== undefined) {\n", "          if (pre?.t === \"invoke\" && s.host !== null && rec !== undefined && (false as boolean)) {\n"],
  "exhausted-old-body": ["    const unavailableResponse = (u: ShemProvider.Unavailable) => answerEnd(unavailableEnd(u))\n", "    const unavailableResponse = (u: ShemProvider.Unavailable) => answerEnd({ error: u.message, ran: u.ran, unavailable: unavailableEnd(u).unavailable } as never)\n"],
  "worker-exhausted-at-once": ["    const until = by === DURABLE ? Date.now() + FIRST_START : by\n    const agents = Math.ceil(pool.workers / WORKER_SLOTS)\n", "    const until = Date.now()\n    const agents = Math.ceil(pool.workers / WORKER_SLOTS)\n"],
  "restore-drops-winc": ["    winc: Schema.optional(Schema.String), last: Schema.optional(Schema.Struct({ inc: Schema.String, gen: Schema.Number })) })\n", "    last: Schema.optional(Schema.Struct({ inc: Schema.String, gen: Schema.Number })) })\n"],
  "worker-generation-unsnapshotted": ["    winc: Schema.optional(Schema.String), last: Schema.optional(Schema.Struct({ inc: Schema.String, gen: Schema.Number })) })\n", "    winc: Schema.optional(Schema.String) })\n"],
  "never-retire": ["        if (runs < WORKER_RETIRE) return kept(runs, r, winc, closing)\n", "        if ((true as boolean)) return kept(runs, r, winc, closing)\n"],
  "retire-same-name": ["        return kept(0, r + 1, undefined, false)\n", "        return kept(0, r, undefined, false)\n"],
  "claim-own-agent": ["        if (got.inc !== undefined && got.i !== undefined && got.gen !== undefined) return slotName(agent, got.inc, got.i, got.gen, handle)\n", "        if (got.inc !== undefined && got.i !== undefined && got.gen !== undefined) return handle\n"],
  "empty-record-back": ["        const firstTimed = yield* Effect.timeoutOption(Effect.exit(firstLook(actor, id, h, m, 0)), ATTACH_BOUND)\n", "        const firstTimed = Option.some(yield* Effect.exit(Effect.orDie(Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, h), (c: any) => c.attach({ from: 0, holder: reader })))) as Effect.Effect<Look>))\n"],
  "slot-gen-unchecked": ["        const w = slotWord(whole.incarnation!, held, at)\n", "        const w = slotWord(whole.incarnation!, held, { ...at, gen: held?.gen ?? at.gen })\n"],
  "stale-unlogged": ["        yield* Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: \"inbox-stale\" })", "        if ((false as boolean)) yield* Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: \"inbox-stale\" })"],
  // (the actor's inbox watch, its reader seen ended, interrupts nothing: deploy-disconnect-prompt's one-source order,
  // the look not followed in its turn by the call's end, ticket 32's window8)
  // (creation times: the sender's log line dropped, creation-under-load's guard by name; the creation-times switch
  // turning the trace on too, router-cancel-untraced, its other component's times on and its trace off; ticket 32)
  "create-time-unlogged": ["        if (testTimes()) yield* Effect.log(`x-shem-test-create-visible-ms: ${Date.now() - t0} ${name}`)\n", "\n"],
  "test-times-traces": ["traced = () => process.env[trace] === \"1\"\n", "traced = () => process.env[trace] === \"1\" || process.env[testTimesVariable(options.scope)] === \"1\"\n"],
  "look-no-interrupt": ["            yield* set({ ...rk, looks, gone: true })\n            local.push(toJson({ t: \"end\", handle, toCaller: false }))\n", "            yield* set({ ...rk, looks, gone: true })\n"],
  "inbox-exhausted-at-once": ["      if (claimStep({ now: Date.now(), gap, lastRound, until, heardAll, cut: false }) === \"exhausted\") return yield* Effect.die(exhausted(who, \"inbox\"", "      if (true as boolean) return yield* Effect.die(exhausted(who, \"inbox\""],
  "inbox-fallback": ["      if (claimStep({ now: Date.now(), gap, lastRound, until, heardAll, cut: false }) === \"exhausted\") return yield* Effect.die(exhausted(who, \"inbox\", pool.inboxes * pool.slots))\n", "      if (claimStep({ now: Date.now(), gap, lastRound, until, heardAll, cut: false }) === \"exhausted\") return handle\n"],
  "slot-never-freed": ["slotSettled(on, call, freed === true)", "slotSettled(on, call, (false as boolean) && freed === true)"],
  "incarnation-unsnapshotted": ["  incarnation: Schema.optional(Schema.String),\n  workers: Schema.optional(", "  workers: Schema.optional("],
  "incarnation-unchecked": ["        const w = slotWord(whole.incarnation!, held, at)\n", "        const w = slotWord(whole.incarnation!, held, { ...at, inc: whole.incarnation! })\n"],
  "deleted-pool-call-hangs": ["        if (got.stale === true || got.unconfirmed !== undefined) return { elements: [] as ReadonlyArray<string>, end: staleEnd(", "        if ((false as boolean) && got.stale === true || got.unconfirmed !== undefined) return { elements: [] as ReadonlyArray<string>, end: staleEnd("],
  "firstlook-unconfirmed-on-wait": ["        const firstTimed = yield* Effect.timeoutOption(Effect.exit(firstLook(actor, id, h, m, 0)), ATTACH_BOUND)\n", "        const firstTimed = Option.some(yield* Effect.exit(Effect.timeoutOrElse(firstLook(actor, id, h, m, 0), { duration: REQUEST_BUDGET, orElse: () => Effect.die(new Error(`its first look was not answered within ${REQUEST_BUDGET} ms`)) })))\n"],
  "firstlook-unbounded": ["        const firstTimed = yield* Effect.timeoutOption(Effect.exit(firstLook(actor, id, h, m, 0)), ATTACH_BOUND)\n", "        const firstTimed = Option.some(yield* Effect.exit(firstLook(actor, id, h, m, 0)))\n"],
  "bound-ignored": ["    || (x.end !== undefined && x.end !== null) || x.heldEnd !== undefined || now - x.writerSeen < MID_CALL_BOUND) return x\n", "    || (x.end !== undefined && x.end !== null) || x.heldEnd !== undefined || now - x.writerSeen < Infinity) return x\n"],
  "bound-restarted": ["          since: asked,\n", "          since: undefined,\n"],
  "left-router-gone": ["              if (a?.left !== true) gone = true\n", "              if ((true as boolean) || a?.left !== true) gone = true\n"],
  "snapshot-saves-holder": ["    ...(spec.snapshotting !== undefined && impl.snapshot === undefined ? { snapshot: Snapshot.ref() } : {}),\n", "    snapshot: undefined,\n"],
  "waker-per-wakeup": ["        const i = free >= 0 ? free : busy.length\n", "        const i = busy.length\n"],
  "leave-after-end": ["          // (its leave accepted at the record before the last line, after which the router ends: LEAVE-ORDER)\n          yield* close\n", "          yield* Effect.forkDetach(Effect.andThen(Effect.sleep(60_000), close))\n"],
  "poll-failure-500": ["  if (Cause.hasInterruptsOnly(first.cause)) return yield* Effect.failCause(first.cause as Cause.Cause<never>)\n", "  if ((true as boolean) || Cause.hasInterruptsOnly(first.cause)) return yield* Effect.failCause(first.cause as Cause.Cause<never>)\n", "../src/poll-within.ts"],
  "poll-unbounded": ["    if (first.value === UNANSWERED) return { unconfirmed: `its inbox, Shem's ${o.who}, did not answer a poll within ${o.bound} ms` }\n", "    if (first.value === UNANSWERED) return yield* pollWithin(o)\n", "../src/poll-within.ts"],
  "deleted-inbox-interrupted": ["      : got.staleReason === \"incarnation\" && at !== undefined\n", "      : (false as boolean) && got.staleReason === \"incarnation\" && at !== undefined\n"],
  "deleted-worker-call-hangs": ["              if (!there) yield* endWorkerCall(", "              if ((false as boolean) && !there) yield* endWorkerCall("],
  "actor-release-dropped": ["          if (input !== undefined) yield* releaseInput(input)\n", ""],
  "input-made": ["        const inbound = f !== undefined && f.definition.schemas.receives.ast._tag !== \"Never\"\n", "        const inbound = f !== undefined\n"],
  "cancel-unawaited": ["        const canceller = cancelOf === undefined ? undefined : yield* Effect.forkChild(", "        const canceller = (true as boolean) ? undefined : yield* Effect.forkChild("],
  "cancel-wanted-dropped": ["            if (was?.wanted === true) yield* completeCancel(c.promise)\n", ""],
  "actors-unmoved": ["  if (names.has(\"deliver\") && names.has(\"exists\") && names.has(\"waiting\")) return \"actor\"\n", "", "../update-agents.mjs"],
  "late-unnamed": ["    if (late.length > 0) err(", "    if (false && late.length > 0) err(", "../update-agents.mjs"],
  // (decision 672's, the same text as scripts/update-agents-check.mjs's, which checks it against a fake)
  "waker-unowned": ['    const owned = old.filter((a) => a.kind === "waker")\n    const watched = await ask(old.filter((a) => a.kind !== "waker" && !leave.has(a.name)))\n', '    const owned = []\n    const watched = await ask(old.filter((a) => !leave.has(a.name)))\n', "../update-agents.mjs"],
  "actor-moves-alone": ["      else if (onRevision.has(owner) || applied.has(owner) || already.includes(owner)) follow.push(w)\n", "      else if (onRevision.has(owner) || applied.has(owner) || already.includes(owner)) held.push(`${w.name} (with ${owner})`)\n", "../update-agents.mjs"],
  "mid-unasked": ["    const ask = async (list) => {\n      for (const a of list) {\n", "    const ask = async (list) => {\n      for (const a of list) {\n        if (a.status === \"Running\" || a.status === \"Suspended\") continue\n", "../update-agents.mjs"],
  "rollback-skips-drain": ["    const crossing = !skipAgentUpdates && (crosses || resuming)\n", "    const crossing = false\n", "../deploy.mjs"],
  "rollback-lease-only": ["        crossed = await crossGate({ gates, components, to: toProtocol,", "        crossed = await crossGate({ gates, components, to: prior === undefined ? undefined : prior + 1,", "../deploy.mjs"],
  "rollback-rerun-refused": ["    const resuming = target.revision === current.revision\n", "    const resuming = target.revision === current.revision\n    if (resuming) return failed(2, \"mistake\", `deployment ${target.revision} is the current one`)\n", "../deploy.mjs"],
  "kept-ignored": ["  if (moved !== undefined && protocol > moved) return keptFor(g.kept, reader) ?", "  if (moved !== undefined && protocol > moved) return false ?", "../src/deploy-gate.ts"],
  "kept-excludes-queued": ["    for (const a of old.filter((a) => !applied.has(a.name) && !already.includes(a.name))) behind.push(", "    for (const a of old.filter((a) => left.some((l) => l.agent === a.name) || held.some((h) => h.startsWith(`${a.name} `)))) behind.push(", "../update-agents.mjs"],
  "timer-behind-sleeper": ["        const busy = s0.wakers ?? [], free = busy.findIndex((until) => until <= due)\n", "        const busy = s0.wakers ?? [], free = busy.length > 0 ? 0 : -1\n"],
  "waker-skips-sleep": ["        for (let left = at - Date.now(); left > 0; left = at - Date.now()) yield* Effect.sleep(left)\n        // (decision 670: held, asleep, while a deploy's gate is shut; then sent, on this waker's code)\n", "        // (decision 670: held, asleep, while a deploy's gate is shut; then sent, on this waker's code)\n"],
  "tick-loop": ["            return yield* deliverAll(due.map((t) => t.wire))\n", "            if (due.length === 0 && rest.length === 0) yield* wake(now + 200)\n            return yield* deliverAll(due.map((t) => t.wire))\n"],
  "own-promises-kept": ["    const left = [...own.pending.values()]\n", "    const left = [] as Array<OwnAwait>\n"],
  "closing-ignored": ["            if (w?.closing !== undefined) {\n", "            if (w?.closing !== undefined && (false as boolean)) {\n"],
  "own-release-skipped": ["        if (canceller !== undefined && cancelOf !== undefined) yield* Effect.andThen(releaseOne(own, cancelOf), Fiber.await(canceller))\n", "        if (canceller !== undefined && cancelOf !== undefined) yield* (Exit.isFailure(exit) && Exit.hasInterrupts(exit) ? Fiber.await(canceller) : Effect.andThen(releaseOne(own, cancelOf), Fiber.await(canceller)))\n"],
  "stop-unreleased": ["          return Effect.andThen(roomWait === undefined ? Effect.void : releaseOne(own, roomWait), Fiber.interrupt(running))\n", "          return Effect.andThen(Effect.void, Fiber.interrupt(running))\n"],
  "cut-pre-read": ["  const before = crash ? 0 : lastOplogIndex(yield* oplog(\"before the restart\"))\n", "  const before = crash ? 0 : lastOplogIndex(yield* oplog(\"before the restart\"))\n  const seen = /\"status\"\\s*:\\s*\"Running\"/.test((yield* golem([\"agent\", \"get\", ...where, id, \"--format\", \"json\"])).out)\n", "../../shem/src/shem/cli/restart.ts",
    [["  if (crash) {\n", "  if (false) {\n"], ["  const cut = interruptedAfter(yield* oplog(\"after the restart\"), before)\n", "  const cut = seen\n"]]],
  "await-dropped-old": ["        if (canceller !== undefined && cancelOf !== undefined) yield* Effect.andThen(releaseOne(own, cancelOf), Fiber.await(canceller))\n", "        if (canceller !== undefined) yield* Fiber.interrupt(canceller)\n", undefined,
    [["    return Effect.uninterruptible(Agents.Promises.await(promise as never)).pipe(\n      Effect.ensuring(Effect.suspend(() => { if (own.pending.get(k)?.done === done) own.pending.delete(k); return Deferred.succeed(done, undefined) })),\n",
      "    return (Agents.Promises.await(promise as never) as Effect.Effect<Uint8Array, unknown>).pipe(\n      Effect.onExit((e) => Exit.isFailure(e) && Exit.hasInterrupts(e) ? Effect.sync(() => { own.pending.set(k, { promise }) }) : Effect.suspend(() => { if (own.pending.get(k)?.done === done) own.pending.delete(k); return Deferred.succeed(done, undefined) })),\n"]]],
  "no-backoff": ["        const at = Date.now() + (s0.watchGap ?? ROUTER_SWEEP)\n", "        const at = Date.now() + ROUTER_SWEEP\n"],
  "closed-clears-watch": ["return watchArmed(s) ? { ...s, watchGap: nextGap(gap) } : { ...rest, watchGap: nextGap(gap) } })", "return { ...rest, watchGap: nextGap(gap) } })"],
  "fresh-unrecorded": ["const freshKey = (): string => {\n  const { highBits, lowBits } = GolemHost.generateIdempotencyKey()\n  return Idempotency.derive(`fresh:${hex64(highBits)}${hex64(lowBits)}`)\n}", "let freshDraws = 0\nconst freshKey = (): string => Idempotency.derive(`fresh:${probeBumps}:${++freshDraws}:${hex64(0n)}`)"],
  "turn-not-begun": ["  beginTurn(TURN)\n  return steadyResult(handler, f(...a))\n", "  return steadyResult(handler, f(...a))\n"],
  "watch-not-pulled": ["        if (fresh) yield* pullWatch\n", "        if (fresh) yield* Effect.void\n"],
  "router-in-hold": ["    await releaseDirect(`${note}-go`, goId)", "    await releaseLatch(`${note}-go`)", "./deletion-replay.mjs"],
  "slot-released-past-bound": ["            return Effect.asVoid(Effect.raceFirst(Effect.andThen(traced() ? Effect.log(`shem-golem: waits for the end of its interrupted call ${handle}`) : Effect.void, end), said))\n", "            return Effect.asVoid(Effect.timeoutOrElse(Effect.andThen(traced() ? Effect.log(`shem-golem: waits for the end of its interrupted call ${handle}`) : Effect.void, end), { duration: Duration.millis(FIRST_START), orElse: () => Effect.logWarning(`shem-golem: ${name}'s call ${handle}, interrupted, sent no end within ${FIRST_START} ms: its input slot is released all the same`) }))\n"],
  "release-unsettled": ["    return Effect.andThen(settled(id), Effect.flatMap(selfHolder, (h) => owned(id, Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, input), (c: any) =>\n      c.inRelease", "    return Effect.andThen(Effect.void, Effect.flatMap(selfHolder, (h) => owned(id, Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, input), (c: any) =>\n      c.inRelease"],
  "empty-record-kept": ["          yield* recordClosing\n          yield* emptyClosing\n", "          yield* recordClosing\n"],
  "empty-delete-on-first-leave": ["        if (x.kept || (x.lookers ?? []).length === 0) return\n",
    "        if (x.kept || (x.lookers ?? []).length === 0) return\n        { const api = options.cleanup?.(), me = process.env.GOLEM_AGENT_ID; if (api !== undefined && me !== undefined) return yield* selfDelete(api, me) }\n"],
  // (decision 776: no look at a record judges its writer, as before ticket 144: MC-8)
  "record-unbounded": ["  if (!x.kept) return x\n  const lost = writerLost(", "  if (!x.kept || (true as boolean)) return x\n  const lost = writerLost("],
  // (decision 776: a peek's loss stored as the record's end: MC-8's later attach)
  "record-loss-stored-peek": ["          return looked(recordSeen(x, Date.now()), Number.MAX_SAFE_INTEGER)", "          return looked(yield* Ref.updateAndGet(st, (y) => recordSeen(y, Date.now())), Number.MAX_SAFE_INTEGER)"],
  // (decision 776: the actor's watch touches no running record: MC-9)
  "turn-beat-dropped": ["const turned = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.provideService(e, TurnBeat, Effect.orDie(heartbeat(undefined)) as Effect.Effect<void>)", "const turned = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => e"],
  // (ticket 145: the wake awaited on the poll path: wake-paths.mjs WP-1)
  "wake-inline": ["        if (got.room !== undefined) yield* Effect.forkDetach(wakeProducer(slotOf(handle)?.handle ?? handle, got.room, { hold: test.wakeHold, fail: test.wakeFailOnce === true && wakes++ === 0 }))", "        if (got.room !== undefined) yield* wakeProducer(slotOf(handle)?.handle ?? handle, got.room, { hold: test.wakeHold, fail: test.wakeFailOnce === true && wakes++ === 0 })"],
  // (ticket 145: a wait answered `room` once: WP-3)
  "room-offered-once": ["  if (w.offered !== undefined && now - w.offered < WAKE_AGAIN) return [undefined, s]\n  return [{ wake: w.wake, n, chars }, { ...s, waiting: { ...w, offered: now } }]", "  const { waiting: _, ...rest } = s\n  return [{ wake: w.wake, n, chars }, rest as unknown as S]"],
  // (ticket 145: a router's touch failure written at once: WP-5)
  "held-failure-dropped": ["    return Effect.andThen(Effect.logError(`shem-golem: ${text}`), Effect.asVoid(Effect.forkDetach(keep)))", "    return Effect.andThen(Effect.logError(`shem-golem: ${text}`), Effect.asVoid(Effect.succeed(keep)))"],
  "fork-failed-held": [": heldFailed(`a router's touch of its call's inbox failed: the touches stop`, cause)", ": forkFailed(`a router's touch of its call's inbox failed: the touches stop`, cause)"],
  "record-untouched": ["        yield* touchRecords(s0)\n        yield* armWatch", "        yield* armWatch"],
  // (a lapsed lease fenced as of the look that finds it, not as of its lapse: LS-1)
  "fence-late": ["    : fence(x, x.handle, x.lastPoll + CALLER_LEASE)", "    : fence(x, x.handle, now)"],
  // (a keyed trigger's sink reply-to read as it is, so the listing leaves it out: calls.mjs's golem-calls-queued)
  "sink-unlisted": ["w.replyTo?.kind === \"client\" && isSink(w.replyTo.id) ? ", "w.replyTo?.kind === \"client\" && isSink(w.replyTo.id) && (false as boolean) ? "],
  // (decision 776: an actor's lease reads no sign of life, its calls unbounded, as before ticket 144: MC-6)
  "actor-call-unarmed": ["          const alive = (isWorker(holder) || writer === true) && lapsedNow.run", "          const alive = (isWorker(holder) || ((false as boolean) && writer === true)) && lapsedNow.run"],
  // (decision 776: the actor's watch's lease reads no sign of life, only its begin and its heartbeat: MC-7)
  "actor-watch-not-life": ["          const l = yield* leaseRead(single.inboxType, single.inbox, true)\n          // (a slot freed under this call already", "          const l = yield* leaseRead(single.inboxType, single.inbox)\n          // (a slot freed under this call already"],
  // (decision 776: a call from a worker armed only by its watch's first lease read, as before ticket 144: MC-4)
  // (ticket 146: the claim agent's watch judges no actor's call's silence: MC-12)
  "actor-fn-unwatched": ["              const silent = actorCalled(c) ? Date.now() - (c.seen ?? c.began) : 0", "              const silent = (false as boolean) && actorCalled(c) ? Date.now() - (c.seen ?? c.began) : 0"],
  // (ticket 146: a worker running an actor's call gives its slot no beat: MC-13)
  "worker-beat-dropped": ["            if (beatsDone) return\n", "            if (beatsDone) return\n            if ((true as boolean)) continue\n"],
  "beat-after-cancel": ["        beatsDone = true\n        wakeBeat?.()\n", "        beatsDone = (false as boolean)\n"],
  "worker-call-unarmed": ["        if (armAt?.reader !== undefined) yield* leaseRead(armAt.inboxType, armAt.inbox)", "        if ((false as boolean) && armAt?.reader !== undefined) yield* leaseRead(armAt.inboxType, armAt.inbox)"],
  // (ticket 163: a router's slow poll kept in the router and written by it once its call's end is in, as before:
  // mid-call.mjs's MC-11)
  "poll-slow-kept-for-later": ["      took: (ms) => traced() && ms >= POLL_SLOW ? handOffSlow(who, ms) : Effect.void })\n  }) as unknown as Effect.Effect<PollAnswer>\n",
    "      took: (ms) => traced() && ms >= POLL_SLOW ? Effect.sync(() => { slowLater.push({ who, ms }) }) : Effect.void })\n  }).pipe(Effect.tap((answer) => {\n    const a = answer as PollAnswer & { readonly end?: string | null }\n    return (a.end !== undefined && a.end !== null) || a.stale === true || a.unconfirmed !== undefined ? Effect.forEach(slowLater.splice(0), ({ who, ms }) => slowKept(who, ms), { discard: true }) : Effect.void\n  })) as unknown as Effect.Effect<PollAnswer>\n  const slowLater: Array<{ readonly who: string; readonly ms: number }> = []\n"],
  // (decision 719: a started call's inbox never takes its writer for lost, as before ticket 81: mid-call.mjs's MC-1)
  // (ticket 118 stage 5 A2, decision 807: an actor's table bounded by the defaults and kept by time, as before)
  "table-bounds-unread": ["            now: () => Date.now(),\n            tableBounds: () => tableBounds\n", "            now: () => Date.now()\n"],
  "table-bounds-option-ignored": ["    try { return checkTableBounds({ ...DEFAULT_TABLE_BOUNDS, ...b }) }", "    try { return checkTableBounds({ ...DEFAULT_TABLE_BOUNDS }) }"],
  "mid-call-unbounded": ["    || (x.end !== undefined && x.end !== null) || x.heldEnd !== undefined || now - x.writerSeen < MID_CALL_BOUND) return x", "    || (true as boolean)) return x"],
  // (ticket 284: a timed call run at once, its time ignored: trigger-at.mjs's trigger-at-kept)
  "timed-at-once": ["    const when = Math.max(Math.ceil(at), 0)\n", "    const when = Math.max(Math.ceil(Date.now()), 0)\n"],
  // (ticket 284: a second run of a timed call kept and scheduled 60 s on: trigger-at.mjs's trigger-at-kept)
  // (ticket 489: an actor whose agent Golem left Failed answered the router's 500 again, as before, at both places that
  // type it: failed-agent.mjs's router-failed-agent)
  "failed-agent-500": ["      const x = exhaustedIn(cause) ?? agentFailedIn(cause)\n      if (x !== undefined) return Effect.succeed(unavailableResponse(x))\n      const refused", "      const x = exhaustedIn(cause)\n      if (x !== undefined) return Effect.succeed(unavailableResponse(x))\n      const refused", undefined,
    [["        const x = exhaustedIn(cause) ?? agentFailedIn(cause)\n", "        const x = exhaustedIn(cause)\n"]]],
  // (ticket 489: the test knob that fails an invocation read with no trace, as a default deploy has: failed-agent.mjs's
  // router-failed-agent-untraced)
  // (ticket 489: a router's call to an actor whose agent Golem left Failed mid-call never looks at it, as before:
  // failed-agent.mjs's router-failed-agent, its failing call unanswered)
  "failed-agent-unwatched": ["        if (actor !== \"\" && got.end === null && Date.now() - looked >= WATCH_PACE) {", "        if ((false as boolean) && got.end === null && Date.now() - looked >= WATCH_PACE) {"],
  // (ticket 489: the event path, an element whose send fails (its sender refused, "Previous invocation failed" among
  // the refusals, or held past its bound) writes no interrupted end into the call's inbox: deliver-stall.mjs's
  // router-deliver-late-element, whose call then does not end at the element's bound)
  "end-unwritten-on-rpc-failure": ["      gaveUp = Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, inbox), (c: any) =>\n", "      gaveUp = Effect.void\n      void (Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, inbox), (c: any) =>\n", undefined,
    [["        Effect.catchCause((cause) => closingFailed(agentIdText(helper.inbox, inbox), \"finish\", cause))) as unknown as Effect.Effect<void>\n", "        Effect.catchCause((cause) => closingFailed(agentIdText(helper.inbox, inbox), \"finish\", cause))) as unknown as Effect.Effect<void>)\n"]]],
  "fail-knob-untraced": ["          if (traced() && given.includes(\"x-shem-test-trap-invocation;\"))", "          if (given.includes(\"x-shem-test-trap-invocation;\"))"],
  "steady-no-catch": ["      : caught?.caught.includes(k) ? crashedTurn(", "      : (false as boolean) && caught?.caught.includes(k) ? crashedTurn("],
  "state-not-restored": ["  if (ref !== undefined) yield* Ref.set(ref, prior)\n", "  if ((false as boolean) && ref !== undefined) yield* Ref.set(ref, prior)\n"],
  "router-defect-uncaught": ["      return refused !== undefined ? Effect.succeed(unavailableResponse(refused)) : failed500(\"the router failed\", \"the router failed\", cause)", "      return refused !== undefined ? Effect.succeed(unavailableResponse(refused)) : Effect.failCause(cause)"],
  "defect-untyped": ["d instanceof ShemCalleeDefect ? calleeDefect(d.message) : Effect.die(d)", "Effect.die(d)"],
  "carried-call-not-ended": ["        [ON_DEFECT]: { caught: [\"deliver\", \"refused\", \"refused-protocol\"], end: crashEnd },", "        [ON_DEFECT]: { caught: [\"deliver\", \"refused\", \"refused-protocol\"], end: undefined },"],
  "timed-run-late": ["          yield* Ref.set(timedState, { ...x, pending: rest })\n          const { timed: _t, ...due } = call\n", "          const lateH = `${call.handle}-late`, lateWire = toJson({ ...call, handle: lateH, late: true }), lateFirst = (call as { readonly late?: boolean }).late !== true\n          yield* Ref.set(timedState, { ...x, pending: lateFirst ? { ...rest, [lateH]: { at: Date.now() + 60_000, wire: lateWire, kept: Date.now() } } : rest })\n          if (lateFirst) { const lid = process.env.GOLEM_AGENT_ID ?? \"\"; yield* rearmTimed(JSON.parse(lid.slice(lid.indexOf(\"(\") + 1, -1)) as string, [lateWire], Date.now() + 60_000) }\n          const { timed: _t, ...due } = call\n"],
}
/**
 * Each mutant's own check, and the words its failure must say (ticket 32's runner audit): `check`, the check's name as
 * printed after `not ok - ` (its first words, up to ": ", a space or the line's end); `expect`, its failure's own
 * words for this defect (any of them, where the deletion switch picks one message or another). `harness`: words in the check's failure
 * that make the run a harness error, neither caught nor not caught (a request cut off by its own limit, where that is
 * not the defect: for mutants whose defect is a hang, such as `deleted-pool-call-hangs`, those words are the catch).
 * `expect: undefined`:
 * the check's failure for this defect has no fixed words of its own yet, so no verdict is given (a harness error,
 * `--judge`), until the check says it in words. Read from each check's source and from earlier mutant logs.
 */
const JUDGED = {
  // (`exact`: the checks the mutant's run must fail, every one and no other, each named by what precedes its `not ok`
  // line's first ": "; `per-part`, the harness's own judgement of a part against code/ as it was, which any mutant
  // fails, is not counted. Every entry has one: a judgement on one check's words alone passed a mutant that failed a
  // check outside its recorded list (timed-run-unchecked, 2026-12-26). `recorded`: the run's log it was read from,
  // by --record. `exact: null`: no run of the mutant is on record yet (ticket 171): --judge judges it by its check's
  // words, as before, says "recorded, not exact" and prints the set its run failed, which the landing that ran it
  // writes into the entry in the same commit; only an entry with a set is judged exactly)
  "table-bounds-unread": { check: "GSK4 golem header", expect: ["count 2: kr and ka evicted"], exact: ["GSK4 golem header", "GSK9 golem header", "GSK9 golem http", "GSK10 golem actor"] },
  "table-bounds-option-ignored": { check: "GSK4 golem header", expect: ["count 2: kr and ka evicted"], exact: ["GSK4 golem header", "GSK9 golem header", "GSK9 golem http", "GSK10 golem actor"] },
  "inbox-moved-empty": { check: "DG13 a record kept across the move is there after it, and past its retention it is gone", expect: ["the record after the move"], exact: ["DG13 a record kept across the move is there after it, and past its retention it is gone"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-inbox-moved-empty.log" },
  "drain-skipped": { check: "DG13 a call in flight when the gate shut answers (the drain waits for it), and calls while it is shut are refused 503 Deploying with a Retry-After, the router answering again once it lifts", expect: ["the call in flight when the gate shut"], exact: ["DG13 a call in flight when the gate shut answers (the drain waits for it), and calls while it is shut are refused 503 Deploying with a Retry-After, the router answering again once it lifts", "DG13 the deploy across the protocol shut the gate, drained the work in flight, moved every agent, and lifted it (decision 668)"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-drain-skipped-1.log" },
  "waker-ignores-gate": { check: "DG13 a timer due while the gate was shut fires once, after it lifts, not during it", expect: ["a wake-up while the gate was shut"], exact: ["DG13 a call in flight when the gate shut answers (the drain waits for it), and calls while it is shut are refused 503 Deploying with a Retry-After, the router answering again once it lifts", "DG13 a timer due while the gate was shut fires once, after it lifts, not during it"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-waker-ignores-gate-1.log" },
  "gate-recheck-enqueues": { check: "DG16 a held waker's queue does not grow with the gate's length, and its timer fires once after the gate", expect: ["the held waker's queue grew with the gate's length"], exact: ["DG16 a held waker's queue does not grow with the gate's length, and its timer fires once after the gate"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-gate-recheck-enqueues-3.log" },
  "deliver-no-rearm": { check: "DG13 a timer kept across the move by an actor fires once after it, on the new code; its waker slept through the move", expect: ["the timer's add, after its time"], exact: ["DG13 a timer kept across the move by an actor fires once after it, on the new code; its waker slept through the move"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-deliver-no-rearm-3.log" },
  "default-scheduler": { check: "DR-13", expect: [": a handler not run steadily"], exact: null },
  "lapsed-no-leave": { check: "receipt-retention-reader-lapsed", expect: ["the record left by its reader (a leave in its oplog): not within", "the record deleted, left by its reader: not within"], exact: null },
  "router-lost-interrupted": { check: "receipt-retention-router-lapsed", expect: ["the router's stream after the lapse:"], exact: null },
  "router-lost-no-close": { check: "receipt-retention-router-lapsed", expect: ["the record left by its router (a leave in its oplog): not within", "the record deleted, left by its router: not within"], exact: null },
  "waker-without-switch": { check: "receipt-retention-deadline-waker", expect: ["a waker was made for the record, its deletion off"], exact: null },
  "closing-failed-traced-only": { check: "closing-none-failed", expect: ["ShemOtherLog: the probe's closing failure not read within"], exact: null },
  // (no `~closed` is sent: the check says so by its count, or the letGo comes only by the watch's backed-off look,
  // past its bound; the audit of 2026-12-23 found both in its runs, neither in these words before)
  "no-event": { check: "watch-event-prompt", expect: ["the reader's close did not tell it", "watch-event-prompt: 0 ~closed for", "watch-event-prompt: no letGo for"], exact: null },
  "always-tell": { check: "watch-short-untold", expect: ["told its writer ~closed"], exact: null },
  "pool-refusal-fatal": { check: "old-skew-deploy-pool", expect: ["the skew deploy exited"], exact: null },
  "refusal-untyped": { check: "old-agent-skew-nested-refused", expect: ["the user did not hear ProtocolRefused"], exact: null },
  "route-refusal-500": { check: "old-agent-skew-nested-refused", expect: ["the router's cancel route did not answer the refusal 503"], exact: null },
  "router-refusal-500": { check: "old-agent-skew-exists-refused", expect: ["not answered 503"], exact: null },
  "listing-refusal-500": { check: "old-agent-skew-listing-refused", expect: ["not answered 503"], exact: null },
  "refusal-as-absent": { check: "old-agent-skew-exists-refused", expect: ["a refusal read as no such actor"], exact: null },
  "admit-refusal-trapped": { check: "old-agent-skew-record-refused", expect: ["an attach to the skew build's record through the moved actor: not answered 503"], exact: null },
  "inspect-refusal-500": { check: "old-agent-skew-inspect-refused", expect: ["an inspection of the skew build's actor: not answered 503"], exact: null },
  "actor-open-refusal-skipped": { check: "old-agent-skew-actor-calls-refused", expect: ["the skew build's actor's open calls: not answered 503"], exact: null },
  "actor-timed-refusal-500": { check: "old-agent-skew-actor-calls-refused", expect: ["the skew build's actor's timed calls: not answered 503"], exact: null },
  "deleted-router-kept": { check: "router-deleted", expect: ["the call is still open"], exact: null },
  "actor-listing-reads-fn-timers": { check: "old-agent-skew-actor-calls-refused", expect: ["timed calls: the refusal does not name the actor alarmrun"], exact: null },
  "helper-named-actor": { check: "old-agent-skew-listing-refused", expect: ["the calls listing: the refusal's kind is not shem"], exact: null },
  "input-failure-swallowed": { check: "input-read-failed", expect: ["of its input slot freed"], exact: null },
  "input-stale-unread": { check: "input-read-failed", expect: ["of its input slot freed"], exact: ["input-read-failed"], recorded: "/Users/john/.tmp/t32-env/t16-mut-input-stale-unread.log" },
  "protocol-unchecked": { check: "old-agent-skew-refused", expect: ["the current router's call was served by an agent of the previous protocol"], exact: ["old-agent-skew-refused"], recorded: "/Users/john/.tmp/t32-env/mut-protocol-unchecked.log" },
  "refuseTo-not-derived": { check: "old-agent-skew-refused", expect: ["the refusal came after"], exact: null },
  "refused-not-failing-call": { check: "old-agent-skew-refused", expect: ["the refusal came after"], exact: ["old-agent-skew-refused"], recorded: "/Users/john/.tmp/t32-env/mut-refused-not-failing-call.log" },
  "skip-ignored": { check: "old-agent-behind-serves", expect: ["not left on an earlier revision by the deploy"], exact: null },
  "timer-id-unkept": { check: "timers-snapshot-kept", expect: ["its id was not kept"], exact: null },
  "timed-run-unchecked": { check: "golem-timers-fn", expect: ["a cancelled timer's call ran"], exact: ["golem-timers-cli-url", "golem-timers-fn", "golem-timers-in-agent-fn", "golem-timers-race"], recorded: "/Users/john/.tmp/agent-a823-logs/t143/v-golem-timers-mutant.out" },
  "fired-timer-kept": { check: "DG6", expect: ["did not run exactly once"], exact: ["DG6 an actor's triggerAt kept across a deploy runs once, on the code its agent had when it fired; one armed after the move runs the new code"], recorded: "/Users/john/.tmp/t32-env/mut-fired-timer-kept.log" },
  "timer-never-woken": { check: "DG6", expect: ["did not run exactly once"], exact: ["DG6 an actor's triggerAt kept across a deploy runs once, on the code its agent had when it fired; one armed after the move runs the new code"], recorded: "/Users/john/.tmp/t32-env/mut-timer-never-woken.log" },
  "timed-arm-unscheduled": { check: "DG9", expect: ["no pooled worker began its run within"], exact: null },
  "unbounded-early-input": { check: "early-input-bounded", expect: ["waited for what it keeps: kept without bound"], exact: ["early-input-bounded"], recorded: "/Users/john/.tmp/t32-env/t2-mut-unbounded-early-input.log" },
  "fence-unanswered-not-started": { check: "router-unconfirmed", expect: [", not Unconfirmed"], exact: ["router-unconfirmed"], recorded: "/Users/john/.tmp/t32-env/t2-mut-fence-unanswered-not-started.log" },
  "inspect-control-timers": { check: "golem-inspect-state", expect: ["the same document again:"], exact: ["golem-inspect-cli", "golem-inspect-state"], recorded: "/Users/john/.tmp/t32-env/t3-mut-inspect-control-timers.log" },
  "fired-entry-kept": { check: "timers-pending-fired", expect: ["its entry is still pending after its run"], exact: ["timers-pending-fired"], recorded: "/Users/john/.tmp/t32-env/t9-mut-fired-entry-kept.log" },
  "cancel-missed": { check: "timers-pending-cancelled", expect: [": its cancel"], exact: ["timers-pending-cancelled"], recorded: "/Users/john/.tmp/t32-env/t12-mut-cancel-missed.log" },
  "worker-exhausted-at-once": { check: "pool-worker-exhausted", expect: ["it did not wait its bound for a worker"], exact: ["pool-worker-deleted", "pool-worker-exhausted", "pool-worker-restart-generation"], recorded: "/Users/john/.tmp/t32-env/t9-mut-worker-exhausted-at-once.log" },
  "resend-runs-again": { check: "resend-ended", expect: ["the resent invoke ran add again"], exact: null },
  "exhausted-old-body": { check: "pool-worker-exhausted", expect: ["the 503's body is not {defect, unavailable}"], exact: null },
  "restore-drops-winc": { check: "await-dropped-restore", expect: ["Golem abandoned its snapshot"], exact: ["await-dropped-restore"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-restore-drops-winc-live.log" },
  "worker-generation-unsnapshotted": { check: "pool-worker-restart-generation", expect: ["did not refuse it itself"], exact: null },
  // (the slot never retires, so the check's wait for a retirement fails first, by name: worker-pool.mjs's
  // untilRetired; the bound on entries is reached only if it does retire)
  "never-retire": { check: "pool-worker-retired-storage", expect: ["entries, over the bound of", "X's slot not retired within"], exact: null },
  // (the next claim names the retired worker, which may be deleting itself: the call after the retirement fails, or
  // runs there)
  "retire-same-name": { check: "pool-worker-retire-race", expect: ["a run after the retirement reached the retired worker", "the call after the retirement: "], exact: null },
  "claim-own-agent": { check: "inbox-per-call", expect: ["agents of a call's own"], exact: ["inbox-per-call", "slot-exhausted", "slot-leak", "slot-stale"], recorded: "/Users/john/.tmp/t32-env/t20-mut-claim-own-agent.log" },
  "empty-record-back": { check: "receipt-gets", expect: [" agents made"], exact: ["receipt-gets"], recorded: "/Users/john/.tmp/t32-env/t20-mut-empty-record-back.log" },
  "slot-gen-unchecked": { check: "slot-stale", expect: ["the slot's call was given"], exact: ["pool-inbox-restart", "slot-exhausted", "slot-leak", "slot-stale"], recorded: "/Users/john/.tmp/t32-env/t19-mut-slot-gen-unchecked.log" },
  "stale-unlogged": { check: "slot-stale", expect: ["no entry for the late push"], exact: ["pool-inbox-restart", "slot-exhausted", "slot-leak", "slot-stale"], recorded: "/Users/john/.tmp/t32-env/t19-mut-stale-unlogged.log" },
  "create-time-unlogged": { check: "creation-under-load", expect: ["creations have no time in the senders' oplogs since it began, by name"], exact: null },
  "test-times-traces": { check: "router-cancel-untraced", expect: ["the router not traced answered"], exact: null },
  "look-no-interrupt": { check: "deploy-disconnect-prompt", expect: ["is not followed in its turn by the call's end"], exact: ["deploy-disconnect-prompt", "deploy-disconnect-interrupted"] },
  "inbox-exhausted-at-once": { check: "slot-exhausted", expect: ["ms after its start, not within ["], exact: ["slot-exhausted"], recorded: "/Users/john/.tmp/t32-env/t19-mut-inbox-exhausted-at-once.log" },
  "inbox-fallback": { check: "slot-exhausted", expect: ["with every slot held, the call was not refused 503"], exact: null },
  "slot-never-freed": { check: "slot-leak", expect: ["slots still held"], exact: ["pool-inbox-restart", "slot-exhausted", "slot-leak", "slot-stale"], recorded: "/Users/john/.tmp/t32-env/t20-mut-slot-never-freed.log" },
  "incarnation-unsnapshotted": { check: "pool-inbox-restart", expect: ["the pool inbox's incarnation changed through the restart"], exact: ["pool-inbox-restart"], recorded: "/Users/john/.tmp/t32-env/t19-mut-incarnation-unsnapshotted.log" },
  "incarnation-unchecked": { check: "pool-inbox-deleted", expect: ["ended interrupted, "], exact: ["pool-inbox-deleted"], recorded: "/Users/john/.tmp/t32-env/t20-mut-incarnation-unchecked.log" },
  "deleted-pool-call-hangs": { check: "pool-inbox-deleted", expect: ["'s request did not end within"], exact: ["pool-inbox-deleted"], recorded: "/Users/john/.tmp/t32-env/t20-mut-deleted-pool-call-hangs.log" },
  "firstlook-unconfirmed-on-wait": { check: "attach-past-budget", expect: ["not still running at its bound"], exact: ["attach-past-budget", "turn-past-bound"], recorded: "/Users/john/.tmp/t126-logs/g481/l1b/firstlook-unconfirmed-on-wait.out" },
  "firstlook-unbounded": { check: "attach-past-budget", expect: ["not still running at its bound"], exact: ["attach-past-budget", "turn-past-bound"], recorded: "/Users/john/.tmp/t126-logs/g481/l1b/firstlook-unbounded.out" },
  "bound-ignored": { check: "turn-past-bound", expect: ["the bound not kept"], exact: ["turn-past-bound"], recorded: "/Users/john/.tmp/agent-a823-logs/t383/e383b/mut/bound-ignored.out" },
  "bound-restarted": { check: "attach-past-budget", expect: ["not at its bound"], exact: ["attach-past-budget"], recorded: "/Users/john/.tmp/agent-a823-logs/t383/e392c/mut/bound-restarted.out" },
  "left-router-gone": { check: "attach-past-budget", expect: ["the end through re-attach", ": 409 "], exact: ["attach-past-bound-running", "attach-past-budget"], recorded: "/Users/john/.tmp/t126-logs/g481/l1b/left-router-gone.out" },
  "snapshot-saves-holder": { check: "snapshot-restart-actor", expect: ["no snapshot of", "the latest snapshot does not hold the actor's state", "next after the restart", "failed after the restart"], exact: null },
  "waker-per-wakeup": { check: "soak", expect: ["over the bound of 2 per lane actor"], exact: null },
  "leave-after-end": { check: "attach-past-bound-running", expect: ["the end through re-attach", ": 409 "], exact: null },
  "poll-failure-500": { check: "router-poll-failed", expect: ["the router's 500:"], exact: ["router-poll-failed"], recorded: "/Users/john/.tmp/t32-env/t20-mut-poll-failure-500.log" },
  "poll-unbounded": { check: "router-poll-bounded", expect: ["ended after its hold released ("], harness: ["the request did not end within"], exact: null },
  "deleted-inbox-interrupted": { check: "pool-inbox-deleted", expect: ["ended interrupted, ", "did not end Unconfirmed, naming its inbox's deletion"], exact: null },
  "deleted-worker-call-hangs": { check: "pool-worker-deleted", expect: ["W's caller did not end within"], exact: ["pool-worker-deleted", "pool-worker-exhausted", "pool-workers-freed"], recorded: "/Users/john/.tmp/t32-env/t12-mut-deleted-worker-call-hangs.log" },
  "actor-release-dropped": { check: "DR-6", expect: ["'s close and release in"], exact: ["DR-6 a function call's worker and input slot reach their closing gates"], recorded: "/Users/john/.tmp/agent-a823-logs/t111/dr6b/mutant.out" },
  "input-made": { check: "fn-cancel-no-input", expect: ["holds an input slot for"], exact: null },
  // (ticket 146: fn-cancel-suspended became fn-cancel-resident, its worker never suspended and its cancel 20 s in, so
  // the sets that named it are recorded again: cancel-unawaited's from aaa7914's live run, cancel-wanted-dropped's at
  // its next run, judged by its words meanwhile, ticket 171)
  "cancel-unawaited": { check: "fn-cancel-prompt", expect: ["the call was not interrupted within"], exact: ["fn-cancel-early","fn-cancel-prompt","fn-cancel-resident"], recorded: "/Users/john/.tmp/t141-tools/t329-live/cu-mutant.log" },
  "cancel-wanted-dropped": { check: "fn-cancel-early", expect: ["a call cancelled at once still runs"], exact: ["fn-cancel-early"], recorded: "/Users/john/.tmp/t127/c146r4/fc-cancel-wanted-dropped-1.log" },
  "actors-unmoved": { check: "old-agents-moved-by-deploy", expect: [" still on revision "], exact: null },
  "late-unnamed": { check: "old-agents-moved-by-deploy", expect: ["the busy agent not named as not yet moved"], exact: null },
  "waker-unowned": { check: "old-agent-behind-serves", expect: ["it answered no answer"], exact: ["old-agent-behind-serves"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-waker-unowned-1.log" },
  "actor-moves-alone": { check: "DG13 a timer kept across the move by an actor fires once after it, on the new code; its waker slept through the move", expect: ["the timer's add, after its time"], exact: ["DG13 a timer due while the gate was shut fires once, after it lifts, not during it", "DG13 a timer kept across the move by an actor fires once after it, on the new code; its waker slept through the move", "DG13 a waker asleep past the move holds no wake-up due before its sleep's end", "DG13 after a deploy across a change of Shem's protocol, no Shem agent of any type is behind but those the move named mid-invocation", "DG13 every agent the move named mid-invocation is on the new revision once its invocation has ended"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-actor-moves-alone-1.log" },
  "mid-unasked": { check: "DG13 every agent the move named mid-invocation is on the new revision once its invocation has ended", expect: ["named mid-invocation by the move and still behind"], exact: ["DG13 a timer due while the gate was shut fires once, after it lifts, not during it", "DG13 a timer kept across the move by an actor fires once after it, on the new code; its waker slept through the move", "DG13 a waker asleep past the move holds no wake-up due before its sleep's end", "DG13 every agent the move named mid-invocation is on the new revision once its invocation has ended"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-mid-unasked-1.log" },
  "rollback-skips-drain": { check: "DG15 a rollback across Shem's protocol shuts the gate and drains before its switch; from the switch until its move has finished new calls are refused 503 Deploying, past a lapsed lease too; once it has, the router answers again", expect: ["the rollback did not shut the gate before its switch"], exact: ["DG15 a rollback across Shem's protocol shuts the gate and drains before its switch; from the switch until its move has finished new calls are refused 503 Deploying, past a lapsed lease too; once it has, the router answers again", "DG15K a waker left above the target mid-invocation by a rollback finishes its wake on its own code once the gate lifts, then takes its update to the target", "DG17 a rollback killed after its switch leaves the target's routers refusing 503 Deploying past the gate's lease; run again, naming that deployment, it finishes the move and lifts the gate"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-rollback-skips-drain-1.log" },
  "rollback-lease-only": { check: "DG15 a rollback across Shem's protocol shuts the gate and drains before its switch; from the switch until its move has finished new calls are refused 503 Deploying, past a lapsed lease too; once it has, the router answers again", expect: ["a call admitted between the switch and the end of the move"], exact: ["DG15 a rollback across Shem's protocol shuts the gate and drains before its switch; from the switch until its move has finished new calls are refused 503 Deploying, past a lapsed lease too; once it has, the router answers again", "DG15K a waker left above the target mid-invocation by a rollback finishes its wake on its own code once the gate lifts, then takes its update to the target", "DG17 a rollback killed after its switch leaves the target's routers refusing 503 Deploying past the gate's lease; run again, naming that deployment, it finishes the move and lifts the gate"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-rollback-lease-only-1.log" },
  "rollback-rerun-refused": { check: "DG17 a rollback killed after its switch leaves the target's routers refusing 503 Deploying past the gate's lease; run again, naming that deployment, it finishes the move and lifts the gate", expect: ["the rerun did not finish the rollback's move"], exact: ["DG17 a rollback killed after its switch leaves the target's routers refusing 503 Deploying past the gate's lease; run again, naming that deployment, it finishes the move and lifts the gate"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-rollback-rerun-refused-1.log" },
  "kept-ignored": { check: "DG15K a waker left above the target mid-invocation by a rollback finishes its wake on its own code once the gate lifts, then takes its update to the target", expect: ["never let go past the gate (kept)"], exact: ["DG15K a waker left above the target mid-invocation by a rollback finishes its wake on its own code once the gate lifts, then takes its update to the target"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-kept-ignored-1.log" },
  "kept-excludes-queued": { check: "DG15K a waker left above the target mid-invocation by a rollback finishes its wake on its own code once the gate lifts, then takes its update to the target", expect: ["never let go past the gate (kept)"], exact: ["DG15K a waker left above the target mid-invocation by a rollback finishes its wake on its own code once the gate lifts, then takes its update to the target", "DG17 a rollback killed after its switch leaves the target's routers refusing 503 Deploying past the gate's lease; run again, naming that deployment, it finishes the move and lifts the gate"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-kept-excludes-queued-1.log" },
  "timer-behind-sleeper": { check: "DG13 a waker asleep past the move holds no wake-up due before its sleep's end", expect: ["a wake-up queued behind a waker's sleep, due before the sleep's end"], exact: ["DG13 a waker asleep past the move holds no wake-up due before its sleep's end"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-timer-behind-sleeper-1.log" },
  "waker-skips-sleep": { check: "timer-early", expect: ["before their due time"], exact: ["timer-early", "watch-backoff"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-waker-skips-sleep-1.log" },
  "tick-loop": { check: "timer-rings", expect: ["(a ~tick loop?)"], exact: null },
  "own-promises-kept": { check: "LS-6", expect: ["'s invocation not finished"], exact: null },
  "closing-ignored": { check: "await-watch-reuse", expect: ["was given a run", "not answered 200 within"], exact: null },
  "own-release-skipped": { check: "await-watch", expect: ["control: its run interrupted", "control: not interrupted"], exact: ["await-watch"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-own-release-skipped-live.log" },
  "stop-unreleased": { check: "await-watch", expect: ["room: its run interrupted", "room: not interrupted"], exact: ["await-watch"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-stop-unreleased-live.log" },
  "cut-pre-read": { check: "restart-actor-idle", expect: ["of an idle agent: exit"], exact: null },
  "await-dropped-old": { check: "await-dropped-order", expect: ["with a host call between", "had another host call between their completion and their return"], exact: ["await-dropped-order"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-await-dropped-old-live.log" },
  "no-backoff": { check: "watch-backoff", expect: ["the watch did not back off"], exact: ["watch-backoff"], recorded: "/Users/john/.tmp/t32solo3/mutant-no-backoff.log" },
  "closed-clears-watch": { check: "watch-armed-once", expect: ["and watchAt gone: the armed look not its watchAt"], exact: ["watch-armed-once"], recorded: "/Users/john/.tmp/t32-env/wb/mut-closed-clears-watch-live.log" },
  "fresh-unrecorded": { check: "fresh-key-replay", expect: ["made no generate_idempotency-key host call"], exact: ["fresh-key-replay"], recorded: "/Users/john/.tmp/t32solo4/mutant-fresh-unrecorded.log" },
  // (the replay diverges: Golem says it failed to load the snapshot, or, falling back to an earlier baseline, never
  // says it loaded one)
  "turn-not-begun": { check: "DR-5", expect: ["the replay from a snapshot diverged:", "not recovered from a snapshot:"], exact: null },
  "watch-not-pulled": { check: "watch-new-call", expect: ["the look armed for the long call was not pulled forward"], exact: ["await-watch", "watch-new-call"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-watch-not-pulled-live.log" },
  "router-in-hold": { check: "DR-7", expect: ["a router call while a hold of"], exact: ["DR-10 a worker stopped with a read of its call's inbox under way, the call fenced and its time up meanwhile, hears interruption", "DR-13 a turn's host calls do not depend on its operations", "DR-7 a starter's release waits for its calls to the input slot still under way, from any fiber", "end-parity", "fn-cut-once-interrupt", "golem-calls-in-agent", "golem-calls-in-agent-fired", "input-read-failed", "router-fn-trigger-at-routes"], recorded: "/Users/john/.tmp/t32-env/helper-move/mut-router-in-hold-1.log" },
  "slot-released-past-bound": { check: "DR-8", expect: ["saying the call has not ended and its input slot stays held: not within"], exact: ["DR-8 a call its owner interrupts deletes its agents only once its run has ended, and its owner waits for that end, its input slot held past a mid-call bound and said"], recorded: "/Users/john/.tmp/agent-a823-logs/t425/g425b/mutant.log" },
  "release-unsettled": { check: "DR-7", expect: ["the owner's release saying it waits for its send: not within"], exact: null },
  "empty-record-kept": { check: "receipt-retention-empty-record", expect: ["record(s) still kept after"], exact: null },
  "empty-delete-on-first-leave": { check: "receipt-retention-empty-record", expect: ["deleted on its first looker's leave"], exact: null },
  "mid-call-unbounded": { check: "MC-1", expect: ["the frozen call was not taken as lost"], exact: null },
  "poll-slow-kept-for-later": { check: "MC-11", expect: ["the slow poll was lost when its client left"], exact: ["MC-11 a router's slow poll reaches its log when its client leaves before the call ends"], recorded: "/Users/john/.tmp/agent-a823-logs/t163/s163b/mut1.log" },
  "worker-call-unarmed": { check: "MC-4", expect: ["the frozen call was not taken as lost"], exact: null },
  "actor-call-unarmed": { check: "MC-6", expect: ["the frozen actor call was not taken as lost"], exact: null },
  "actor-fn-unwatched": { check: "MC-12", expect: ["the frozen call was not taken as lost"], exact: ["MC-12 an actor's call of a function whose worker freezes from its first instant is answered Unavailable Unconfirmed at the mid-call bound (68 s)"], recorded: "/Users/john/.tmp/t127/c146r4/mc-actor-fn-unwatched-1.log" },
  "worker-beat-dropped": { check: "MC-13", expect: ["failed: fnsleep: Unavailable"], exact: ["MC-13 an actor's call of a function that sleeps 80 s, live, is never cut","MC-7 a router's actor call whose actor waits 80 s for its own call, live, is never cut","MC-9 a submission whose actor waits 80 s for its own call, live, unattached until past the bound, is never taken as lost"], recorded: "/Users/john/.tmp/t127/c146r4/mc-worker-beat-dropped-1.log" },
  "beat-after-cancel": { check: "fn-cancel-resident", expect: ["was not let go: still Running"], exact: ["fn-cancel-early","fn-cancel-prompt","fn-cancel-resident"], recorded: "/Users/john/.tmp/t127/bac-record.log" },
  "record-unbounded": { check: "MC-8", expect: ["the frozen submission was not taken as lost"], exact: null },
  "record-loss-stored-peek": { check: "MC-8", expect: ["the real end was not kept"], exact: null },
  "turn-beat-dropped": { check: "MC-10", expect: ["answered 500"], exact: null },
  "wake-inline": { check: "WP-1", expect: ["the call ended before its producer did"], exact: ["WP-1 an actor's turns streamed through a router whose every wake of its actor is held 15 s","WP-2 a function's run streamed through a router whose every wake of its worker is held 15 s"], recorded: "/Users/john/.tmp/t127/wpc5-wake-inline.log" },
  // (the same mutant's verdict on a function's path, judged from the same log: its worker woken through the sender)
  "wake-inline-fn": { check: "WP-2", expect: ["the call ended before its producer did"], exact: ["WP-1 an actor's turns streamed through a router whose every wake of its actor is held 15 s","WP-2 a function's run streamed through a router whose every wake of its worker is held 15 s"], recorded: "/Users/john/.tmp/t127/wpc5-wake-inline.log" },
  "room-offered-once": { check: "WP-3", expect: ["did not end within"], exact: ["WP-3 an actor's turns streamed through a router whose first wake's send fails","WP-4 a function's run streamed through a router whose first wake's send fails"], recorded: "/Users/john/.tmp/t127/wpc5-room-offered-once.log" },
  "room-offered-once-fn": { check: "WP-4", expect: ["did not end within"], exact: ["WP-3 an actor's turns streamed through a router whose first wake's send fails","WP-4 a function's run streamed through a router whose first wake's send fails"], recorded: "/Users/john/.tmp/t127/wpc5-room-offered-once.log" },
  "fork-failed-held": { check: "WP-5", expect: ["but its router handed off none to its sender", "the call ended before its producer did", "the call was fenced"], exact: ["WP-5 an actor's turns streamed through a router whose touch fails while it holds the call, its log write blocking 15 s, then its client gone","WP-6 a function's run streamed through a router whose touch fails while it holds the call, its log write blocking 15 s"], recorded: "/Users/john/.tmp/t127/wpc5-fork-failed-held.log" },
  "fork-failed-held-fn": { check: "WP-6", expect: ["but its router handed off none to its sender", "the call ended before its producer did"], exact: ["WP-5 an actor's turns streamed through a router whose touch fails while it holds the call, its log write blocking 15 s, then its client gone","WP-6 a function's run streamed through a router whose touch fails while it holds the call, its log write blocking 15 s"], recorded: "/Users/john/.tmp/t127/wpc5-fork-failed-held.log" },
  "held-failure-dropped": { check: "WP-5", expect: ["is not in the log fork-failed"], exact: ["WP-5 an actor's turns streamed through a router whose touch fails while it holds the call, its log write blocking 15 s, then its client gone","WP-6 a function's run streamed through a router whose touch fails while it holds the call, its log write blocking 15 s"], recorded: "/Users/john/.tmp/t127/wpc5-held-failure-dropped.log" },
  "held-failure-dropped-fn": { check: "WP-6", expect: ["is not in the log fork-failed"], exact: ["WP-5 an actor's turns streamed through a router whose touch fails while it holds the call, its log write blocking 15 s, then its client gone","WP-6 a function's run streamed through a router whose touch fails while it holds the call, its log write blocking 15 s"], recorded: "/Users/john/.tmp/t127/wpc5-held-failure-dropped.log" },
  "record-untouched": { check: "MC-9", expect: ["answered 500"], exact: null },
  "fence-late": { check: "LS-1", expect: ["fenced as of"], exact: null },
  "sink-unlisted": { check: "golem-calls-queued", expect: ["listed (seen:"], exact: null },
  "actor-watch-not-life": { check: "MC-7", expect: ["answered 500"], exact: null },
  "failed-agent-500": { check: "router-failed-agent", expect: ["not 503"], exact: ["router-failed-agent"], recorded: "/Users/john/.tmp/t126-logs/t489/fix4/failed-agent-500.out" },
  "failed-agent-unwatched": { check: "router-failed-agent", expect: ["the failing set"], exact: ["router-failed-agent"], recorded: "/Users/john/.tmp/t126-logs/t489/fix4/failed-agent-unwatched.out" },
  "end-unwritten-on-rpc-failure": { check: "router-deliver-late-element", expect: ["not at the element's bound", "the call did not end interrupted", "aborted due to timeout"], exact: null },
  "fail-knob-untraced": { check: "router-failed-agent-untraced", expect: ["the knob's call, untraced"], exact: ["router-failed-agent-untraced"], recorded: "/Users/john/.tmp/t126-logs/t489/c2b/fail-knob-untraced.out" },
  "steady-no-catch": { check: "router-crashed-turn", expect: ["the get after the crashed turn: 503"], exact: ["router-crashed-turn","router-failed-agent"], recorded: "/Users/john/.tmp/t126-logs/t489/c2b/steady-no-catch.out" },
  "state-not-restored": { check: "router-crashed-turn", expect: ["the crashed turn's write kept"], exact: ["router-crashed-turn"], recorded: "/Users/john/.tmp/t126-logs/t489/c2c/state-not-restored.out" },
  "carried-call-not-ended": { check: "router-crashed-turn", expect: ["not 409 interrupted"], exact: ["router-crashed-turn"], recorded: "/Users/john/.tmp/t126-logs/t489/c2c/carried-call-not-ended.out" },
  "router-defect-uncaught": { check: "router-defect", expect: ["answered 502"], exact: null },
  "defect-untyped": { check: "router-awaited-crash", expect: ["the actor's agent is Failed"], exact: ["router-awaited-crash"], recorded: "code/shem-golem/evidence/ticket-489/b3-defect-untyped.out.gz" },
  "timed-at-once": { check: "trigger-at-kept", expect: ["ran before its time"], exact: ["trigger-at-kept"], recorded: "/Users/john/.tmp/agent-a823-logs/t284/s284c/mut/timed-at-once.out" },
  "timed-run-late": { check: "trigger-at-kept", expect: ["still kept to run again"], exact: ["trigger-at-crash","trigger-at-kept"], recorded: "/Users/john/.tmp/agent-a823-logs/t284/s284c/mut/timed-run-late.out" },
}
/** A run's verdict on `check`, from its log's result lines: the `not ok` line and those after it up to the next result. */
const verdictOf = (log, check) => {
  const esc = check.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const lines = log.split("\n")
  const at = (mark) => lines.findIndex((l) => new RegExp(`^${mark} - ${esc}(:| |$)`).test(l))
  const bad = at("not ok"), good = at("ok"), skipped = at("skip")
  if (bad >= 0) { const end = lines.findIndex((l, i) => i > bad && /^(ok|not ok|skip) - /.test(l)); return { status: "not-ok", text: lines.slice(bad, end === -1 ? undefined : end).join(" ") } }
  if (good >= 0) return { status: "ok" }
  return { status: "harness", text: skipped >= 0 ? lines[skipped] : `no result line for ${check}` }
}
const name = process.argv[2]
// (`--check`: every mutant's line is found exactly once in its file, so none fails to apply mid-suite as
// one did when the function it named gained an argument: run in test.sh's setup part, without a server)
if (name === "--check") {
  // (a mutant's edits, its first and any more it lists fourth, each found once in turn, in the file it names relative
  // to this script, as it is applied below: the core's shared check, `checkEdits`, ticket 315)
  const root = join(dirname(fileURLToPath(import.meta.url)), "..")
  const asMutant = ([n, [from, to, at, more]]) => ({ name: n, file: relative(root, fileURLToPath(new URL(at ?? "../src/shem-golem.ts", import.meta.url))), edits: [[from, to], ...(more ?? [])] })
  if (checkEdits({ title: "receipt-retention-mutants", root, mutants: Object.entries(MUTANTS).map(asMutant) }) !== 0) process.exit(1)
  const inexact = Object.keys(JUDGED).filter((n) => !Object.hasOwn(JUDGED[n], "exact"))
  if (inexact.length > 0) { console.log(`not ok - receipt-retention-mutants: no exact set (an array, or null while no run is recorded): ${inexact.join(", ")}`); process.exit(1) }
  const unjudged = Object.keys(MUTANTS).filter((n) => JUDGED[n] === undefined)
  if (unjudged.length > 0) { console.log(`not ok - receipt-retention-mutants: no check named to judge: ${unjudged.join(", ")}`); process.exit(1) }
  console.log(`ok - receipt-retention-mutants: each of the ${Object.keys(MUTANTS).length} server mutants applies once`)
  process.exit(0)
}
// (`--judge <mutant> <log> --control <control-log>`: the mutant's run judged by its own check's words, only once its
// control, the unmutated run of the same part, is judged passing: a control that failed, was skipped or has no line for
// the check leaves the mutant no verdict, whatever its run says (ticket 625: a mutant was counted caught over a control
// that failed with the mutant's own words). `--judge-control <mutant> <log>`: the control alone. Exits 0 caught (or the
// control passed), 1 not caught, 2 a harness error: no control given, the control not passing, no result line, a skip,
// or no expected words)
// (`--record <mutant> <log>`: the exact set a run's log shows, every check it failed but per-part, to write into the
// mutant's JUDGED entry with the log's path once the run is judged by hand)
if (name === "--record") {
  const [mutant, logPath] = process.argv.slice(3)
  if (JUDGED[mutant] === undefined || logPath === undefined) { console.error(`usage: --record <mutant> <log>; mutants: ${Object.keys(JUDGED).join(", ")}`); process.exit(2) }
  const names = [...new Set(readFileSync(logPath, "utf8").split("\n").filter((l) => /^not ok - /.test(l)).map((l) => l.slice("not ok - ".length).split(": ")[0].trimEnd()).filter((n) => n !== "per-part"))].sort()
  console.log(`exact: ${JSON.stringify(names)}, recorded: ${JSON.stringify(logPath)}`)
  process.exit(0)
}
// (`--judge-self-test`: the judge on fixed logs, offline, in test.sh's setup part (ticket 625): a mutant's run that
// fails with its check's words is caught over a passing control, and has no verdict (exit 2) over a control that failed
// with the same words, over one with no line for the check, and with no control given. With its mutant
// `judge-ignores-control` (the control's verdict not read, as before 625), run on a copy of this script beside it, the
// failing control's case must fail)
if (name === "--judge-self-test") {
  const dir = mkdtempSync(join(tmpdir(), "judge-self-test-"))
  const here = fileURLToPath(import.meta.url)
  const log = (n, text) => { const f = join(dir, n); writeFileSync(f, text); return f }
  const check = "LS-1 a router that stalls", words = "fenced as of 3 ms after its caller's last poll"
  const mutantRun = log("mutant.log", `ok - LS-0 before\nnot ok - ${check}: ${words}\n`)
  const controls = { passing: log("passing.log", `ok - ${check}\n`), failing: log("failing.log", `not ok - ${check}: ${words}\n`), silent: log("silent.log", "ok - LS-0 before\n") }
  const cases = [
    ["caught over a passing control", ["--control", controls.passing], 0, "ok - fence-late caught by LS-1"],
    ["no verdict over a failing control", ["--control", controls.failing], 2, "no verdict: its control did not pass"],
    ["no verdict over a control with no line for the check", ["--control", controls.silent], 2, "no verdict: its control did not pass"],
    ["no verdict with no control given", [], 2, "usage: --judge <mutant> <log> --control <control-log>"],
  ]
  const judgedBy = (script) => cases.map(([what, more, code, said]) => {
    const r = spawnSync(process.execPath, [script, "--judge", "fence-late", mutantRun, ...more], { encoding: "utf8" })
    const out = `${r.stdout}${r.stderr}`
    return r.status === code && out.includes(said) ? null : `${what}: exit ${r.status}, not ${code} saying "${said}": ${out.trim().slice(0, 200)}`
  })
  let bad = 0
  judgedBy(here).forEach((why, i) => { if (why !== null) bad++; console.log(why === null ? `ok - judge-self-test: ${cases[i][0]}` : `not ok - judge-self-test: ${why}`) })
  const copy = join(dirname(here), `.judge-self-test-${process.pid}.mjs`)
  try {
    const made = applied(readFileSync(here, "utf8"), [[["  if (unjudged", "!== null) {"].join(" "), ["  if (false && unjudged", "!== null) {"].join(" ")]])
    if (made.why !== undefined) { bad++; console.log(`not ok - judge-self-test mutant judge-ignores-control: its line is ${made.why}`) }
    else {
      writeFileSync(copy, made.text)
      const caught = judgedBy(copy)[1] !== null
      if (!caught) bad++
      console.log(caught ? "ok - judge-self-test mutant judge-ignores-control caught: a failing control's case fails" : "not ok - judge-self-test mutant judge-ignores-control: not caught")
    }
  } finally { rmSync(copy, { force: true }); rmSync(dir, { recursive: true, force: true }) }
  process.exit(bad === 0 ? 0 : 1)
}
if (name === "--judge" || name === "--judge-control") {
  const [mutant, logPath, flag, controlPath] = process.argv.slice(3)
  const j = JUDGED[mutant]
  const usage = name === "--judge" ? "--judge <mutant> <log> --control <control-log>" : "--judge-control <mutant> <log>"
  if (j === undefined || logPath === undefined || (name === "--judge" && (flag !== "--control" || controlPath === undefined))) { console.error(`usage: ${usage}; mutants: ${Object.keys(JUDGED).join(", ")}`); process.exit(2) }
  /** The control's verdict: null when it passed, else the line that says why no verdict of its part counts. */
  const controlFails = (path) => {
    const text = readFileSync(path, "utf8"), c = verdictOf(text, j.check)
    return controlVerdict(text, j.check) === null && c.status === "ok" ? null : `not ok - control for ${mutant}: HARNESS ERROR, ${j.check} ${c.status === "not-ok" ? `failed unmutated: ${c.text.slice(0, 400)}` : c.text}`
  }
  if (name === "--judge-control") {
    const why = controlFails(logPath)
    if (why === null) { console.log(`ok - control for ${mutant}: ${j.check} passes unmutated`); process.exit(0) }
    console.log(why); process.exit(2)
  }
  const unjudged = controlFails(controlPath)
  if (unjudged !== null) { console.log(unjudged); console.log(`not ok - ${mutant}: HARNESS ERROR, no verdict: its control did not pass`); process.exit(2) }
  const v = verdictOf(readFileSync(logPath, "utf8"), j.check)
  if (j.expect === undefined) { console.log(`not ok - ${mutant}: HARNESS ERROR, ${j.check} has no words of its own for this defect yet; no verdict`); process.exit(2) }
  if (v.status === "harness") { console.log(`not ok - ${mutant}: HARNESS ERROR, ${v.text}`); process.exit(2) }
  const cut = v.status === "not-ok" ? (j.harness ?? []).find((h) => v.text.includes(h)) : undefined
  if (cut !== undefined) { console.log(`not ok - ${mutant}: HARNESS ERROR, ${j.check} was cut off ("${cut}"), no verdict: ${v.text.slice(0, 300)}`); process.exit(2) }
  if (v.status === "ok") { console.log(`not ok - ${mutant}: not caught, ${j.check} passed`); process.exit(1) }
  const hit = j.expect.find((e) => v.text.includes(e))
  const failed = readFileSync(logPath, "utf8").split("\n").filter((l) => /^not ok - /.test(l) && !/^not ok - per-part(:| |$)/.test(l))
  if (hit !== undefined && !Array.isArray(j.exact)) {
    // (no set recorded yet, ticket 171: judged by its check's words as before, and the set this run failed said, for the
    // landing that ran it to write into the entry in the same commit)
    const names = [...new Set(failed.map((l) => l.slice("not ok - ".length).split(": ")[0].trimEnd()))].sort()
    console.log(`ok - ${mutant} caught by ${j.check}: "${hit}" (recorded, not exact: no set was on record)`)
    console.log(`# ${mutant}: paste into its JUDGED entry: exact: ${JSON.stringify(names)}, recorded: ${JSON.stringify(logPath)}`)
    process.exit(0)
  }
  if (hit !== undefined) {
    // (the run fails exactly `exact`: each of them, and no other check)
    const named = (c) => new RegExp(`^not ok - ${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(:| |$)`)
    const missing = j.exact.filter((c) => !failed.some((l) => named(c).test(l)))
    const outside = failed.filter((l) => !j.exact.some((c) => named(c).test(l)))
    if (missing.length > 0 || outside.length > 0) { console.log(`not ok - ${mutant}: caught by ${j.check}, but not failing exactly its expected set: missing ${missing.join("; ") || "none"}; outside it ${outside.map((l) => l.slice(9, 80)).join("; ") || "none"}`); process.exit(1) }
    console.log(`ok - ${mutant} caught by ${j.check}: "${hit}", failing exactly ${j.exact.join(", ")}`); process.exit(0)
  }
  console.log(`not ok - ${mutant}: not caught by its words, ${j.check} failed otherwise: ${v.text.slice(0, 400)}`); process.exit(1)
}
const m = MUTANTS[name]
if (m === undefined) { console.error(`a mutant: ${Object.keys(MUTANTS).join(", ")}`); process.exit(2) }
// (src/shem-golem.ts, or the file a mutant names, relative to this script)
const file = new URL(m[2] ?? "../src/shem-golem.ts", import.meta.url)
const source = readFileSync(file, "utf8")
let mutated = source
{
  const made = applied(mutated, [[m[0], m[1]], ...(m[3] ?? [])])
  if (made.why !== undefined) { console.error(`${name}: its line is ${made.why} (the source changed)`); process.exit(1) }
  mutated = made.text
}
// (never in place, ticket 329: the command runs in a private copy of the package holding the edit)
const at = process.argv.indexOf("--")
if (at === -1 || at === process.argv.length - 1) { console.error(`usage: node scripts/receipt-retention-mutants.mjs ${name} -- <command ...>: the command runs in a private copy of the package with ${name} applied; a mutant is never applied in place (ticket 329)`); process.exit(2) }
const pkg = join(dirname(fileURLToPath(import.meta.url)), "..")
process.exit(runOnCopy(pkg, `golem-${name}`, new Map([[relative(pkg, fileURLToPath(file)), mutated]]), process.argv.slice(at + 1)))
