---
id: 102
title: "An agent behind serves its old code until the deploy moves it; no request-path mover"
state: closed
kind: task
area: [semantics, provider-golem, deploy]
assignee: agent (ticket 76's, on the coordinator's word; main-18 approved)
created: 2026-12-17
updated: 2026-12-24
decisions: [509, 512, 513, 516]
resolution: fixed
closed_by: 6810ff9d
---

## Problem

Decision 509 supersedes decision 409's request-path backstop ("newest code
wins"). On Golem it costs `ShemMover` (one per stale actor a request reaches),
`ShemMoveLease`, the register read on every due user timer and REST reads in
a deploy's window (research/shem-golem-helper-audit.md, ShemMover). Ticket
32's branch also wedges Golem (G34's signature) in the old part, right after
old-agent-unmovable-503 creates 50 per-request movers, a regression against
main.

## Expected

- The guide, the website and the deploy docs: an agent behind serves on its
  old code until the deploy's move reaches it; the deploy still moves every
  agent, and decision 508 still holds (an agent left behind makes `shem
  deploy golem` exit 1).
- Golem: the mover, its lease and the request path's revision checks are
  removed, with their checks and mutants. What stays of `ShemDeployed` is
  only what the deploy itself needs, stated.
- The old part passes on Golem.

## Done when

- No `ShemMover` or `ShemMoveLease` agent exists after a deploy with work in
  flight (a check counts agent types).
- shem-golem's suite, old part included, passes.

## Log

- 2026-12-17: done on ticket 32's branch (2f9d9790): `ShemMover`,
  `ShemMoveLease` and `ShemDeployed` are removed entirely (decision 559,
  provisional number), along with the request path's revision checks, the
  actors' timer hold, `NotMoved` and `RevisionUnknown`, and their checks
  and mutants (unmovable, move-guard, held-wake, register-check,
  register-load, current-code-check, rest-proxy, DG13). The deploy needs
  no register: it loads a revision with a throwaway `ShemLog`
  (decision 561) and moves agents with update-agents. The agent-type
  count asked for above is stronger here: agent-types.mjs and q-gate
  rule 15 refuse any definition of those types, each with a mutant
  that puts one back. old-agents.mjs checks that an agent behind serves
  on its old code and that the deploy moves it. The ticket closes once
  ticket 32's clean full run passes the old part.
- 2026-12-19: built (decision 513). In src/shem-golem.ts:
  - The router no longer moves: `current` and `moved` became
    `inboxFor`, which only reads whether the agent's code answers a
    pool inbox.
  - `deployed` and `revisionOf` (the request path's reads of the
    current deployment) are gone, and so is the 503 `NotMoved`.
  - `ShemMover` is reduced to the deploy's loader: one method,
    `revision`; its move, retire, resume and oplog reading are gone.
    The deploy (deploy.mjs) recognises it by either description.
  - `MOVE_BUDGET` is now `REQUEST_BUDGET`. `RESUME_RESERVE`,
    `MOVER_TRIES` and `OPLOG_PAGES` are gone.

  There is no lease or register to remove on main: `ShemMoveLease` and
  `ShemDeployed` were only on ticket 32's branch.
  Checks:
  - `move-guard.mjs` is removed (test.sh's guard part keeps
    `handover-prompt`).
  - `old-agents.mjs` is rewritten:
    - `old-agent-served-on-old-code`, `old-router-call-ends`;
    - `no-movers`, the Done-when count;
    - `old-agents-moved-by-the-deploy`;
    - then the moved agents' `old-agent-caller-gone-then-end` and
      `old-receipt-reattach-interrupted`;
    - the settler checks are kept.
  - `deploys.mjs` DG13 now checks that an agent left behind is served
    on its old code, with no ShemMover made, until the deploy's move.
  - parallel-names.txt is updated.

  Docs:
  - the guide's and the website's Deploys say the guarantee on every
    provider (decision 512), and the core, Cloudflare and Cluster deploy
    tests' names no longer say "newest code wins";
  - the Golem page and shem-golem's README are updated.

  Setup part and the single core test run; the Golem parts (old,
  deploys) wait for a slot.
