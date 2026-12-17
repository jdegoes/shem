---
id: 72
title: "shem restart tests recovery"
state: open
kind: feature
area: [core, provider-sqlite, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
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
