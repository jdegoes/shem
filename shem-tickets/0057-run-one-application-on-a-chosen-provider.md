---
id: 57
title: "Run one application on a chosen provider (--provider)"
state: open
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cloudflare, provider-golem, docs, tests]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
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
