---
id: 72
title: "shem restart tests recovery"
state: closed
kind: feature
area: [core, provider-sqlite, provider-golem, docs]
assignee: agent (ticket 72)
created: 2026-12-16
updated: 2026-12-20
decisions: [495]
resolution: done
closed_by: ff022e02
---

## Problem

Durability is Shem's claim, and an agent should be able to test recovery on
demand, as `golem agent simulate-crash` lets it
(research/shem-cli-landscape.md, Patterns 9).

## Expected

With `shem serve` (ticket 56), `shem restart [--crash]` stops the provider
(abruptly with `--crash`: no finalizers, as a killed process) and starts a new
one over the same store, then reports what resumed (pending calls re-sent,
timers rearmed). On a Golem deployment, `shem restart <actor> <key>` passes
through to `golem agent interrupt` and `resume` (`simulate-crash` with
`--crash`), and says when Golem cut nothing: it ignores both for an idle
agent, and Shem's actor agents are idle between turns (shem-golem's README).
On cloudflare-local one actor's restart is its object's eviction; deployed
Cloudflare has no commandable eviction: said as a limit, as are memory and
Cluster.

## Plan

- An admin route on `serve` and `dev` only, not on deployments' routers.
- A crash kills the application where it runs (a process of its own), since
  an in-process stop cannot cut fibers that would go on writing; the port
  stays with `serve`.

## Done when

- A test crashes `serve` mid-call and sees the call finish after restart;
  documented.

## Spec

`shem restart` makes an application, or one actor, stop and start again
over what it has kept, on demand, so recovery can be tested when wanted
rather than waited for. Two forms:

- **`shem restart [--crash] --url <serve>`**: the whole application
  behind a `shem serve` or `shem dev` (tickets 56 and 58), through an
  admin route those two serve and no deployment's router has. Without
  `--crash` it stops as `serve` stops (finalizers run, pending work kept)
  and starts the same code over the same store. With `--crash` it stops
  as a killed process does: nothing more runs or is written, what the
  last turn had not saved is lost. A crash cannot be had inside the
  process that keeps serving (running fibers would go on writing), so
  the application runs where it can be killed. Either way the port and
  URL stay, requests during the restart wait for the new application,
  and the command returns once the new one answers.
- **`shem restart <actor> <key> [--crash]`**: one actor, where the
  provider can restart one (below).

Output and codes:

- **stdout** (JSON, as every answer): the whole application,
  `{"restarted":true,"crash":true,"ms":640,"kept":{"requests":2,
  "triggers":0,"timers":1,"functionCalls":1}}`, `kept` counting the work
  the new application found in the store and resumes
  (guides/durability.md: unfinished requests re-sent, triggers applied,
  timers and `triggerAt` calls armed, function calls run again). One
  actor: `{"restarted":true,"actor":"counter","key":"arg:{...}",
  "crash":false,"cut":true}`, `cut` false when the provider reports there
  was nothing running to cut (Golem, below).