- 2026-12-20: Golem parts (old, deploys, guard) run on main-18's slot
  (Golem 1.6.4, a worktree at 5c389576): 9 ok, 5 not ok, no G34. Kept
  at `/private/tmp/shem-golem-failed/2026-12-20T02-21-16-232Z-18282`.
  - `old-agent-served-on-old-code`: a finding. The current router does
    not serve an agent of the revision before tickets 20 and 26. The
    agent (`ShemAlarmrun`, revision 1) served the ring and answered by
    completing the router's promise (`complete_promise` returned
    `completed: true`). The router, which gives an agent without pool
    methods an inbox of its own, waits on that inbox and never answered
    (90 s). The mover had hidden this by moving the agent first. Sent
    to main-18 through the coordinator, (a) recommended: the router also
    awaits the promise for such an agent. The router waits for that
    answer.
  - `old-agents-moved-by-the-deploy`: the check's expectation was wrong.
    Golem refuses to update run+7, left in `complete_promise` to a gone
    router, and decision 508 makes the move exit 1, naming it. It now
    expects exit 1 with run+7 named as refused and run+1 as not moved,
    and every other agent moved.
  - `handover-prompt` (guard part): its deploy exited 1 because Golem
    refused to update old-agents' hung run+1, left on the server.
    old-agents.mjs now deletes its own wedged agents after its checks,
    so later parts deploy onto a clean environment.
  - `deploys`, `deploys-restored`: the run's worktree lacked
    shem-cloudflare's node_modules (`npm run cards` found no esbuild).
    The next run's worktree will have every package's.
  - ok: DG12, `old-router-call-ends`, `no-movers`,
    `old-agent-caller-gone-then-end`, `old-receipt-reattach-interrupted`,
    the settler-watch checks, `run-agents-deleted`.

- 2026-12-19: merged into ticket 32's branch (the coordinator's ruling, for
  John to confirm): the branch's version stands. `ShemMover` is gone
  entirely, main's loader-only `Mover` type included; the deploy loads
  a revision with a throwaway `ShemLog`, one helper type fewer. The
  branch's old-agents.mjs and deploys.mjs checks replace main's
  rewrite of them, which checked the same guarantee.
- 2026-12-20: main's 2026-12-20 old-agents.mjs changes (expecting the
  move to exit 1 naming run+7 and run+1, and deleting its wedged agents)
  merged into ticket 32's branch, whose old-agents.mjs stands: it
  checks an app revision falling behind (decision 566) and leaves no
  wedged agent. The hang main found at an agent from before tickets 20
  and 26 is what decision 516 rules on; the branch's typed refusal
  (decisions 569 and 570) answers it, confirmed in the branch's full
  window.
