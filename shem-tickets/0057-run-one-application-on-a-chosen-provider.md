---
id: 57
title: "Run one application on a chosen provider (--provider)"
state: closed
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cloudflare, provider-golem, docs, tests]
assignee: agent (ticket 76)
created: 2026-12-16
updated: 2026-12-19
decisions: [495]
resolution: fixed
closed_by: 8e416291
---

## Problem

`Cli.app(definitions, layer)` takes a Layer that already includes its
provider, so an application is tied to one provider and checking a behaviour
on another means writing another module. Differences between providers are
bugs (code/AGENTS.md), and a coding agent checking one needs to run the same
call on each. John accepted changing the module's shape for this (decision
495).

## Expected

An application module can leave the provider out: `Cli.app(definitions,
implementations)`, where `implementations` provides every listed actor type
and function given a `ShemProvider`. Commands take `--provider
memory|sqlite[:file]|cloudflare-local|golem-local` (default memory in process,
sqlite for `serve` and `dev`), and a module that does include its provider
keeps working (`--provider` is then refused, and `$SHEM_PROVIDER` and
package.json's `provider` are ignored for it). With `--url`, `--provider` is a
mistake: a deployment runs on its own provider.

## Plan

- Types: a second `Cli.app` form whose Layer requires `ShemProvider` (and
  nothing else); `App` records which form. Keep the compile-time check that
  every definition is implemented.
- memory and sqlite: provide `ShemProvider.memory`, or `persistent` over
  `sqliteStore(file)` (default `.shem/store.db`).
- cloudflare-local: bundle the module into a Worker entry (`host({ actors,
  functions })`, as ticket 75 generates) and run it on Miniflare with the
  binding `SHEM` to `ShemActor`, compatibility date and flags as
  shem-cloudflare's tests; requests go to Miniflare's fetch. Packaged from
  what shem-cloudflare's tests do (test/miniflare-temp.mjs).
- golem-local: start a throwaway local Golem server (shem-golem's
  scripts/golem-server.mjs), build and deploy the generated component (ticket
  76), call its router. Slow (tens of seconds): say so, and reuse a server
  given by `--golem-server <url>`.
- Cluster is not offered at first (it needs runner processes); say so.
- `$SHEM_PROVIDER` as the fallback, and package.json's `"shem": {"provider"}`.

## Done when

- A test app with the provider left out runs `call`, `create`, `submit |
  attach` and `trigger` on memory and sqlite in test/cli.ts, and on
  cloudflare-local in shem-cloudflare's tests; golem-local in shem-golem's
  test.sh.
- Type tests: a provider-less Layer missing an implementation does not
  compile; one with a provider plus `--provider` is refused at run time with
  exit 2.
- The guide and guides/cli.md document both module forms and `--provider`,
  with each provider's limits.

## Spec

Two module forms, each named by its form:

- **With its provider** (today): `Cli.app(definitions, layer)`, the Layer
  providing `ShemProvider`, every listed actor type and every listed
  function. The application always runs on that provider.
- **Without its provider**: `Cli.app(definitions, implementations)`, a
  Layer that provides every listed actor type and function and requires
  `ShemProvider` and nothing else. A missing implementation, or any other
  requirement, does not compile, as today. The command chooses the
  provider.

`--provider <name>` chooses it, on every command that runs the application
(`call`, `trigger`, `submit`, `attach`, `create`, `serve`, `dev`, and later
ones such as `try`): `memory`, `sqlite` (the store `.shem/store.db` beside
the package.json that names the app, else in the working folder),
`sqlite:<file>`, `cloudflare-local`, `golem-local`. The choice is the
flag, else `$SHEM_PROVIDER`, else package.json's `"shem": {"provider"}`
(the order `--app` uses), else `memory` in process and `sqlite` for
`serve` and `dev`. `list` reads definitions only, so the provider does not
change it.

- **Output.** Nothing new on stdout: a command prints and exits on every
  provider as on memory, so the same command run on two providers differs
  only in fresh keys and handles. Any other difference is a bug
  (code/AGENTS.md), which `shem check` (ticket 74) is for. stderr gets a
  `shem: note:` line where a provider keeps less than the call implies
  (memory today; golem-local without `--golem-server`).
- **memory**: as today, nothing outlives the command (the existing note).
- **sqlite**: keys, receipts, triggers and timers kept in the file; a
  timer fires only while some command or `serve` runs the application
  (guides/cli.md). A file held by a `serve` is refused with its URL
  (ticket 56).
- **cloudflare-local**: the module bundled as a Worker (`host({ actors,
  functions })`, the entry ticket 75 generates) and run on Miniflare, as
  shem-cloudflare's tests run it (binding `SHEM` to `ShemActor`, its
  compatibility date and flags), Durable Object storage kept in
  `.shem/cloudflare/` so keys outlive a command as on sqlite. Alarms fire
  only while Miniflare runs (a command, or `serve`). Needs implementations
  a Worker can host: one that uses Node-only modules fails to bundle,
  which is "the application did not start" (exit 3), naming the import.