- **stderr**: `shem:` messages and notes only.
- **A call in flight** at a restart is cut off: its `shem` client exits 3
  and prints its idempotency key; its work resumes in the new
  application (a submitted call's receipt attaches to its end), which is
  what a recovery test checks.
- **Exit codes.** 0 restarted (also `"cut": false`); 2 a usage mistake
  (no `--url` for the whole-application form, which needs a running
  `serve`; a server without the restart route, `shem: <url> is not a
  shem serve or dev (deployments have no restart route)`; the one-actor
  form where it is not offered; `serve --memory`, which keeps nothing to
  restart over; a key that is not a key); 3 the server cannot be reached,
  or the application did not start again (then the server answers as
  `dev` does after a failed start: 503 in plain text, until restarted
  again or stopped); 1 a pass-through command that failed (its message
  on stderr) or anything unforeseen.

On each provider:

- **sqlite** (under `serve`): the whole application, graceful or crash.
  One actor: not offered (one provider holds every actor; exit 2 saying
  to restart the application).
- **memory**: refused (exit 2): nothing is kept to restart over.
- **cloudflare-local** (ticket 57, under `serve`): the whole application
  is Miniflare stopped and started over its kept storage. One actor is
  an eviction of its Durable Object (`state.abort`, as shem-cloudflare's
  tests evict one: test/evicted-mid-call.mjs), which loses what the
  object had not committed; graceful and `--crash` are the same there.
- **Cloudflare deployed**: not offered; no eviction is commandable from
  outside without a route in the Worker (open question). Documented.
- **golem-local** (under `serve`): the whole application is the local
  Golem server stopped (killed with `--crash`) and started over its data
  folder. One actor passes through to the Golem CLI on the actor's agent
  (`Shem<D>` with `{ key }`, shem-golem's README): `golem agent
  interrupt` then `resume`, or `golem agent simulate-crash` with
  `--crash` (shem-cli-landscape.md, Golem).
- **Golem deployed**: the one-actor form only, with the environment as
  `shem deploy golem` takes it (`-L`, `-C`, `-E <env>`, ticket 76), not
  `--url`. A non-local environment needs `--yes` (else exit 2 saying
  what would be restarted); `--dry-run` prints the Golem command it would
  run and runs nothing.
- **A Golem limit, recorded by shem-golem's own runs** (README, Golem
  1.6.1): Golem ignores an interruption or a simulated crash of an idle
  agent, and Shem's actor agents are idle between turns (`deliver` never
  blocks), so restarting an actor between turns cuts nothing. `restart`
  says so (`"cut": false` and a note) rather than claiming a crash; a cut
  lands only on an agent mid-turn.
- **Cluster**: not offered (a runner is restarted by its host; killing
  one is the test, and its shards move: shem-cluster's README).
  Documented.

Open questions:

- How `kept` is counted: it needs the store queries `shem calls` (ticket
  67) uses; until then the whole-application answer may omit `kept`.
- Whether `"cut": false` should exit 0 or 1 for a recovery test that
  expected a cut; 0 is chosen as nothing failed.
- A per-actor eviction route in the Cloudflare Worker (an admin route on
  a deployment, needing a verifier, decision 487) would make deployed
  Cloudflare restartable; this ticket keeps admin routes off deployments.
- Whether the one-actor form on sqlite (drop the actor's host, restore it
  from its snapshot on next use) is worth a provider capability.

## Use cases

- A developer submits a slow call to `serve`, runs `shem restart --crash
  --url $SHEM_URL`, then attaches the receipt and sees the call's end:
  the claimed durability, shown.
- A coding agent writing a recovery test for a new actor type runs the
  call, crashes `serve` mid-turn, and checks the actor's state with
  `shem inspect` (ticket 66) after the restart.
- A CI job runs a script of calls and triggers, `shem restart --crash`
  between each step, and compares the final answers with a run without
  restarts.
- A developer on golem-local runs `shem restart counter null --crash`
  while a turn runs and watches it recover; between turns, the answer
  says nothing was cut.

## Help sketch

```text
DESCRIPTION
  stop and start the application behind shem serve (or one actor,
  where its provider can) over what it kept; print what resumed

USAGE
  shem restart [flags] [<actor> <key>]

ARGUMENTS
  actor key string     one actor to restart (golem, cloudflare-local);
                       leave out for the whole application (optional)

FLAGS
  --crash              stop as a killed process: no finalizers, no
                       last writes
  -L, -C, -E env       Golem: the environment, for one actor
  --yes                restart in a non-local Golem environment
  --dry-run            say what would be restarted; restart nothing

INHERITED FLAGS
  --url base           the shem serve or dev (default: $SHEM_URL)

EXAMPLES
  shem restart --crash --url http://127.0.0.1:8787
  # {"restarted":true,"crash":true,"ms":640,
  #  "kept":{"requests":2,"triggers":0,"timers":1,"functionCalls":1}}

  # serve runs on golem-local
  shem restart counter null --crash --url http://127.0.0.1:8787
  # {"restarted":true,"actor":"counter","key":"arg:","crash":true,
  #  "cut":false}
  # stderr: shem: note: the agent was idle; Golem cut nothing

  shem restart --url https://shem.example.com
  # stderr: shem: https://shem.example.com is not a shem serve or
  #         dev (deployments have no restart route)   (exit 2)
```

## Acceptance criteria

1. Given `serve` on sqlite with a call submitted that sleeps on a timer,
   `shem restart --crash --url <url>` exits 0 and prints
   `{"restarted":true,"crash":true,...}`; attaching the receipt then
   prints the call's result, and the call's side effect happened once per
   idempotency key.
2. A `shem call` in flight during `restart --crash` exits 3 with its
   idempotency key on stderr; its work completes after the restart.
3. Without `--crash`, finalizers run (a test Layer records its release);
   with `--crash`, they do not.
4. The port and URL are the same after a restart; `--ports-file` is not
   rewritten; `restart` returns only once the new application answers.
5. `kept` counts the unfinished requests, triggers, timers and function
   calls the store held (a test with one of each), once ticket 67's
   queries exist.
6. `restart` without `--url` exits 2; against a deployment's router it
   exits 2 with the "not a shem serve" line; against nothing listening,
   3.
7. Against `serve --memory`, exit 2; the one-actor form on sqlite exits 2
   naming the whole-application form.
8. A new application that fails to start after a restart: `restart`
   exits 3 and the server answers 503 in plain text until restarted
   again.
9. On cloudflare-local, the one-actor form evicts that actor's object and
   an in-flight call on it still hears its real end (as
   test/evicted-mid-call.mjs checks).
10. On golem-local, the one-actor form runs `golem agent interrupt` and
    `resume` (or `simulate-crash` with `--crash`) on the actor's agent,
    and reports `"cut": false` for an idle agent.
11. In a non-local Golem environment, without `--yes` it exits 2 and
    restarts nothing; `--dry-run` prints the Golem command and runs
    nothing.
12. `shem restart --help` prints the help above; `shem --help` lists
    `restart`.
13. guides/cli.md, the guide and the Durability guide document `restart`,
    and the Providers overview records the limits: memory, one actor on
    sqlite, deployed Cloudflare, Cluster, and Golem's idle agents.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent). Expected corrected: Golem ignores an
  interruption or simulated crash of an idle agent (shem-golem's README,
  Golem 1.6.1), so the pass-through reports when it cut nothing; one-actor
  restarts added for cloudflare-local (an object's eviction) and the
  graceful pass-through (`interrupt` then `resume`) for Golem.
- 2026-12-16: implemented: `code/shem/src/shem/cli/restart.ts` (the
  command), `cli/versions.ts` (dev's versions and forwarding, moved out
  of `dev.ts` and shared with `serve`, plus the restart route), tested
  by `test/cli-restart.ts` (RESTART1 to RESTART10, real `serve` and
  `dev` processes over `test/cli-app-restart.ts`). Met: 1, 2, 3, 4, 6,
  7, 8, 11, 12, 13. Not met yet: 5 (`kept` is omitted until ticket 67's
  store queries exist, as the spec allows), 9 (cloudflare-local runs
  under `serve` only with ticket 57's `--provider`), and 10 (the Golem
  pass-through is written, with its check
  `code/shem-golem/scripts/restart-actor.mjs`, not yet run: no Golem
  server slot). So the ticket stays in progress.
- 2026-12-16: how it is built. `serve` of a module now runs the
  application in a `shem serve` process of its own (a version, as `dev`
  runs each), told by its IPC channel, behind the process that holds
  the port and forwards each request: an in-process stop cannot cut
  fibers that would go on writing. The restart route is `POST
  /.shem/restart` (two segments, a shape no Shem route has, so no actor
  or function is shadowed), answered by the front of `serve` and `dev`
  only, every answer carrying `Shem-Restart: 1`, which tells it from a
  deployment's 404. `--crash` is SIGKILL to the version's process
  group; graceful is SIGTERM (serve's stop: finalizers run). A restart
  and a `dev` reload run one at a time. The front says each restart on
  its stderr (`shem: restarted after a crash in 0.4 s`).
- 2026-12-16: adjustments. An application given to `Cli.run` in place
  of a module still runs in `serve`'s own process (nothing to start
  again); its restart route refuses (exit 2). The one-actor form where
  it is not offered is answered 409 and exits 2, as the spec's exit
  codes say, not 501 and exit 5 (decision 501's code is left for the
  commands that land it). A version that exits on its own under
  `serve` leaves 503 until `shem restart` (dev: until the next good
  change), as `dev` already did. On a Golem environment, `-L`, `-C` and
  `-E <env>` are taken by `restart` itself (ticket 76 has not landed),
  passed to the Golem CLI as given; only `-L` counts as local, so `-E`
  needs `--yes` whatever its name. The agent id is shem-golem's
  (`Shem<Pascal>("<key>")`, a key past 512 bytes hashed), rebuilt in
  the CLI, which may not import the provider. Whether the agent is
  running is read first from `golem agent get --format json` (its
  `status`; the output's shape is unverified until the check runs):
  not `Running` gives `"cut": false` and the note. `--dry-run` on the
  `--url` form prints `{"restarted":false,"url":...,"crash":...}`.
- 2026-12-16: open questions chosen. `kept` omitted for now (above);
  `"cut": false` exits 0 (nothing failed, as the spec chose).
- 2026-12-16: ticket 57 met criterion 9: on `serve --provider
  cloudflare-local`, the one-actor form evicts the actor's Durable
  Object (`versions.ts` asks the version, on its `/.shem/evict`, which
  the front does not forward from outside; the launcher reaches the
  object through Miniflare's namespace and `state.abort`s it), and a
  call in flight on it hears its real end; the whole application is
  Miniflare stopped and started over `.shem/cloudflare/`, gracefully or
  killed. shem-cloudflare's test/cli-local.mjs CLI-CF5. The golem-local
  half waits on golem-local (ticket 57, on ticket 76).
- 2026-12-17: the first Golem run (S7) failed both restart-actor checks
  before reaching Golem: the script ran shem-golem's installed copy of
  shem's bin, which lacks the command's dependencies (Golem's install
  pins effect 4.0.0). It now runs the core's `bin/shem.mjs`, as
  doctor-url and mcp-url do; to be rerun in a Golem slot.
- 2026-12-17: verified on Golem by the coordinator (S7 of shem-golem's
  test:parallel at e8ce5e07, 152 ok): `restart-actor-idle` and
  `restart-actor-mid-turn` pass. Criteria 5 (`kept`, ticket 67) and the
  rest waiting on held tickets remain.
- 2026-12-17: criterion 5 met with ticket 67 (branch cli-inspection): the
  whole application's answer on a store carries `"kept": {"requests",
  "triggers", "timers", "functionCalls"}`, counted by the local provider as
  it resumes (`serve` passes it through its ports file). test/cli-calls.ts
  CALLS14 keeps an actor's request to a function, two timers and a function
  call at a time, and expects `{requests: 1, triggers: 0, timers: 2,
  functionCalls: 1}`. A kept trigger exists only between its write and its
  application (milliseconds on a live server), so the test seeds none; the
  count comes from the same resume path that re-sends it.
- 2026-12-19: criterion 10 built on golem-local (an agent, on the
  coordinator's word now that ticket 57 is done). A provider's run
  (`LocalRun`, cli/provider.ts) may offer `restartActor({ agent, crash
  })`. shem-golem's launcher (local.mjs) offers it on the server it
  deployed to, with the run's own manifest (`-A <.shem/local/golem/
  golem.yaml> -L`):
  - it reads `golem agent get --format json`;
  - then it runs `interrupt` and `resume`, or `simulate-crash`;
  - it resolves to `{ cut, status }`, where `cut` means the agent was
    `Running`.

  `serve`'s front (cli/versions.ts) names the agent as `shem restart
  -L` does: the id code moved to cli/golem-agent.ts and is shared by
  both. It asks the version on its eviction path, prints `shem:
  restarted <agent> in <s>` (and `: it was idle, so Golem cut
  nothing`), and answers `{"restarted":true, crash, actor, key, cut,
  ms}`. A Golem command that fails is a 503, so exit 3, naming it.
  Tests:
  - core test/cli-restart.ts RESTART11: a stand-in shem-golem beside
    the module covers idle, mid-turn with `--crash`, and a refusal;
  - shem-golem scripts/cli-local.mjs CLI-GL5: the launcher's
    `restartActor` against stand-in golem commands;
  - on a server, scripts/cli-local-golem.mjs CLI-GLS3: an idle
    counter's agent restarted gracefully and with `--crash`, `"cut":
    false`, its state kept.

  CLI-GLS3 waits for a Golem slot. The criterion is not met until it
  passes there.
  Documented in guides/cli.md, the Shem guide and the Providers
  overview.

- 2026-12-20: criterion 10 passed on a server, in
  main-18's deploy-part slot (`SHEM_GOLEM_PARTS=deploy`, one server at
  nice 19, Golem 1.6.4, from a clean worktree at ce89fec9: 41 ok, 0 not
  ok, no G34): CLI-GLS3
  restarted an idle counter's agent gracefully and with `--crash`
  (`"cut": false`), its state kept, through `serve --provider
  golem-local --golem-server`. Every criterion is met (5 with ticket
  67, 9 with ticket 57, 10 now): closed.