- 2026-12-20: Golem parts on main-18's slot (Golem 1.6.5, a worktree at
  3cd55ed3, parts setup, old, deploy, guard and deploys: 131 ok, 2 not ok, no
  G34; kept at
  `/private/tmp/shem-golem-failed/2026-12-20T13-01-33-884Z-53317`). Deploys
  (DG1 to DG13, deploys-restored included), guard (`handover-prompt`), the
  deploy part and old-agents' other checks passed. Two not ok, both
  old-agents':
  - `old-agent-served-on-old-code`: decision 516 (John): across a wire-format
    change a request to an agent of the older format gets an immediate typed
    refusal, and no router reads the old format. The refusal is on ticket 32's
    branch, so this check is earned in ticket 32's full window and this ticket
    closes with 32's landing.
  - `old-agents-moved-by-the-deploy`: run+1 was refused too (500
    INTERNAL_PREVIOUS_INVOCATION_FAILED), not "not yet on revision". The
    check's expectation was wrong, not the move. From the server log (ANSI
    stripped; the agents' oplogs went with old-agents' own cleanup): run+1's
    last call came through the old router (`ShemHttp`, component revision 0),
    which Golem interrupted at 12:35:08.49 when `hang()` left it. At
    12:35:09.76 run+1's old code completed that router's promise, and Golem
    failed the invocation with no retry: "Recovery decision for Error { error:
    InvalidRequest("An ephemeral agent cannot accept another invocation or be
    resumed") ... } retries: None". Every later update of it is refused. run+7
    went the same way at 12:35:19.83; `hang()` makes both the same way, so the
    earlier log line's "run+1 as not moved" was an assumption, read from a
    not-ok cut to its last 600 characters. The 1.6.4 run kept at
    `/private/tmp/shem-golem-failed/2026-12-20T02-21-16-232Z-18282` shows the
    same for its run+1 and run+7 (failed 02:16:02 and 02:16:12, updates
    refused 02:18:23). Classified as a test problem over Golem's G43, in a
    newer form: on 1.6.1 `complete_promise` never returned; on 1.6.4 and 1.6.5
    the completer's invocation fails for good. G43 in the bug package has this
    evidence (not sent).
  - The fix (approved through the coordinator; main-18: on a branch, landed
    after ticket 32), branch `t102-old` at 76af7897, pushed: old-agents.mjs
    expects run+1 and run+7 both refused with that cause and the move to exit
    1 (decision 508), and adds the case of an agent in a long-running call of
    its own: run+8 runs `alarmrun.work` (a new method: its own computing for
    150 s, no timer, so Golem has it Running) through the old router, traffic
    rolled back for the call and forward again once it is in run+8's oplog.
    The move must name it alone as not yet on revision, `(Running)`, and leave
    it on its revision. test.sh passes the old phase's two deployments to the
    check. Its setup part and Golem run come in the first slot after ticket 32
    lands (no test suites or servers during 32's window).

- 2026-12-20: `t102-old` rebuilt on main-18's word on ticket 32's tree
  (origin/receipt-retention-merge-safety at 765aaf1a), now 3322bd0f. Ticket
  32 rewrote old-agents.mjs: the earlier build is the same Shem with other
  user code (decision 566), so it makes no hung agents of before ticket 26
  and no old router is called, and the G43 expectation of 76af7897 went with
  them (G43 stays reported). What remains is the busy case: a third agent of
  the earlier build runs `alarmrun.work` (120 s of its own computing,
  submitted just before the move), and the move must name it alone as not
  yet on revision `(Running)` (mutant `late-unnamed`);
  `old-agent-busy-moved-after-its-call` checks it moves and answers once the
  call ends. shem-golem's type-check and `node --check` pass at nice 19; its
  Golem run comes in the first slot after ticket 32 lands. t67-on-32 is
  rebased onto the same commit too (17405373), core built and shem-golem
  type-checked clean.

- 2026-12-20: this ticket's last piece rides in ticket 32 (main-18's
  ruling). Branch `t102-old` at 3322bd0f, on ticket 32's tree (765aaf1a):
  old-agents.mjs keeps an agent of the earlier build busy in `alarmrun.work`
  through the deploy's move, which must name it alone as not yet on revision
  `(Running)` (mutant `late-unnamed`), and
  `old-agent-busy-moved-after-its-call` checks it moves and answers once its
  call ends. shem-golem's type-check, `node --check` and `bash -n test.sh`
  pass at nice 19. Ticket 32's lead merges the branch into 32's, its Golem
  run happens in 32's window, and this ticket closes in the same push that
  lands 32 on main, with its old-part case (decision 516).
- 2026-12-24: closed with ticket 32's landing on main (6810ff9d, decision
  710), with its old-part case (decision 516): the old part, rerun alone
  on 7ebf63e5 after full-main-1's G32 abort, passed (89 ok), its
  old-agent-busy checks included, and the deploy and deploys parts passed
  in full-main-1.