- **golem-local**: the module generated as a Golem component (ticket 76)
  and deployed to a local Golem server: a throwaway one started for the
  command (`golem server run` on free ports, as shem-golem's
  `scripts/golem-server.mjs`), slow (tens of seconds) and keeping nothing
  past the command, said in a note; or `--golem-server <url>`, a running
  local server reused, the component deployed when it changed, state kept
  there. Needs the `golem` CLI, and implementations that run on the
  Golem Effect SDK's effect (4.0.0 today); without either, exit 3 naming
  what is missing.
- **Cluster**: not offered (`--provider cluster` is a mistake, exit 2,
  saying to run shem-cluster runners and use `--url`); see open questions.
- **With its provider**: `--provider` is refused (exit 2): `shem: this
  module's Layer includes its provider; leave it out, Cli.app(definitions,
  implementations), to choose one`. `$SHEM_PROVIDER` and package.json's
  `provider` are defaults, so they are ignored for it, with a `shem:
  note:` line.
- **With `--url`**: `--provider` is a mistake (exit 2): a deployment runs
  on its own provider. The defaults are ignored.
- **Exit codes.** 2 an unknown name (the names listed), `sqlite:` with an
  empty file, the two refusals above, `cluster`; 3 the chosen provider
  could not start (Miniflare or `golem` missing, a bundle or deploy that
  fails, `--golem-server` unreachable) or the Layer failed on it; else as
  the command's.

Open questions:

- Cluster in process: one shem-cluster runner over a SQLite file
  (`runner(options)`) may be enough for a `cluster-local`; the ticket's
  "needs runner processes" was not re-checked against that Layer.
- Whether cloudflare-local's bundle is cached between commands (by the
  module's content) to keep a command's start short; how long a Miniflare
  start takes was not measured.
- Whether `golem-local` without `--golem-server` should be refused for
  one-shot commands (it keeps nothing and takes tens of seconds) and
  offered only with `serve`.

## Use cases

- A developer who found a bug on Cloudflare reruns the failing command
  with `--provider cloudflare-local`, then with `--provider sqlite`, to
  see whether it is the provider's or the application's.
- A coding agent asked to check that a new method behaves the same
  everywhere runs `shem call ... --provider memory`, `sqlite`,
  `cloudflare-local` and `golem-local --golem-server <url>`, and compares
  stdout and exit codes (or uses `shem check`, ticket 74).
- A CI job sets `SHEM_PROVIDER=sqlite:/tmp/ci.db` and runs a script of
  `shem` commands whose created keys must outlive each command.
- A team writes `"shem": {"app": "./dist/app.js", "provider": "sqlite"}`
  in package.json, so `shem call` keeps state with no flag.
- `shem serve --provider cloudflare-local` gives a local server with the
  Durable Object semantics, for tests that should see them.

## Help sketch

```text
DESCRIPTION
  call an actor's method or a function; print the result

USAGE
  shem call [flags] <target> [<key method argument...>]

INHERITED FLAGS
  --app module         the application module (default: $SHEM_APP,
                       else "shem": {"app": ...} in package.json)
  --provider name      run on: memory, sqlite, sqlite:<file>,
                       cloudflare-local, golem-local (default:
                       $SHEM_PROVIDER, else "shem": {"provider": ...},
                       else memory; sqlite for serve and dev); only
                       for a module without its provider
  --golem-server url   golem-local: a running local Golem server
  --url base           call a deployment (default: $SHEM_URL)
  --header, -H 'Name: value'
                       send a header with --url (repeatable)

EXAMPLES
  # the same call on two providers
  shem call counter '{"start":0}' add by:=2 --provider sqlite
  # 2
  shem call counter '{"start":0}' add by:=2 \
    --provider cloudflare-local
  # 2

  # a module that includes its provider
  shem call counter null next --provider sqlite
  # stderr: shem: this module's Layer includes its provider; leave it
  #         out, Cli.app(definitions, implementations), to choose one
  #         (exit 2)
```

