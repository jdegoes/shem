---
id: 76
title: "shem deploy golem deploys an application as a Golem component"
state: closed
kind: feature
area: [core, provider-golem, docs]
assignee: agent (ticket 76)
created: 2026-12-16
updated: 2026-12-20
decisions: [495, 508, 511]
resolution: fixed
closed_by: 25578a9c
---

## Problem

Deploying a Shem application to Golem means hand-writing a component
(golem.yaml and an agent entry calling `host({ actors, functions })`, as
shem-golem's src/main.ts) and running the repository's `npm run deploy`
(scripts/deploy.mjs), which wraps `golem deploy` with what Shem needs: it
holds traffic until each changed component's new revision has loaded, falls
back to switching back and forward, checks the revision, and moves Shem's
actor agents to the new revision (ticket 13). John wants this shipped to
users, symmetric with Cloudflare's (decision 495).

## Expected

`shem deploy golem [-L|-C|-E env] [--plan] [--skip-agent-updates] [--entry
file] [--yes]`
generates the component from the module (manifest and agent entry, effect
pinned to the Golem Effect SDK's version), then runs Shem's Golem deploy,
shipped as part of the shem-golem package, and prints the router URL to use
with `--url`.

The two deploys are symmetric in shape (generate the platform's config and
entry from the module, then run the platform's one deploy command), but not in
what follows. Cloudflare runs a Durable Object's newest code the next time the
object starts, so `wrangler deploy` is all there is. Golem keeps each agent on
the revision it was created with until it is updated, and loads a revision's
code lazily on first use (minutes, on Golem 1.6.1 on macOS), so bare `golem
deploy` would leave actors on old code and make the first requests wait past
Golem's 60 s cut-off. Shem's Golem deploy adds the load hold and the agent
moves, so it is a larger command, not a pass-through.

## Plan

- Move scripts/deploy.mjs and its helpers (update-agents, deployment, the REST
  proxy) from repository scripts into the shem-golem package as a library and
  a `shem deploy golem` entry; keep the repository's `npm run deploy` as a
  thin wrapper.
- Component template: golem.yaml (app, components, environments `local` and
  `cloud`), the agent entry, permission cards (`npm run cards`).
- `--plan` maps to `golem deploy --plan`; `-L`/`-C`/`-E` pass through.
- Requires the `golem` CLI; say how to install it if missing.
- `shem rollback golem <revision>` (added from ticket 32's runs): switch the
  deployment to that revision, then move the agents to it with the deploy's
  own move. No revision register: ticket 32 removes `ShemDeployed`, whose
  readers were all decision 409's newest-code backstop, which ticket 102
  removes (decision 509). Built after ticket 32 lands.

## Done when

- shem-golem's test.sh deploys a generated test app with `shem deploy golem
  -L` to its throwaway server and calls it with `shem call --url`; a second
  deploy moves its agents.
- Documented in guides/cli.md and the Golem provider page, including why it
  does more than `golem deploy`.

## Spec

`shem deploy golem` turns the application module into a Golem component
and deploys it with Shem's Golem deploy, so that every other command
reaches it with `--url`. It has the same shape as `shem deploy
cloudflare` (ticket 75): generate the platform's config and entry from
the module, then run the platform's one deploy command. It differs in
what follows, because Golem keeps each agent on the revision it was made
with and loads a revision's code lazily: Shem's deploy holds traffic
until each changed component's new revision has loaded, falls back to
switching back and forward when it cannot hold, checks the revision, and
moves Shem's actor agents to it (shem-golem's README, Deploy; ticket 13).

Forms:

- `shem deploy golem [-L | -C | -E <env>] [--skip-agent-updates]
  [--entry <file>] [--yes] [--json]` deploys.
- `shem deploy golem --plan` generates the component and runs `golem
  deploy --plan`: it says what would change and changes nothing (no
  upload, no switch, no agent moves).
- `-L` (local), `-C` (cloud) and `-E <env>` pass through to `golem
  deploy`, as Golem names its environments
  (research/shem-cli-landscape.md, Golem). With none, Golem's own default
  applies, as for `golem deploy`.

Inputs:

- The module, found as every command finds it, without its provider
  (ticket 57); a module that includes its provider is refused. Until
  ticket 57 lands, `--entry <file>` names an agent entry the user wrote
  (as shem-golem's src/main.ts). The flag has the same name and meaning
  as ticket 75's.
- `golem.yaml` in the project folder (the nearest package.json's). When
  absent it is written once: the app name, one component for the
  application, environments `local` and `cloud`, the HTTP API deployment
  that serves Shem's router (the `ShemHttp` agent at `/shem`), and the
  component's environment for deleting helper agents (Golem's REST API
  URL and token). From then on it is the user's: never rewritten, only
  checked for the router's agent and path.
- Generated files (the agent entry calling `host({ actors, functions,
  http: "/shem", cleanup })`, the component's package.json pinning effect
  to the Golem Effect SDK's version, and its permission cards) go to
  `.shem/deploy/golem/`, rewritten on every deploy.
- The `golem` CLI, at a version shem-golem supports (1.6 today, the
  manifest's `manifestVersion`).

Outputs:

- stdout: the router's base URL, alone on one line (on the local server
  `http://shem.localhost:9006/shem` by default), so `export
  SHEM_URL=$(shem deploy golem -L --yes)` works. With `--json`, one
  object: `{"provider":"golem","environment":"local","url":…,
  "deployment":12,"components":[{"name":…,"revision":7}],
  "agents":{"moved":41,"skipped":false,"failed":[]},"held":true}`.
  `held` says whether traffic was held until the code loaded (`false`
  when the switch-back fallback ran, with its window in milliseconds as
  `window`).
- With `--plan`: stdout is Golem's plan as Golem prints it; `--json`
  gives `{"provider":"golem","plan":…}` with Golem's JSON plan inside
  (**to verify** that `golem deploy --plan` has a JSON form).
- stderr: each step as a `shem:` line (generated, building, uploading,
  loading revision N, switched, moving agents), Golem's own output passed
  through, every agent whose move Golem refused or failed with the
  reason, and the open-routes note (as ticket 75's).

Changes and confirmation: as ticket 75: on a terminal it asks, `--yes`
skips the question, and not on a terminal without `--yes` it refuses
(exit 2). `golem deploy` runs with its own `--yes`, since Shem asked
already. `--plan` never asks.

Exit codes:

- 0: deployed, the new code loaded and current, and every Shem agent
  moved (or `--skip-agent-updates`, said on stderr); or the plan printed.
- 1: the deploy failed: `golem deploy` failed; the new revision did not
  load and the earlier deployment is still current (stderr names the
  `golem deploy --revision <n>` that switches forward, as
  scripts/deploy.mjs does); or the deployment is current but some agent
  was refused or failed its move (each named; `--json` lists them in
  `agents.failed`). The component's build failing (for example, code that
  needs a newer effect than the SDK pins) is 1, with Golem's error.
- 2: a usage mistake: the command line; no module; a module with its
  provider; a `golem.yaml` without Shem's router; not on a terminal
  without `--yes`; `golem` missing or at an unsupported version (with how
  to install it); `-L`, `-C` and `-E` given together.
- 3: the application did not start (the component's initialization
  failed on Golem, such as a Layer that fails), or the Golem server
  cannot be reached (no local server running: say `golem server run`).
- 4: not authorized: Golem refused the profile's credentials.

Per provider and mode:

- Golem is the only target; `--provider` (ticket 57) and `--url`, `-H`
  and `--idempotency-key` are refused, as in ticket 75.
- Local and cloud differ only in Golem's environment. The router's URL on
  the cloud comes from the manifest's HTTP API deployment for that
  environment; with none declared, `deploy` exits 2 naming the missing
  entry.
- After a deploy, an actor whose snapshot no longer decodes is not
  hosted and answers `Unavailable`; a method removed answers 404 with
  `unavailable` (shem-golem's README, Deploy). A function worker running
  during the deploy finishes on the code it began with (a Golem limit,
  said in the docs).
- The first deploy of a revision can take minutes on Golem 1.6.1 on
  macOS, as Golem loads the code (shem-golem's README); `deploy` says so
  while it waits instead of looking hung.

Refuses: the exit 2 cases; `--plan` with `--skip-agent-updates` (nothing
moves on a plan).

Open questions:

- The helper-agent cleanup token on the cloud: locally the public local
  admin token works; on the cloud it must be the user's, from a secret.
  How `deploy` takes it (an environment variable named in the generated
  manifest) is to settle; a deploy without it must say so, not leave
  helper agents behind silently.
- As ticket 75: how a deployed router is protected, and how `host` takes
  the module's implementations (ticket 57).
- Whether `golem deploy --plan` has a JSON output (Golem's global
  `--format json` suggests it; unverified).
- Where `shem deploy golem` resolves its code: **inference:** from
  shem-golem in the project's dependencies, as ticket 75's from
  shem-cloudflare.

## Use cases

- A developer with the local Golem server running runs `shem deploy
  golem -L` and calls an actor with `shem call --url` on the printed
  router URL.
- A developer changes a method, deploys again, and an actor made before
  the change answers with the new code on its next call, with no step of
  their own.
- A CI job runs `shem deploy golem -C --yes --json` and fails the build
  when `agents.failed` is not empty or the exit code is not 0.
- A coding agent runs `shem deploy golem --plan` to see which components
  a change touches before deploying.
- A developer who deployed with `--skip-agent-updates` reads in the docs
  which actors keep old code and how the router moves the ones it
  addresses.

## Help sketch

```text
DESCRIPTION
  deploy the application to Golem as a component, loading the new code
  before traffic reaches it and moving Shem's agents to it; print the
  router's URL

USAGE
  shem deploy golem [flags]

FLAGS
  -L                     the local environment
  -C                     the cloud environment
  -E env                 a named environment of golem.yaml
  --plan                 say what would change (golem deploy --plan);
                         change nothing
  --skip-agent-updates   leave Shem's agents on their revisions
  --entry file           an agent entry you wrote, deployed instead of
                         one generated from the module
  --yes                  do not ask before deploying
  --json                 print the deployment as JSON

INHERITED FLAGS
  --app module           the application module (default: $SHEM_APP,
                         else "shem": {"app": ...} in the nearest
                         package.json)

EXAMPLES
  # deploy to the local server, then call it
  shem deploy golem -L --yes
  http://shem.localhost:9006/shem
  shem call counter null next --url http://shem.localhost:9006/shem
  1

  # as JSON
  shem deploy golem -L --yes --json
  {"provider":"golem","environment":"local",
   "url":"http://shem.localhost:9006/shem","deployment":12,
   "components":[{"name":"app:main","revision":7}],
   "agents":{"moved":41,"skipped":false,"failed":[]},"held":true}

  # what would change
  shem deploy golem -L --plan
```

## Acceptance criteria

1. Given a provider-less test app and no `golem.yaml`, `shem deploy golem
   -L --yes` on test.sh's throwaway server writes `golem.yaml` once and
   the component under `.shem/deploy/golem/`, deploys, prints the router
   URL on stdout and exits 0; `shem call --url` on that URL answers for
   every target of the test app.
2. A second deploy after a method change leaves `golem.yaml` byte for
   byte unchanged, moves every Shem actor agent made by the first
   (`agents.moved` counts them), and an existing actor answers with the
   new code.
3. During that deploy, a request sent through the router does not wait
   for the code's load (the hold), as scripts/deploy-check.mjs checks
   today for the repository's deploy.
4. `--skip-agent-updates` leaves the agents on their revision and says
   "agent updates skipped" on stderr; `--json` has `"skipped":true`.
5. `--plan` uploads nothing, switches nothing, moves nothing, and exits
   0.
6. An agent whose update Golem refuses (forced through a REST proxy, as
   `scripts/rest-proxy.mjs` does) makes the deploy exit 1, naming the
   agent and the reason on stderr and in `agents.failed`.
7. A new revision that cannot be loaded leaves the earlier deployment
   current, exits 1 and prints the `golem deploy --revision` command.
8. A module with its provider, no module, a `golem.yaml` without the
   router, `-L` with `-C`, `--plan` with `--skip-agent-updates`, not on a
   terminal without `--yes`, `golem` missing, and an unsupported `golem`
   version each exit 2 with one `shem:` line naming the cause.
9. No Golem server reachable exits 3 and names `golem server run`; a
   component whose Layer fails at initialization exits 3.
10. `--json` output is valid against its schema (ticket 79).
11. The repository's `npm run deploy` in shem-golem runs through the
    packaged library and its test.sh parts pass unchanged.
12. guides/cli.md and the Golem provider page document the command, the
    files it writes and owns, why it does more than `golem deploy`, the
    cloud token, and the exit codes; the Shem guide names it.
13. After `shem rollback golem <revision>`, an actor serves the
    rolled-back code once the move reaches it, and its user timers ring
    (checked on a server).

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
  Added `--entry` to Expected, as ticket 75's.
- 2026-12-16: ticket 78 left `deploy --target <name>` here (its
  criterion 10): after a deploy that is not `--dry-run`, call
  `recordDeployment(name, { url, provider: "golem" })` from
  `cli/targets.ts`, as ticket 75 does.
- 2026-12-16: ticket 57's golem-local waits on this ticket's component
  generation: `shem-golem/local` (`local.mjs`) checks the `golem` CLI
  and `--golem-server`, then stops (exit 3). An adapter like
  shem-cloudflare's `hostApp` is what the generated component needs to
  host a module without its provider.
- 2026-12-17: ticket 59's golem template (`shem init --provider
  golem`) waits on this ticket for two checks: its `shem call` with no
  flags on golem-local, and `shem deploy golem` against a local server;
  add them to shem-golem's test.sh beside `scripts/cli-init.mjs`. The
  template's own `effect` is the running shem's (the CLI needs 4.1), so
  the 4.0.0 pin is this ticket's generated component's.
- 2026-12-17: ticket 74's `shem check` waits here for golem-local: named
  in `--providers` it cannot start (exit 3, the other providers still
  reported), and `--providers all` leaves it out with a note
  (shem-golem's scripts/cli-local.mjs CLI-GL4). Once golem-local starts,
  add a check that it agrees with memory to that script.
- 2026-12-17: ticket 79 (shem output-schema) is in: add `deploy golem`'s
  outputs (its `--json` document beside `Deployed`, and its `step` lines) to
  `OUTPUTS` in `code/shem/src/shem/cli/outputs.ts` in the same commit that
  adds the command (its stdout's Schema, `stdoutJson`, its stderr, a
  `passthrough` or `prompt` where it has one), documented in guides/cli.md's
  Output reference and copied to the website (`npm run output-schema` in
  shem-website). The tests enforce it: test/cli-output.ts (OUT1) fails on a
  command in the tree without one, and the checker every CLI capture runs
  (test/cli-capture.ts) fails on a line its entry does not describe. Use the
  shared `--json` flag (`(yield* root).json`; effect/cli refuses a command's
  own `--json` beside it) and `say(kind, text)` (errors.ts) for its own stderr
  lines. Ticket 79's criterion 6 names `deploy`'s `--json` document.
- 2026-12-17: the command must also add its line to Shem's skill,
  code/shem/skills/shem/SKILL.md (ticket 80), in the same commit:
  test/cli-skill.ts (SKILL2) fails when a command in the tree is not
  mentioned there as `shem <command>`, and SKILL3 runs every command line
  of its sh blocks against test/cli-app.ts with the exit code it states
  (exit 5's meaning joins the skill's exit codes with the first command
  that writes it).
- 2026-12-17: the CLI side built (an agent): `shem deploy golem` in
  `cli/deploy.ts` (`-L`, `-C`, `-E`, `--plan`, `--skip-agent-updates`,
  `--entry`, `--yes`, `--json`, `--target`), golem.yaml's reader and the
  deploy's report in `cli/golem-deploy.ts`, its outputs
  (`DeployedGolem`, `LeftBehind`) in `outputs.ts`, the skill's line, the
  guide, guides/cli.md and the Golem provider page; "not available yet"
  removed. Tests: core test/cli-deploy-golem.ts (GD1 to GD9) over a fake
  deploy script and a fake `golem` on PATH; shem-golem
  `scripts/cli-deploy.mjs` (CLI-D1 to CLI-D6, criteria 1 to 6 and 9)
  written but not run, and not wired into test.sh, which is under edit
  on other branches: add `part deploy && { checked cli-deploy 4 node
  scripts/cli-deploy.mjs || fail=1; }` beside deploy-check after they
  merge. Adjustments, each the smallest faithful one:
  - scripts/deploy.mjs and update-agents.mjs are not moved (two other
    branches edit them): the command spawns `scripts/deploy.mjs` with
    its flags, as `npm run deploy` does, found beside `shem-golem/local`
    in the project's dependencies, and reads its lines (`shem-golem
    deploy:` and `shem-golem update-agents:`). The move into
    shem-golem's library (`shem-golem/deploy`) comes later as one
    mechanical commit, once those branches land; the command then calls
    the library and stops parsing text.
  - Generation is not built: no golem.yaml is written and nothing goes
    to `.shem/deploy/golem/` (the generated entry needs ticket 57's
    `hostApp`-like adapter, the plan's `generate`). The command deploys
    the components the project's golem.yaml declares; no golem.yaml is
    exit 2 saying generation is not available yet, and `--entry` is
    exit 2 likewise. A module, when one is found, is still refused if it
    includes its provider.
  - The router's URL is read from golem.yaml (a small reader of the YAML
    it uses): the environment's HTTP API deployment serving `ShemHttp`,
    its `domain`, or `subdomain` on the local server
    (`<sub>.localhost:<localServer.customRequestPort, from the manifest
    or its includes, else 9006>`) or the cloud
    (`<sub>.apps.golem.cloud`), with the path `/shem`. With no `-L`,
    `-C` or `-E`, the environment is Golem's default: `default: true`,
    else the first declared.
  - Exit 3 for no server: on the local server, the command checks first
    that `GOLEM_BUILTIN_LOCAL_URL` (else `localhost:9881`) answers
    `/healthcheck`; elsewhere a Golem line saying the connection was
    refused. Exit 4 from a Golem line saying 401 or unauthorized. Exit 3
    for a component whose Layer fails at initialization is not mapped
    yet: the script reports it only as a revision not loaded at its
    bound; it needs the library's typed errors.
  - Criterion 6 is implemented as the spec says: an agent left behind
    exits 1, each named on stderr (`left on its old code: ...`) and in
    `agents.failed` (`{component, agent, reason}`), whether the script
    exits 1 (today) or 0 (ticket 13's branch, which succeeds and reports
    the agent); the URL and the JSON are still printed. This awaits
    John's confirmation against ticket 13's decision.
  - `agents.moved` counts the updates asked (update-agents' "N updates
    asked"); ticket 13's `left[]` report changes those lines, so the
    counts are re-read once it lands.
  - `--plan` runs `golem deploy --plan` alone (not the script, whose
    steps after the deploy would run); with `--json`, `golem --format
    json deploy --plan`, its output parsed as JSON when it is (else kept
    as text): that Golem's plan has a JSON form is still unverified.
  - The cloud token: when the environment is not the local server and
    `SHEM_GOLEM_API_URL` or `SHEM_GOLEM_API_TOKEN` is unset, the command
    says so on stderr (the deploy's REST calls default to the local
    server's).

  Remains (so the ticket stays in progress): the library move; the
  generated component (golem.yaml once, `.shem/deploy/golem/`, cards;
  `--entry`); the Golem run of scripts/cli-deploy.mjs and its wiring in
  test.sh (criteria 1 to 7 and 9 on a server, 3 by deploy-check); the
  agent counts against ticket 13's `left[]`; exit 3 for a failing
  Layer; criterion 11 (`npm run deploy` through the library).
- 2026-12-17: scope added (main-18, from ticket 32's runs): `shem rollback
  golem <revision>` and criterion 13. A rollback done only through Golem
  leaves `ShemDeployed("current")` on the newer revision, so actors on the
  rolled-back revision hold their user timers until the next deploy. Built
  after ticket 32 lands.
- 2026-12-17: criterion 6 confirmed by John (decision 508): an agent left
  on its old code exits 1, named on stderr and in `agents.failed`, the URL
  and JSON still printed. ticket 13's deploy script, which exits 0 and
  reports the agent, leaves the exit code to the command.
- 2026-12-17: the generated component built (an agent): shem-golem's
  `hostApp` (`src/app-host.ts`, the module's actors and functions read
  from its Layer with a collecting provider, as shem-cloudflare's) and
  generator (`generate.mjs`, exported as `shem-golem/generate`), and
  `deploy golem`'s generated mode in `cli/deploy.ts`. With no
  golem.yaml and a module, golem.yaml is written once (the app named
  from package.json, environments `local` and `cloud`, one component
  with `dir: .shem/deploy/golem`, the router's local HTTP API
  deployment, the cleanup's REST API URL and the local token); a
  golem.yaml with a component in that folder has it generated on every
  deploy; one whose components have folders of their own is deployed
  as before. `--entry <file>` is generated as that component's entry
  (no cards). Findings that shaped it:
  - Golem's `templates: effect` build is rooted at the root golem.yaml's
    folder and manages that folder's package.json (effect pinned to
    4.0.0, its SDK and rollup added) and writes AGENTS.md, .agents/ and
    .claude/ there; built in the project it rewrote the project's effect
    4.1.2 to 4.0.0, which the `shem` command cannot run on. So the Golem
    application is rooted in `.shem/deploy/golem/`: its golem.yaml
    includes the project's (`../../../golem.yaml`) and `cards.yaml`, and
    the deploy runs there with `-A` its golem.yaml. A component cannot
    be split across includes, so the project's golem.yaml declares all
    of it.
  - The module imports `shem/cli` for `Cli.app`, which pulls in Node's
    command line (@effect/platform-node-shared); Golem's rollup cannot
    bundle it and takes no plugins. The module is bundled first with
    the generated folder's rollup, `shem/cli` resolved to its
    `cli/app.js` (as shem-cloudflare's esbuild alias does), effect and
    `node:` left external, into `src/app.bundle.js`.
  - The cards are made from `src/cards.ts`, its types stripped with
    Node's `stripTypeScriptTypes` (Node does not strip under
    node_modules), from the actors the CLI collects from the module.
  - The tsconfig has `noCheck`: the module's types come from effect 4.1
    and the SDK's from 4.0.0.
  Tests: core test/cli-deploy-golem.ts GD10 (and GD1's new refusals)
  over a stand-in generator; shem-golem scripts/cli-init.mjs
  CLI-INIT-GL2 (`shem deploy golem --plan` in the init'd application
  writes golem.yaml once and generates the folder, with a stand-in
  `golem`) and GL3 (the real `golem build` of it, no server). On a
  server, `scripts/cli-deploy-generated.mjs` (CLI-DG1, DG2: criteria 1
  and 2 for a generated application) is written, not yet run or wired
  into test.sh, as `scripts/cli-deploy.mjs`.
- 2026-12-17: `shem rollback golem`'s register writes held (main-18):
  decision 509 and ticket 102 remove the request-path mover and revision
  checks, and ticket 32 says what stays of `ShemDeployed`, so the register
  may shrink or go. Criterion 13 is built to whatever ticket 32 leaves.
- 2026-12-17: `shem rollback golem` needs no register (main-18, from
  ticket 32): ticket 32 removes `ShemDeployed` entirely, its readers being
  the newest-code backstop ticket 102 removes (decision 509). The command
  switches the deployment and uses the deploy's own move of agents. The
  Plan's line and criterion 13, both added today on the register's
  account, are rewritten for that design: criterion 13 was "sets each
  component's revision register; an actor's user timer set on the
  rolled-back revision rings, where a rollback through Golem alone leaves
  it held". Built after ticket 32 lands.
- 2026-12-18: criteria 1 and 2 passed on a throwaway Golem server for a
  generated application (`scripts/cli-deploy-generated.mjs`, CLI-DG1
  and DG2): `shem init agents --provider golem`, no golem.yaml, `shem
  deploy golem -L --yes --json` wrote golem.yaml, generated the
  component and deployed; `shem call --url` answered for the actor and
  the function; after a method change a second deploy left golem.yaml
  byte for byte unchanged, moved the actor, and it answered with the new
  code, its state kept. Golem registers the router's route under the
  domain golem.yaml gives (`agents.localhost:9006`), and the throwaway
  server listens on a port of its own, so the check calls through a
  proxy of its own that forwards with that Host. Wiring it and
  `scripts/cli-deploy.mjs` into test.sh's deploy part waits until
  tickets 32 and 13 land (both edit test.sh; main-18's ruling).
- 2026-12-18: `scripts/cli-deploy.mjs`'s first run on a server: CLI-D1
  to D4 and D6 passed (criteria 1, 2, 4, 5, 9 and 10 for a golem.yaml
  of the user's: deployed, called through the router, a second deploy
  moving the actor with traffic held, `--skip-agent-updates`, `--plan`
  changing nothing, no server exiting 3). CLI-D5 (criterion 6) failed
  in the test, not the command: its proxy refused updates of agents
  named `dpl(...)`, and Golem names them `ShemDpl(...)`, so nothing was
  refused and the deploy rightly exited 0. Fixed to `ShemDpl(`; its
  rerun waits for the deploy-part slot, with the test.sh wiring.
- 2026-12-18: CLI-D5 rerun on a server (main-18's slot): the deploy
  exited 1 with the refused `ShemDpl(...)` agent in `agents.failed`
  (criterion 6 holds). The check's last assertion read stderr as text;
  with `--json` each of shem's stderr lines is a JSON object
  (`{"shem","kind"}`, as core GD5 checks), so it now parses them.
  `scripts/cli-deploy.mjs` and `scripts/cli-deploy-generated.mjs` are
  wired into test.sh's deploy part after deploy-check (approved by
  main-18; tickets 32 and 13 resolve the conflicts). The deploy part's
  run then failed before them, at deploy-check, on Golem's G34 wedge
  (sighting 7 in the G34 report of golem-bug-reports-2026-12-16): the
  last agent instance was created at 14:55:01.93 and the last
  environment-state load came at 14:55:02.42; after that, 101 new agents
  (the hbtally probe last, at 14:55:15.82) logged their kv migration and
  were never created (g34sig.py). A phase of slow SQLite connection
  acquires before it (14:53:18 to 14:54:59) is context only. Kept at
  `/private/tmp/shem-golem-failed/2026-12-18T14-56-21-530Z-96472`. Main's
  deploy-check stays red until ticket 32 removes ShemMover and ticket 102
  the request-path moves; the deploy part's rerun waits for main-18's
  slot after tickets 32 and 13.
- 2026-12-19: the library move (an agent; decision 511). shem-golem's
  deploy is now `shem-golem/deploy` (`deploy.mjs`, with
  `update-agents.mjs`), and `deploy(options)` resolves to a typed
  result: `code`, `failure` (`stopped`, `did-not-start`, `unreachable`,
  `unauthorized`, `agents-left`, `failed`), `deployment`, `components`,
  `held` and `window`, `agents` (`moved`, `skipped`, `failed`) and
  `forward`. Its lines go through `out` and `err`, Golem's own to
  `golemOutput` when given, and an AbortSignal stands for a signal.
  `npm run deploy` (`scripts/deploy.mjs`), `scripts/update-agents.mjs`
  and `scripts/deployment.mjs` (now over the library's
  `currentDeployment`) are thin wrappers, so every script that spawns
  them runs as before. `scripts/rest-proxy.mjs` stays a script: it is
  a test fixture, not part of a deploy.
  `shem deploy golem` calls the library in process
  (`GolemDeployers` in place of `GolemDeployScripts`). `agents.moved`
  and `agents.failed` come from its result. The line reader is gone;
  `golemSays` reads Golem's own lines for `--plan`. An interruption
  stops the deploy as a SIGINT does and waits for it to end.
  golem-local's `deployLocal` calls the library too.
  Criterion 9's second half: `hostApp` throws "shem: the application
  did not start: ..." when the module's Layer fails as the component
  initializes. The library recognizes it in a mover's creation, in an
  agent read, in the reaper's answer, or in `golem deploy`'s own lines,
  and ends with 3 at once instead of at the 10-minute load bound. If it
  had switched back, it does not switch forward: the earlier
  deployment stays current, and the `golem deploy --revision` that
  switches forward is said. The command prints `shem: the application
  did not start on Golem: ...` and exits 3.
  Tests without a server:
  - core test/cli-deploy-golem.ts (GD1 to GD10, over a stand-in
    library; GD6 adds the did-not-start case and an interruption that
    waits for the deploy's end);
  - shem-golem's new scripts/deploy-lib.mjs (DL1 to DL6, in test.sh's
    setup part): `deploy()` against a stand-in `golem` and REST API, for
    the typed result, agents moved and refused, skipped, did-not-start
    from the reaper and from the build, unreachable when Golem's lines
    are read (golem's own code when inherited), an aborted signal, and
    the two wrappers.

  `SHEM_GOLEM_PARTS=setup bash test.sh` passes (61 oks). Not yet run on
  a server, waiting for main-18's slot: CLI-DG4 in
  scripts/cli-deploy-generated.mjs (a third deploy whose Layer dies:
  exit 3 at once, the deployment before it still serving) and criterion
  11 on a server (test.sh's parts through the wrapper, unchanged).
  Whether Golem runs the module's Layer at agent creation or in the
  build's pre-initialization is unverified; the library handles both.

- 2026-12-20: on a server, in
  main-18's deploy-part slot (`SHEM_GOLEM_PARTS=deploy`, one server at
  nice 19, Golem 1.6.4, from a clean worktree at ce89fec9: 41 ok, 0 not
  ok, no G34):
  - criterion 9: CLI-DG4 (a deploy whose Layer dies exits 3 at once,
    the deployment before it still serving);
  - criterion 11: the deploy part through the library (`npm run
    deploy` and `shem deploy golem`): deliver-stall, every deploy-check
    (held traffic, pool, signals, fails-forward, mover creation held)
    and CLI-D1 to D6 passed.

  Criterion 13 is built with `shem rollback golem` (ticket 77): the
  rollback switches the deployment, then runs the deploy's own move
  (update-agents.mjs, now moving every agent not on the deployment's
  revision, newer or older); no register, no ShemMover. Its check on a
  server is CLI-DG5 in scripts/cli-deploy-generated.mjs (an actor made
  after the first deploy answers with the rolled-back code, and a
  ticker's user timer still rings), which waits for the next slot.

- 2026-12-20: criterion 13 passed on a server, in main-18's slot (Golem 1.6.5,
  a worktree at 3cd55ed3, parts setup, old, deploy, guard and deploys: 131 ok,
  2 not ok, no G34; kept at
  `/private/tmp/shem-golem-failed/2026-12-20T13-01-33-884Z-53317`): CLI-DG5
  (after `shem rollback golem`, an actor made after the first deploy answers
  with the rolled-back code once the move reaches it, and a ticker's user
  timer still rings). The deploy part passed whole again on 1.6.5 (CLI-D1 to
  D6, CLI-DG1 to DG4, deploy-check, deliver-stall). The two not ok are
  old-agents' (ticket 102's, known causes): `old-agent-served-on-old-code`
  waits for ticket 32 (decision 516), and `old-agents-moved-by-the-deploy` was
  the check's expectation, not the deploy (G43 on Golem 1.6.5; its fix is on
  branch `t102-old`). Neither touches this ticket's criteria. Every criterion
  is met: 1 and 2 (CLI-DG1, DG2, CLI-D1, D2), 3 (deploy-check's held traffic,
  CLI-D2), 4 and 5 (CLI-D3, D4), 6 (CLI-D5, core GD5), 7 (core GD6,
  deploy-check's fails-forward), 8 (core GD1), 9 (CLI-D6, CLI-DG4), 10 (core
  GD3, CLI-D1), 11 (the deploy part through the library), 12 (guides/cli.md,
  the Golem provider page, the Shem guide) and 13 (CLI-DG5). Closed.
