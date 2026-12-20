---
id: 77
title: "shem rollback and shem deployments pass through to the platform"
state: closed
kind: feature
area: [provider-cloudflare, provider-golem, docs]
assignee: agent (ticket 76)
created: 2026-12-16
updated: 2026-12-20
decisions: [495, 507, 511, 513]
resolution: fixed
closed_by: 25578a9c
---

## Problem

Both deploy targets keep versions and can roll back (`wrangler
versions`/`deployments`/`rollback`; Golem's `--revision`), each spelt
differently (research/shem-cli-landscape.md, Patterns 7).

## Expected

`shem deployments cloudflare|golem` lists deployments and `shem rollback
cloudflare|golem [to]` rolls back, passing through to the platform, with
Shem's own steps where needed (Golem: moving Shem's agents back to the
rolled-back revision). State is never rolled back: an actor whose snapshot
the earlier code cannot decode answers `Unavailable`, on both platforms, so
moving back is not possible past a snapshot change; say so.

## Plan

- After tickets 75 and 76.
- First check on Golem's local server whether an agent can be updated to an
  earlier revision than its own; the Spec's Golem rollback depends on it.

## Done when

- Tested where the platform's local tooling allows (Golem's local server);
  documented.

## Spec

Two commands, one spelling for what both platforms already keep: a
history of deployments and a way back to an earlier one
(research/shem-cli-landscape.md, Patterns 7). Each passes through to the
platform, with Shem's own steps only where Shem's providers need them.

Forms:

- `shem deployments cloudflare [--name <n>] [--json]` and `shem
  deployments golem [-L | -C | -E <env>] [--json]` list the deployments,
  newest first, marking the current one.
- `shem rollback cloudflare [<to>] [--name <n>] [--message <m>]
  [--dry-run] [--yes] [--json]` and `shem rollback golem [<to>] [-L | -C
  | -E <env>] [--skip-agent-updates] [--dry-run] [--yes] [--json]` make
  an earlier deployment current. `<to>` is a deployment as `deployments`
  prints it (a Wrangler version id, a Golem deployment revision); left
  out, the one before the current.
- As for `deploy` (tickets 75, 76), the provider word is required, and
  memory, SQLite and Cluster are refused, naming `shem serve`.

What each maps to:

- Cloudflare: `wrangler deployments list --json` and `wrangler rollback
  [<version-id>]` (with `--message`, which skips Wrangler's prompt). The
  Worker's name comes from `--name` or `wrangler.jsonc`, as in ticket 75.
- Golem: the environment's deployments (Golem's REST API, as
  scripts/deploy.mjs reads them) and `golem deploy --revision <n>`, which
  switches the current deployment and loads nothing while that code is
  still loaded (shem-golem's README). Then Shem's step: move Shem's
  actor agents to the rolled-back revision, as deploy's step 5 moves
  them forward, unless `--skip-agent-updates`.

What a rollback means for state: code goes back, state does not. Every
actor keeps the state it has. On Cloudflare each Durable Object adopts
the rolled-back code when it next starts; on Golem each Shem agent is
moved to it. Either way an actor whose snapshot the earlier code cannot
decode (its state Schema changed since) is not hosted and answers
`Unavailable`, naming it and why, as after a deploy. Moving back is not
possible past such a snapshot change; `rollback` says so on stderr,
naming each such actor it learns of, and the docs say it up front.

Outputs:

- `deployments`, default: one line per deployment, newest first: id,
  when (RFC 3339), and `current` on the current one, then the platform's
  message or version tag when it has one. `--json`: an array of
  `{"id":…,"created":…,"current":true|false,"message":…}`, with
  `revisions` (a component's revision per component) on Golem.
- `rollback`: stdout is the deployment now current, as one `deployments
  --json` entry (indented on a terminal, as every JSON answer); on Golem
  with `agents` as in `deploy golem --json` (`moved`, `skipped`,
  `failed`, and `undecodable` for actors whose snapshot the earlier code
  refused, when known). `--dry-run` prints the deployment it would make
  current, with `"dryRun":true`, and changes nothing.
- stderr: `shem:` lines for each step, the platform's own output, the
  state note above.

Confirmation: `rollback` changes what serves traffic, so it asks on a
terminal, `--yes` skips the question, and not on a terminal without
`--yes` it refuses (exit 2). `deployments` reads only and never asks.

Exit codes:

- 0: listed; or rolled back, and on Golem every agent moved or skipped.
- 1: the rollback failed: the platform refused it (on Cloudflare, a
  rollback across a Durable Object lifecycle change, which only the
  first deploy's migration is for Shem); or it took effect but some
  agent's move failed or some actor's snapshot does not decode (each
  named).
- 2: a usage mistake: the command line; no provider word or one without
  a platform; `<to>` names no deployment; `<to>` is the current one;
  not on a terminal without `--yes`; the platform's CLI missing.
- 3: the platform cannot be reached.
- 4: not authorized by the platform.

Per provider and mode: Cloudflare and Golem only. Neither command reads
the module (the provider word and the platform's config are enough), so
both work from a folder that has `wrangler.jsonc` or `golem.yaml` and no
built module. `--url`, `-H`, `--idempotency-key` and `--provider` are
refused. Golem's local server keeps deployments as the cloud does, so
both commands work with `-L`; Cloudflare has no local deployment
history, so there is no local form (Miniflare is not a target).

Refuses: the exit 2 cases; `--skip-agent-updates` on Cloudflare (there
is nothing to move); `--message` on Golem (no field for it: **to
verify**).

Open questions:

- Whether Golem allows updating an agent to an earlier revision than its
  own (a manual update from Shem's snapshot). **Unverified**; if it does
  not, `rollback golem` cannot move agents back at all, and must say
  that every actor made or moved since stays on the newer code, which
  the router's rule (never to an agent behind the current deployment)
  does not cover. To test on the local server before writing the
  command.
- Which Golem REST route lists an environment's deployments, and whether
  `golem` has a command for it (the landscape note names none).
- Whether rolling back on Golem needs the deploy's load hold when the
  earlier code is no longer loaded (a long-idle revision). **Inference:**
  yes, the same hold as ticket 76's, so a rollback never makes callers
  wait on a load.

## Use cases

- A developer whose deploy broke a method runs `shem rollback cloudflare
  --yes` and the previous Worker version serves again within seconds.
- A CI job, after a failed smoke test, runs `shem rollback golem -C --yes
  --json` and records which agents moved back and which actors cannot.
- A coding agent runs `shem deployments golem -L --json` to find the
  revision a bug appeared in, then rolls back to the one before it.
- An operator runs `shem rollback golem --dry-run` to see which
  deployment would become current before doing it.

## Help sketch

```text
DESCRIPTION
  make an earlier deployment current (wrangler rollback; golem deploy
  --revision), moving Shem's agents back on Golem; print it

USAGE
  shem rollback cloudflare|golem [flags] [<to>]

ARGUMENTS
  to string              a deployment as shem deployments prints it
                         (default: the one before the current)

FLAGS
  --name name            Cloudflare: the Worker (default: wrangler.jsonc's)
  -L, -C, -E env         Golem: the environment
  --message text         Cloudflare: the rollback's message
  --skip-agent-updates   Golem: leave Shem's agents on their revisions
  --dry-run              say which deployment would become current
  --yes                  do not ask before rolling back
  --json                 print the deployment as JSON

EXAMPLES
  shem deployments cloudflare
  5c1e2a90  2026-12-16T10:02:11Z  current  add reset
  0b7d44e1  2026-12-15T17:40:03Z           first deploy

  shem rollback cloudflare --yes --json
  {"id":"0b7d44e1-...","created":"2026-12-15T17:40:03Z",
   "current":true,"message":"first deploy"}
  shem: state is not rolled back: each actor keeps its state, and one
  whose state the earlier code cannot read answers Unavailable
```

## Acceptance criteria

1. On test.sh's throwaway Golem server, after two deploys of a test app
   (ticket 76), `shem deployments golem -L` lists both, newest first,
   the newest marked current; `--json` is valid against its schema
   (ticket 79).
2. `shem rollback golem -L --yes` makes the first deployment current,
   prints it on stdout, and an actor made after the first deploy answers
   with the first deployment's code (or, if Golem cannot move an agent
   back, the documented limit holds and is tested as documented).
3. A rollback across a state Schema change names the actor whose
   snapshot does not decode, on stderr and in `agents.undecodable`, and
   exits 1; that actor's calls answer `Unavailable`.
4. `--dry-run` changes nothing and prints the deployment it would make
   current with `"dryRun":true`.
5. `rollback` with `<to>` naming no deployment, or the current one, no
   provider word, `memory`, `--url`, `--skip-agent-updates` on
   Cloudflare, and no `--yes` off a terminal each exit 2 with one `shem:`
   line naming the cause.
6. With a fake `wrangler` on the path (a script recording its
   arguments), `shem deployments cloudflare --json` runs `wrangler
   deployments list --json` and `shem rollback cloudflare <id> --yes`
   runs `wrangler rollback <id>` with a message; their outputs map to the
   documented shapes. (A real rollback on a Cloudflare account: moved to
   ticket 98, decision 507.)
7. A platform that cannot be reached exits 3; refused credentials exit
   4.
8. guides/cli.md and both provider pages document both commands, that
   state is not rolled back, and the snapshot limit.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
  Expected now says state is not rolled back on either platform; Plan adds
  the Golem downgrade check first.
- 2026-12-17: ticket 79 (shem output-schema) is in: add `rollback`'s and
  `deployments`'s outputs (each `--json` document) to `OUTPUTS` in
  `code/shem/src/shem/cli/outputs.ts` in the same commit that adds the command
  (its stdout's Schema, `stdoutJson`, its stderr, a `passthrough` or `prompt`
  where it has one), documented in guides/cli.md's Output reference and copied
  to the website (`npm run output-schema` in shem-website). The tests enforce
  it: root.ts's `commandNames` does not compile without the entry,
  test/cli-output.ts (OUT1) fails on a command in the tree without one, and
  the checker every CLI capture runs (test/cli-capture.ts) fails on a line its
  entry does not describe. Use the shared `--json` flag (`(yield* root).json`;
  effect/cli refuses a command's own `--json` beside it) and `say(kind, text)`
  (errors.ts) for its own stderr lines. Ticket 79's criterion 6 (`deployments
  --json`, `rollback --json`) closes with this.
- 2026-12-17: the command must also add its line to Shem's skill,
  code/shem/skills/shem/SKILL.md (ticket 80), in the same commit:
  test/cli-skill.ts (SKILL2) fails when a command in the tree is not
  mentioned there as `shem <command>`, and SKILL3 runs every command line
  of its sh blocks against test/cli-app.ts with the exit code it states
  (exit 5's meaning joins the skill's exit codes with the first command
  that writes it).
- 2026-12-17: probed by the coordinator on a throwaway local server
  (Golem CLI and server 1.6.4; an Effect agent with snapshots, revisions
  0 and 1): a manual update of an existing agent to the earlier revision
  (`golem agent update <agent> manual 0`) succeeds and is applied, its
  state carried from the snapshot (the next call answered the old code
  with the count kept); an automatic one fails with UPDATE_REPLAY_FAILED
  once the agent's history differs (the agent stays put), and succeeds
  for an agent never called. `golem deploy --revision 0` alone moves the
  component's current revision but leaves existing agents on the later
  one; new agents start on the earlier. So `shem rollback golem` moves
  actors back by manual updates to the earlier revision, as the deploy's
  agent updates already do forward (the `<` filter in
  update-agents.mjs, after ticket 13's rewrite, becomes "not on the
  target").
- 2026-12-17: Cloudflare half built (an agent): `shem deployments
  cloudflare` and `shem rollback cloudflare` (`cli/deployments.ts`,
  `cli/rollback.ts`, each a parent with a `cloudflare` subcommand, so
  `golem` joins as a second one), through shem-cloudflare's deployer
  (`deployments`: `wrangler deployments list --json`; `rollback`:
  `wrangler rollback <id> --message <m> --yes`, flags checked against
  Wrangler 4.175.0); `Deployment` in outputs.ts; the skill, the guide,
  guides/cli.md and the Cloudflare provider page. Tests: core
  test/cli-rollback.ts (a fake deployer: criteria 4, 5, 7 and the
  question), shem-cloudflare test/cli-rollback.mjs (the stand-in
  Wrangler: criteria 4 to 7, the error mapping). Choices, within the
  spec: a deployment's `id` is the Worker version it serves (the one
  with most traffic; a split deployment adds `versions`), as `wrangler
  rollback` takes; `<to>` may be a unique start of four or more
  characters; left out, it is the latest earlier deployment serving one
  version whole, as Wrangler picks; `rollback`'s stdout is always JSON
  (the spec's Outputs), `--json` making its stderr lines JSON; `--dry-run`
  prints the target as listed (`current: false`) with `dryRun`; after a
  rollback the deployments are listed again for the one now current
  (else the target, marked current, with a note); the Worker's name
  falls back to package.json's, as for `deploy`; `--app`, `--target`
  and `--golem-server` are refused too (read nothing). Remaining: the
  Golem half (criteria 1 to 3, `deployments golem`, `rollback golem`,
  `--skip-agent-updates`, the Golem provider page of criterion 8), on
  ticket 13's branch; and a real rollback on John's Cloudflare account
  recorded here (criterion 6), alongside ticket 75's real deploy.
- 2026-12-17: the real rollback on a Cloudflare account (criterion 6's last
  sentence) moved to ticket 98 (decision 507); the Cloudflare half is done.
- 2026-12-19: `shem deployments golem` built (an agent, on the
  coordinator's word: the Golem half no longer waits on ticket 13).
  shem-golem's deploy library gains `deployments({ args, env, cwd })`.
  It reads Golem's REST API: `GET /v1/envs/{env}/deployments`, which
  the `golem` 1.6.5 binary names `list_deployments`, paged, then each
  deployment's components. It resolves to `{ environment, current,
  deployments }`, newest first, each deployment `{ revision, version,
  hash, created, components }`, and rejects with a `HistoryError`
  (`unreachable`, `unauthorized`, `none`, `failed`).
  The command (`cli/deployments.ts`, a second subcommand beside
  `cloudflare`) prints one line per deployment: its revision (the id,
  which `golem deploy --revision` takes), when or `-`, `current`, and
  its version label. With `--json` it prints an array of
  `DeploymentGolem` (`{id, created, current, message, revisions}`),
  added to outputs.ts with the Output reference and the website's
  schema; this is ticket 79's criterion 6 for `deployments golem`.
  It reads no module. A generated component's application is read
  with `-A .shem/deploy/golem/golem.yaml`, where `deploy golem` roots
  it, and on the local server the command first checks that a server
  answers. Exit codes: 3 Golem not reached; 4 credentials refused; 1
  another failure; 2 its usage mistakes; nothing deployed prints `[]`
  and a note.
  Choices within the spec:
  - Golem's `Deployment` (its CLI's output schema) has no creation
    time, so `created` is null unless the REST API gives one; the
    schema allows null.
  - `message` is the deploy's version label (null when empty).
  - `revisions` is `[{name, revision}]`, as `deploy golem --json`'s
    `components`.
  `rollback golem` still answers "not available yet": criteria 2 and
  3, and 13 of ticket 76, wait for ticket 102 (main-18).
  Tests:
  - core test/cli-deploy-golem.ts GD11 (a stand-in library: the lines,
    the JSON, the generated root, nothing deployed, exits 3, 4, 1 and
    the refusals);
  - test/cli-rollback.ts RB1 (only `rollback golem` is refused now);
  - shem-golem scripts/deploy-lib.mjs DL7 (`deployments()` against the
    stand-in REST API);
  - on a server, scripts/cli-deploy-generated.mjs CLI-DG3 (criterion
    1: both deployments listed, newest first and current, valid against
    the schema), written and waiting for main-18's Golem slot.

  The skill, guides/cli.md, the Shem guide and the Golem provider page
  document it.

- 2026-12-20: criterion 1 passed on a server, in main-18's deploy-part
  slot (`SHEM_GOLEM_PARTS=deploy`, Golem 1.6.4, a clean worktree at
  ce89fec9: 41 ok, 0 not ok): CLI-DG3 (both deployments listed, newest
  first and current, valid against the schema).
- 2026-12-20: `shem rollback golem` built (an agent; ticket 102's
  decision 513: no register, no ShemMover).
  - shem-golem's deploy library gains `rollback({ args, env, cwd, to,
    skipAgentUpdates })`. It checks `to` (default: the latest deployment
    before the current one) and switches the environment to it with
    Golem's REST switch (`PUT /v1/envs/{env}/current-deployment`, as the
    deploy's switch back; it loads nothing). Then it runs the deploy's
    move (update-agents.mjs, which now takes every agent not on the
    deployment's revision, so agents above it move back with manual
    updates from Shem's snapshot).
  - Criterion 3: after the move, each moved actor is asked for its
    `inspect` (`golem agent invoke ... inspect`). The invocation wakes
    the agent, so its queued update applies first, and `inspect` decodes
    the snapshot with the code it now runs. Each actor that code cannot
    read is named on stderr and in `agents.undecodable` (`{component,
    agent, actor, key, reason}`), and the rollback exits 1; its calls
    answer `Unavailable` (`StateUndecodable`). An actor that does not
    answer is named in `agents.failed`. The cost is one invocation per
    moved actor, on the admin path (approved by the coordinator;
    effect-golem's load-snapshot path has no hook that could record it
    without failing the update).
  - The command (`cli/rollback.ts`, a `golem` subcommand beside
    `cloudflare`): `[<to>] [-L | -C | -E <env>] [--skip-agent-updates]
    [--dry-run] [--yes]`. Its stdout is always the deployment now
    current, as a `deployments golem` entry with `agents`
    (`RolledBackGolem` in outputs.ts, each such actor an
    `Undecodable`); `--dry-run` prints the target with `dryRun` and
    changes nothing. Exit codes: 1 Golem refused the switch, an agent was
    left or an actor does not decode; 2 usage mistakes; 3 not reached; 4
    credentials refused.
  - Tests:
    - core test/cli-deploy-golem.ts GD12 (a stand-in library);
    - shem-golem scripts/deploy-lib.mjs DL8 (the library against the
      stand-in REST API and golem: the switch, the move back, a refusal,
      an undecodable actor, an inspect not answered,
      `--skip-agent-updates`, the mistakes);
    - on a server, scripts/cli-deploy-generated.mjs CLI-DG5 (code A,
      then code B with the counter's state a struct, then a rollback:
      `--dry-run`, exit 1 with B's actor in `agents.undecodable` and on
      stderr, A's actor answering with A's code, B's answering
      Unavailable, a user timer still ringing; criteria 2 to 4, and
      ticket 76's 13). It waits for the next slot.
  - Documented in guides/cli.md (with the Output reference), the Shem
    guide, the Golem provider page, the skill and shem-golem's README.

- 2026-12-20: criteria 2 to 4 passed on a server, in main-18's slot (Golem
  1.6.5, a worktree at 3cd55ed3, parts setup, old, deploy, guard and deploys:
  131 ok, 2 not ok, no G34; kept at
  `/private/tmp/shem-golem-failed/2026-12-20T13-01-33-884Z-53317`): CLI-DG5
  (`--dry-run` changing nothing and printing the target with `dryRun`; the
  rollback exiting 1 with B's actor in `agents.undecodable` and on stderr, its
  calls answering Unavailable; A's actor answering with A's code; the output
  valid against `RolledBackGolem`). CLI-DG3 (criterion 1) passed again. The
  two not ok are old-agents' (ticket 102's, known causes):
  `old-agent-served-on-old-code` waits for ticket 32 (decision 516), and
  `old-agents-moved-by-the-deploy` was the check's expectation, not the deploy
  (G43 on Golem 1.6.5; its fix is on branch `t102-old`). Neither touches this
  ticket's criteria. Every criterion is met: 1 (CLI-DG3), 2 to 4 (CLI-DG5,
  core GD12, shem-golem DL8), 5 (core RB1, GD12, test/cli-rollback.ts), 6 (the
  stand-in Wrangler, shem-cloudflare test/cli-rollback.mjs; the real account's
  run is ticket 98, decision 507), 7 (core GD11, GD12, test/cli-rollback.ts,
  the stand-in Wrangler) and 8 (guides/cli.md, both provider pages, the Shem
  guide). Closed.