## Acceptance criteria

1. `Cli.app(definitions, implementations)` compiles for a Layer that
   requires only `ShemProvider`; one missing an implementation, or
   requiring anything else, does not (type tests).
2. `Cli.app(definitions, layer)` with its provider works unchanged; every
   existing test/cli.ts case passes.
3. For a provider-less test app, `call`, `create`, `submit | attach` and
   `trigger` print and exit the same on memory and sqlite (test/cli.ts),
   on cloudflare-local (shem-cloudflare's tests) and on golem-local
   (shem-golem's test.sh), keys and handles aside.
4. With `--provider sqlite`, a key `create` printed is called by a later
   command; with `memory`, the existing note is printed.
5. `--provider sqlite:<file>` uses that file; `sqlite` alone uses
   `.shem/store.db` beside the package.json naming the app.
6. The choice follows flag > `$SHEM_PROVIDER` > package.json
   `"shem": {"provider"}` > the command's default (a test per step).
7. `--provider` with a module that has its provider exits 2 with the line
   above; `$SHEM_PROVIDER` with it is ignored with a note.
8. `--provider` with `--url` exits 2; an unknown name exits 2 listing the
   names; `cluster` exits 2 pointing at runners and `--url`.
9. cloudflare-local with an implementation importing a Node-only module
   exits 3 naming the import; with Miniflare absent, exit 3.
10. golem-local without the `golem` CLI, or with `--golem-server` not
    answering, exits 3 saying which; without `--golem-server` it prints
    the note that nothing is kept.
11. `serve --provider cloudflare-local` and `serve --provider golem-local`
    answer `--url` commands as `serve` on sqlite does.
12. The guide and guides/cli.md document both module forms, `--provider`
    and its defaults, and each provider's limits; the Providers overview
    links them.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent). Expected now says where the defaults are
  ignored and that `--provider` is refused with `--url`.
- 2026-12-16: ticket 78 (named targets) left two parts here: a target
  without `url` runs in process on its `provider` (78's criterion 8;
  `whereOf` in `cli/transport.ts` refuses it until then), and a target
  with `url` given `--provider` is a mistake (78's criterion 7). Its
  precedence: `--provider` over the target's `provider`.
- 2026-12-16: ticket 73 (`shem try`) shipped without `--provider`: it
  runs on the module's provider or `--url`, through `connect` in
  `cli/transport.ts` (one application for all its calls). Here, `try`
  gains `--provider` with the other commands; its confirmation already
  asks for any store that is not memory.
- 2026-12-16: ticket 63 (`shem doctor`, `cli/doctor.ts`) was built
  against today's `Cli.app`; extend it here: (1) give doctor
  `--provider` (and read a target's `provider`): its `config` check
  fails a target without a `url` as `whereOf` refuses it, until then;
  (2) `layer` and `provider` read the provider from the module's own
  Layer (`inProcess` in `cli/doctor.ts`): build a provider-less module
  over the chosen one, and name it; (3) add the checks for
  `cloudflare-local` (Wrangler and Miniflare installed) and
  `golem-local` (the `golem` CLI and its local server reachable), as
  ticket 63's spec (Providers) says.
- 2026-12-16: ticket 58 (`shem dev`) shipped over today's `serve`,
  which it reuses (each version a `shem serve` child): here, `dev`
  gains `--provider` (default sqlite, `.shem/store.db`) and `--memory`
  with `serve`, passing them to each child (it already passes `--store`
  and `--memory`); 58's criterion 8 (`--memory`: each reload starts
  empty) and its default store wait on that, and 58 stays in progress
  until then. Keep the default store under `.shem/`, which dev leaves
  out of what it watches.
- 2026-12-16: ticket 72 (`shem restart`) waits on this ticket for its
  providers under `serve`: on cloudflare-local, the one-actor form (an
  eviction of the actor's Durable Object, criterion 9) and the whole
  application (Miniflare stopped and started over its storage); on
  golem-local, the whole application and the one-actor form through
  `--url`. `serve` now runs a module in a process of its own (a
  version, `cli/versions.ts`) behind the port; the restart route's
  one-actor refusal (`versions.ts`, answered 409 on any provider but
  SQLite's) is where those providers plug in.
- 2026-12-16: built: `Cli.app(definitions, implementations)` (overloads
  in `cli/app.ts`, `Cli.Implements<D>`); `--provider` and
  `--golem-server` (shared flags); the choice, the module's form, memory
  and sqlite, and the launchers in `cli/provider.ts`; the module lookup
  moved to `cli/module.ts`, so `cli/app.ts` is `Cli.app` alone and a
  Worker bundles it; cloudflare-local in shem-cloudflare
  (`src/local.mjs`, exported as `shem-cloudflare/local`, and
  `src/app-host.ts`'s `hostApp`); golem-local's checks in shem-golem
  (`local.mjs`, `shem-golem/local`). Tests: test/cli.ts CLI19 (criteria
  1 to 8; the type checks in test/cli-app-without-provider.ts),
  test/cli-serve.ts SERVE9, shem-cloudflare's test/cli-local.mjs
  (CLI-CF1 to CLI-CF4: criteria 3, 9 and 11 on cloudflare-local),
  shem-golem's scripts/cli-local.mjs (CLI-GL1 to CLI-GL3, criterion 10;
  in test.sh's setup part, and starting no Golem server). Met: 1, 2, 4
  to 10, 12; 3 and 11 on memory, sqlite and cloudflare-local.
- 2026-12-16: blocked on ticket 76: golem-local stops after its checks
  (exit 3, "the application's Golem component cannot be generated yet").
  What remains for 3 and 11 on golem-local: generate the module's Golem
  component (ticket 76's generator, shared with `shem deploy golem`:
  an adapter like shem-cloudflare's `hostApp` collecting the actor
  implementations from the module's Layer for shem-golem's `host`, a
  golem.yaml with the agents' permission cards from scripts/cards.ts,
  the component built against effect 4.0.0), start a throwaway server
  as scripts/golem-server.mjs does, deploy (as scripts/deploy.mjs,
  which waits for the new revision's load), and call its router. None
  of it needed `src/shem-golem.ts` or the deploy scripts changed so far;
  whether the generated component can use `host` unchanged is
  unverified (no Golem server could be run in this session).
- 2026-12-16: adjustments. (a) `App` cannot record its form at run time
  (a Layer's requirements are types only), so the form is found when the
  application starts: its Layer is built with a stand-in provider, and
  one that reads it leaves its provider out; one that builds without it
  includes its own, which is started and, if `--provider` was given,
  stopped again before the refusal (exit 2). (b) `submit | attach`
  across two commands needs a provider that keeps the receipt: on
  memory the receipt ends with `submit` (its note says so), so the
  pipe is checked on sqlite and cloudflare-local, and on memory only
  `submit`'s output. (c) `--provider` wins over `$SHEM_URL` (a flag
  over the environment); with `--url` or a target's `url` it is a
  mistake. (d) A launcher is a provider package's `local` export
  (`Cli.LocalProvider`), resolved from the module's folder; a missing
  package is exit 3. (e) cloudflare-local bundles `shem/cli` as
  `cli/app.js` only, refuses Node modules a Worker lacks while
  bundling (exit 3, naming the file, line and import), runs Miniflare
  with `cf: false` (no network fetch, no `.wrangler/` in the working
  folder) and without its SIGINT and SIGTERM hooks, which exited 130
  and 143 at once (the command stops it instead, so `serve` exits 0).
  (f) The note for a module with its provider names the ignored
  default: `shem: note: this module's Layer includes its provider, so
  $SHEM_PROVIDER (sqlite .shem/store.db) is ignored`.
- 2026-12-16: open questions. Cluster in process: not offered, as the
  Spec says (`cluster-local` over a runner was not tried). Bundle cache:
  none; a warm cloudflare-local command takes about a second, the
  first on a machine up to tens of seconds (workerd's start). golem-local
  without `--golem-server` for one-shot commands: offered, with the
  note, as the Spec says.
- 2026-12-16: rebased on tickets 64, 61 and 73: `try` takes
  `--provider` (it runs through `connect`, which starts the chosen
  provider once for all its calls); `schema`, like `list` and
  `describe`, reads the definitions only. The `--provider` check is
  test/cli.ts CLI19 (CLI18 is `schema --openapi`).
- 2026-12-16: rebased on tickets 62 and 63. `shem mcp` runs on the
  provider chosen (through `whereOf`'s run). `shem doctor` takes
  ticket 63's three items left here: `--provider`, a target's
  `provider` and `$SHEM_PROVIDER` read (an in-process target is a
  fact, `--provider` with a url a config failure); `layer` and
  `definitions` build a module without its provider over memory
  (`formOf` in `cli/provider.ts`); `provider` checks the one chosen
  without starting it (sqlite's store writable and not made, nor held
  by a `serve`; each launcher's new `check`: shem-cloudflare's packages,
  golem-local's CLI and server and then its missing component). Tested
  in test/cli-doctor.ts DOC11. Adjustment: the form probe builds a
  Layer that reads the stand-in once more with no provider, since a
  Layer may merge its own provider beside implementations that read
  one optionally (test/cli-app-mcp.ts); its own then in the output, it
  includes its provider (checked in CLI19).
- 2026-12-16: rebased on ticket 58: `dev` passes `--provider` and
  `--golem-server` to each version's serve, names the store on its
  start line, and checks the module's form itself (`servable`) when a
  choice is given (test/cli-dev.ts DEV12; ticket 58's criterion 8).
- 2026-12-16: rebased on ticket 72, which runs a served module in a
  version process behind serve's port. The front passes the provider
  chosen to each version (`versionFlags`, as `dev` does), refuses a
  choice for a module with its own provider before the first starts
  (exit 2), and gives its versions its URL, pid and module home
  (`SHEM_SERVE_FRONT`): a version holds the store in the front's name
  (the lock names the front's URL and pid, the version as `holder`),
  and keeps `.shem/` beside the package.json that named the module.
  Killing the front ends its version, which lets the store go; a hold
  whose holder is gone is taken over (SERVE9). Ticket 72's criterion 9
  is met: `shem restart --url <serve> <actor> <key>` on cloudflare-local
  evicts the actor's object (the launcher's `evict`, through Miniflare's
  namespace; the version's `/.shem/evict`, which its front does not
  forward), and the whole application restarts Miniflare over its
  storage: shem-cloudflare's test/cli-local.mjs CLI-CF5. golem-local's
  restart waits with golem-local itself (ticket 76).
- 2026-12-17: verified on Golem by the coordinator (S7 of shem-golem's
  test:parallel at 78608691, 151 ok): CLI-GL1 to CLI-GL3
  (golem-local's refusals) pass; golem-local itself waits on ticket 76.
- 2026-12-17: (ticket 75) cloudflare-local's Durable Objects are now
  SQLite-backed, as `shem deploy cloudflare`'s config declares them
  (`exports`, `"storage": "sqlite"`): local and deployed store alike.
  `.shem/cloudflare/` is marked `backend` = `sqlite`; a store an earlier
  cloudflare-local wrote key-value-backed (files, no marker) is refused
  with exit 2 (a launcher's Error with `exitCode` 2 is now said as it
  is, not as "did not start"), saying to move it aside to start fresh;
  `shem doctor` fails its provider check the same way. Tested in
  shem-cloudflare `test/cli-local.mjs` (CLI-CF7); CLI-CF1 to CF6
  (eviction included) pass SQLite-backed.
- 2026-12-17: two processes on one SQLite store failed at once with
  "database is locked" (seen as a flaky core `cli` test, criterion 4's
  `submit | attach`, under a parallel `npm test`; reproduced on main:
  15 of 18 processes failed when six saved to one file together).
  `ShemProvider.sqliteStore` set no busy timeout; it now sets
  `busy_timeout = 5000`, as Cluster's store does, so a statement waits
  for another process's lock. The rollback journal is kept, not WAL: a
  `-wal` file left by a process that exits without closing the store
  would be taken up by a fresh file after `rm .shem/store.db`. Tested
  in `test/sqlite-store-shared.ts`; guide and memory-sqlite page say so.
- 2026-12-17: cloudflare-local passed workerd's own stderr through as it
  was, so a command could write a line no shape of `shem output-schema`
  describes (CLI-CF1 met `workerd/io/actor-sqlite.c++:1045: warning:
  NOSENTRY SQLite alarm handler canceled ...` in shem-cloudflare's full
  `npm test` on main). src/local.mjs now writes each runtime stderr line
  as Shem's own note line, `shem: workerd: <line>` (with `--json`,
  `{"shem":"workerd: <line>","kind":"note"}`). Tested in
  test/cli-local.mjs CLI-CF8, with a mutant: the raw line is refused.
- 2026-12-19: golem-local built (an agent, taking the ticket over from
  the finished ticket 57 agent). `shem-golem/local` (`local.mjs`): the
  checks as before; the server, `--golem-server`'s (reused, its HTTP
  API on 9006 or `$SHEM_GOLEM_HTTP`'s port, its URL the store) or a
  throwaway one started on free ports in a temporary folder (`golem
  server run --ports-file`, as scripts/golem-server.mjs starts one) and
  stopped with the run or when a later step fails; the component
  generated by ticket 76's `generate` standalone into
  `.shem/local/golem/` (new options `into` and `standalone`: its own
  golem.yaml, the app `<name>-local`, the server's ports, so it never
  touches `shem deploy golem`'s); the deploy through `deployLocal`, a
  thin seam that today runs scripts/deploy.mjs with `-A` and `-L` and
  the server's URLs, and is repointed at shem-golem's deploy library
  when ticket 76's move lands (held for tickets 32 and 13); requests
  sent to the router at `<app>.localhost:<port>/shem`. The core gives a
  launcher the module's actor implementations (`LocalOptions.actors`,
  collected for golem-local only, by `actorsOf`, moved from
  cli/deploy.ts to cli/provider.ts) for the permission cards. `check`
  (doctor, `check --providers all`) runs the checks only, so `all` now
  includes golem-local when its CLI runs. Tests without a server:
  core test/cli-check.ts CHECK11 (the actors given, none for
  cloudflare-local); shem-golem scripts/cli-local.mjs CLI-GL3 and GL4
  with a `golem` of the script's own whose server does not start (exit
  3 saying so), GL5 the launcher in process with stand-ins for the
  server, the generator and the deploy (standalone manifest, ports,
  actors, the deploy's arguments, a request's path and Host, the server
  stopped with the run and on a failed deploy, a server given reused);
  scripts/cli-init.mjs CLI-INIT-GL4 (the standalone component built
  with `golem build`). On a server, `scripts/cli-local-golem.mjs` is
  written, not yet run: under scripts/golem-server.mjs, CLI-GLS1 to
  GLS3 (criteria 3 and 11 with `--golem-server`); alone, CLI-GLS4 (a
  throwaway server, criterion 10's note). Its deploys go through
  ShemMover until ticket 32 removes it, so they may meet Golem's G34
  (main's deploy-check is red on it); if so it is recorded as G34, not
  worked around (decision 503).
- 2026-12-19: golem-local's server checks run on a Golem server, each in
  a slot main-18 opened, one at a time at nice 19, on origin/main
  f9d765ca. Under scripts/golem-server.mjs (`--golem-server`): CLI-GLS1
  (call, create, submit and trigger as on memory, criterion 3), GLS2
  (keys and receipts kept across commands) and GLS3 (`serve` answering
  `--url` commands, criterion 11) ok, exit 0, the longest silence 111 s.
  Alone: CLI-GLS4 (a throwaway server started, the note that nothing is
  kept, the answer, no server left behind, criterion 10) ok, exit 0. No
  G34 in either run. The script is wired into test.sh's deploy part
  after cli-deploy-generated (`checked cli-local-golem 4`), where it
  runs GLS1 to GLS3 on that run's server; GLS4 starts a server of its
  own, so it runs only when the script is run alone.
- 2026-12-19: acceptance criteria checked against this log: 1, 2, 4 to
  9 and 12 met on 2026-12-16 (CLI19, SERVE9, CLI-CF1 to CF4, the type
  tests, the guide and guides/cli.md); 3 met on memory, sqlite and
  cloudflare-local then, and on golem-local now (CLI-GLS1 and GLS2,
  `submit | attach` across commands included); 10 met by CLI-GL1 to GL4
  (exit 3 saying which) and CLI-GLS4 (the note, on a throwaway server);
  11 met on cloudflare-local (CLI-CF4) and golem-local (CLI-GLS3). The
  Providers overview no longer says golem-local is to come. All twelve
  met: closed.
