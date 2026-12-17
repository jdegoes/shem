---
id: 56
title: "shem serve runs an application as a local server"
state: closed
kind: feature
area: [core, http, provider-sqlite, docs]
assignee: agent (ticket 56 branch)
created: 2026-12-16
updated: 2026-12-17
decisions: [495, 496, 501]
resolution: fixed
closed_by: f6182a22
---

## Problem

In process, an application lives only as long as one `shem` command. On
`ShemProvider.memory` what `create`, `submit` and `trigger` leave ends with
the process, and on a persistent store a timer (`trigger --at`) fires only
while some process runs the application (the CLI QA of 2026-12-16;
guides/cli.md). Every surveyed platform has a local server (`golem server
run`, `temporal server start-dev`, `wrangler dev`, `convex dev`;
research/shem-cli-landscape.md, Patterns 1).

## Expected

`shem serve` serves the module's `Http.handler` on a port until stopped, on a
persistent SQLite store by default, so every other command reaches it with
`--url` (or a `--target`, ticket 78), keys and receipts outlive commands, and
timers fire. Memory, SQLite and Cluster have no platform to deploy to: `serve`
(in a container if need be) is their deploy story, and the docs say so.

## Plan

- Options: `--port <n>` (default 8787; 0 picks a free port), `--host`,
  `--store <file>` (default `.shem/store.db` beside the nearest package.json),
  `--memory` (no store, said on start), `--ports-file <f>` written atomically
  once listening (a readiness signal, as Golem's), and `--provider` once
  ticket 57 lands.
- Built on `Cli.app` without a provider (ticket 57) so `serve` supplies
  `ShemProvider.persistent` over `ShemProvider.sqliteStore`; until then, the
  module's own Layer is used and `--store` is refused for it.
- Node's `http` server around the handler, with an abort signal per request
  (as test/cli.ts's adapter); the same `-H` verification hooks are out of
  scope (a deployment verifies; `serve` is local).
- SIGINT and SIGTERM close the listener, cut the open HTTP exchanges and
  close the Layer's scope (the provider's documented lifetime), leaving the
  calls' pending work in the store, where it resumes at the next start
  (guides/durability.md); exit 0. They do not end the calls interrupted:
  that would record an end a restart must not see.
- One process per store: `serve` holds its store while it runs, and a second
  `serve`, or an in-process command, over the same store is refused with the
  URL to use instead (two providers over one store would both resume its
  pending work).
- Default `--host 127.0.0.1`: `serve` verifies nothing, so it listens only
  locally unless told otherwise.
- Inspection (tickets 65 to 69; decision 496,
  research/shem-inspection-gate.md): on, without credentials, when every
  bound address is loopback; `--no-inspect` turns it off. On any other host
  it is on only if the module supplies an `inspection` verifier; there is no
  anonymous `--inspect`.
- A loopback `Host` check on every route (calls too) when bound to
  loopback, against DNS rebinding: a request whose `Host` is not a loopback
  name is refused.
- Startup line on stderr: the URL, the store, the provider; `--json` prints it
  as one JSON line on stdout for scripts.

## Done when

- `test/cli.ts` (or a new `test/cli-serve.ts`): serve on port 0 with a ports
  file; `create` then `call` the printed key across two commands; `submit |
  attach`; a `trigger --at` a second ahead fires while serving; SIGTERM exits
  0 and a second `serve` over the same store answers the created key; the
  inspection default, `--no-inspect` and the `Host` check.
- The guide's command-line section and guides/cli.md document `serve`, and the
  memory note (QA item 6) points at it.

## Spec

`shem serve` runs the application module's `Http.handler` on a local port
until it is stopped. It is a local action, not a route: it answers every
route the handler has (call, create, submit, attach, trigger, and the
routes later tickets add), so every other command reaches it with `--url`.

Form: `shem serve [--port <n>] [--host <addr>] [--store <file> | --memory]
[--ports-file <file>] [--no-inspect] [--json]`, with the shared `--app`.

- **The module** is found as for every command (`--app`, `$SHEM_APP`,
  package.json's `"shem": {"app"}`); none found is exit 2, as today.
- **Provider.** A module that leaves its provider out (ticket 57) gets
  `ShemProvider.persistent` over a SQLite file: `--store <file>`, default
  `.shem/store.db` in the folder of the package.json that names the app
  (else the working folder), the folder made if missing. `--memory` gives
  `ShemProvider.memory` and says on start that nothing outlives the
  server. `--provider` (ticket 57) chooses any other; `--store <f>` is
  `--provider sqlite:<f>`. A module that includes its provider is served
  on its own Layer as it is, and `--store`, `--memory` and `--provider`
  are refused for it (exit 2), naming the module form that allows them.
- **Port and host.** `--port` defaults to 8787 (`wrangler dev`'s; 0 picks
  a free one). `--host` defaults to `127.0.0.1`. `serve` verifies no
  request, so another host (`0.0.0.0` in a container) prints a warning on
  stderr that anyone who can reach the port can call every actor.
- **Host check.** When every bound address is loopback, `serve` refuses
  any request, call or inspection, whose `Host` header is not a loopback
  name (`localhost`, `127.0.0.1`, `[::1]`, with the port), against DNS
  rebinding (decision 496). The check is mandatory; no flag turns it off.
- **Inspection** (decision 496). The inspection routes (tickets 65 to 69)
  are on, without credentials, when every bound address is loopback;
  `--no-inspect` turns them off, and they answer 403 `{"error":"inspection
  is not enabled on this server"}`. On any other host they are on only if
  the module supplies an `inspection` verifier (the option
  `Http.handler(...defs, { inspection })` takes), and otherwise answer that
  403. There is no `--inspect`: inspection beyond loopback is never
  anonymous. Accepted by John (decision 501): a reverse proxy in front of a
  loopback `serve` exposes inspection anonymously, as it already exposes
  calls; a documented limit.
- **Readiness.** Once listening, `serve` writes `--ports-file` atomically
  (a temporary file renamed, as `golem server run --ports-file` does,
  shem-cli-landscape.md): one JSON object, `{"url", "port", "host",
  "provider", "store", "app", "pid"}`, `store` `null` for memory. The
  file is removed on a clean stop.
- **Output.** stdout holds nothing unless `--json`, which prints that same
  object as one line once listening (the one answer `serve` has). stderr
  gets one start line, `shem: serving <app> at <url> on <provider>
  [<store>] (Ctrl-C stops)`, the memory note, warnings, and a `shem:`
  line for anything that fails after start. Requests are not logged
  (open question below).
- **Timers and kept work.** While `serve` runs, timers, `trigger --at`
  and triggered calls fire on time; keys `create` printed and receipts
  `submit` printed stay valid across commands, and, on a store, across
  restarts of `serve`. Work due while no `serve` ran fires at the next
  start (guides/durability.md: kept timers "fire at their time", which
  is then past).
- **One process per store.** While `serve` holds a store, a second
  `serve` over it exits 3, and an in-process command whose application
  would open it is refused (exit 2), each naming the serving URL and pid:
  `shem: .shem/store.db is served at http://127.0.0.1:8787 (pid 4242);
  add --url http://127.0.0.1:8787`. A store left held by a killed process
  is taken over (its holder is gone).
- **Stop.** SIGINT or SIGTERM stops accepting, cuts the open exchanges (a
  `shem` client of one exits 3 and prints its idempotency key, as for any
  lost connection), and closes the provider's scope; pending work stays
  kept and resumes at the next start. Then exit 0: a requested stop is
  `serve`'s normal end, unlike a cut-off call's 130. A second signal while
  stopping exits 130 at once.
- **Exit codes.** 0 stopped by a signal; 2 a usage mistake (a bad flag,
  `--url` or `-H` given: `serve` runs an application, it calls none; a
  store flag with a module that has its provider; `--store` with
  `--memory`; no module); 3 nothing could be served (the Layer failed or
  lacks an implementation, as `call` says it; the port is taken or
  cannot be bound; the store cannot be opened or is served already); 1
  an unforeseen failure after start (`shem: failed unexpectedly: ...`).
- **On each provider.** memory: `--memory`, kept until the stop. SQLite:
  the default. Cluster: not through `serve`; a Cluster runner serves
  HTTP itself (shem-cluster's `host`, `http: { port }`), so `--url`
  points at a runner. Cloudflare and Golem: with ticket 57,
  `--provider cloudflare-local` and `golem-local` put Miniflare or a
  throwaway local Golem server behind the same port; their deployments
  serve themselves (`shem deploy`, tickets 75 and 76).
- **Deploy story.** For memory, SQLite and Cluster there is no platform to
  deploy to: `shem serve --host 0.0.0.0 --store /data/shem.db` in a
  container is theirs, and the docs say so with that limit (no
  verification; see open questions).
- **Refuses:** `--url`, `-H`, `--idempotency-key`, `--at` (not
  `serve`'s), a port outside 0 to 65535, and the store flags above.

Open questions:

- A verifier for `serve`'s call routes beyond loopback: `Cli.app(
  definitions, implementations, { verify })` applying `Http.verified`, so a
  container deployment can check a token or signature. Not in this ticket
  (inspection's verifier is settled by decision 496).
- Request logging (`--log`: one JSON line per request on stderr, route,
  status, time) or leaving that to `shem events` (ticket 68).
- Whether the store lock lives in `ShemProvider.sqliteStore` (covering
  modules with their own Layer) or only in `serve`.
- Exit 0 on SIGINT differs from the CLI's 130 for a signal; kept from the
  ticket's Plan, to be confirmed by John.

## Use cases

- A developer runs `shem serve` in one terminal and, in another,
  `export SHEM_URL=http://127.0.0.1:8787`, then `shem create counter
  start:=5` and calls the printed key in later commands: it still exists.
- A developer checks a reminder: `shem trigger fn/remind --at <in a
  minute>` against `serve`, and sees it run a minute later while `serve`
  keeps running.
- A CI job runs `shem serve --port 0 --ports-file ports.json &`, waits for
  the file, sets `SHEM_URL` from its `url`, runs a script of `shem`
  commands checking exit codes, then sends SIGTERM and expects 0.
- A coding agent starts `shem serve --json` in the background, reads its
  one stdout line for the URL, drives the application with `--url`, and,
  when a command says the store is served, adds the URL it names.
- An operator runs `shem serve --host 0.0.0.0 --port 8080 --store
  /data/shem.db` in a container as a SQLite application's deployment.

## Help sketch

```text
DESCRIPTION
  serve the application on a port until stopped, on a SQLite store
  by default; other commands reach it with --url

USAGE
  shem serve [flags]

FLAGS
  --port n             the port (default 8787; 0 picks a free one)
  --host addr          the address to listen on (default 127.0.0.1;
                       serve verifies no request)
  --store file         the SQLite store (default .shem/store.db
                       beside the package.json)
  --memory             no store: nothing outlives the server
  --ports-file file    written once listening: {"url", "port", ...}
  --no-inspect         turn the inspection routes off (on by default
                       on loopback; elsewhere only with the module's
                       inspection verifier)
  --json               print {"url", "port", ...} on stdout once
                       listening

INHERITED FLAGS
  --app module         the application module (default: $SHEM_APP,
                       else "shem": {"app": ...} in package.json)

EXAMPLES
  # serve, then call from another shell
  shem serve
  # stderr: shem: serving ./dist/app.js at http://127.0.0.1:8787
  #         on sqlite .shem/store.db (Ctrl-C stops)
  SHEM_URL=http://127.0.0.1:8787 shem create counter start:=5
  # {"key":"create:7d7e3fe3-..."}

  # for scripts: a free port, readiness in a file
  shem serve --port 0 --ports-file ports.json &
  # ports.json: {"url":"http://127.0.0.1:53121","port":53121,...}

  # the store is in use
  shem call counter null next --provider sqlite
  # stderr: shem: .shem/store.db is served at http://127.0.0.1:8787
  #         (pid 4242); add --url http://127.0.0.1:8787   (exit 2)
```

## Acceptance criteria

1. Given a provider-less module, `shem serve --port 0 --ports-file f`
   writes `f` once a request would be answered, with `url`, `port`,
   `provider: "sqlite"` and the absolute store path, and creates
   `.shem/store.db` beside the package.json naming the app.
2. `shem create counter start:=5 --url <url>` prints a key, and a later
   `shem call counter <key> next --url <url>` answers 6.
3. `shem submit ... --url <url> | shem attach @- --url <url>` prints the
   result; a receipt printed by one command attaches in another.
4. `shem trigger fn/<name> --at <now + 1 s> --url <url>` exits 0, and the
   function runs within a few seconds while `serve` runs (observed by a
   side effect the test function records).
5. SIGTERM (and SIGINT) make `serve` exit 0, remove the ports file, and
   leave the store; a new `serve` over it answers the key from 2 with 7.
6. A trigger at a time that passes while no `serve` runs fires at the
   next `serve`'s start.
7. A call in flight at SIGTERM: its client exits 3 with the idempotency
   key on stderr; after a new `serve`, the call's pending work resumes
   (a submitted call's receipt attaches to its end).
8. `--json` prints exactly one JSON line on stdout once listening and
   nothing else on stdout for the server's life.
9. `--memory` prints the memory note on stderr, writes no store, and its
   ports file has `"store": null`.
10. A second `serve` over a served store exits 3; an in-process command
    over it exits 2; both name the URL and pid.
11. A port in use, or a Layer that fails, exits 3 with one `shem:` line
    saying which; a module with its own provider plus `--store`,
    `--memory` or `--provider` exits 2; `--url`, `-H` and an unknown flag
    exit 2.
12. `--host 0.0.0.0` prints the no-verification warning; the default
    listens on 127.0.0.1 only.
13. A module with its own provider is served on its own Layer, and the
    start line names its provider's platform.
14. Bound to loopback, `GET /counter` (ticket 65) answers 200 without
    credentials; with `--no-inspect` it answers 403 `{"error":"inspection
    is not enabled on this server"}` and `shem actors` exits 4.
15. With `--host 0.0.0.0`, the inspection routes answer 403 unless the
    module supplies an `inspection` verifier, and then answer what it
    accepts (401 for what it refuses); `--inspect` is an unknown flag
    (exit 2).
16. Bound to loopback, a call or inspection request whose `Host` is
    `evil.example:8787` is refused; one whose `Host` is `localhost:8787`,
    `127.0.0.1:8787` or `[::1]:8787` is served.
17. `shem serve --help` prints the help above on stdout, exit 0; `shem
    --help` lists `serve`.
18. The guide's command-line section, guides/cli.md and the Providers
    overview document `serve`, its deploy-story role for memory, SQLite
    and Cluster (with the no-verification limit), its inspection default,
    `--no-inspect` and the `Host` check, and the memory note points at it.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent). Plan corrected: a stop leaves pending work kept
  rather than interrupting calls (guides/durability.md); added one
  process per store and a loopback default.
- 2026-12-16: inspection gate and exit codes as decision 496 rules (exit 5
  pending John).
- 2026-12-16: John approved exit 5 and the reverse-proxy limit (decision
  501).
- 2026-12-16: implemented what can be met before tickets 57 and 65:
  `code/shem/src/shem/cli/serve.ts`, tested by `test/cli-serve.ts`
  (SERVE1 to SERVE8) over `test/cli-app-serve.ts`. Met: 2, 3, 4, 5, 6,
  7, 8, 11, 12, 13, 16 (calls; inspection routes get the same check, as
  it is the server's), 17; 1 in part (the ports file and its fields;
  not the default store); 15 in part (`--inspect` is an unknown flag);
  18 in part (the guide, guides/cli.md and the Providers overview
  document `serve`, its deploy-story role with the no-verification
  limit, the `Host` check, and the memory note points at it).
- 2026-12-16: left for ticket 57 (a module that leaves its provider
  out): 1's default `.shem/store.db` and `provider: "sqlite"`, 9
  (`--memory`), 10 (one process per store: `serve` knows its store, and
  an in-process command whose application would open it, only once it
  chooses the store; today every module's Layer opens its own, unseen).
  `--store` and `--memory` exist and are refused (exit 2) for a module
  with its provider, as the Plan says. Left for tickets 65 to 69: 14
  and 15's inspection gate and `--no-inspect` (no inspection route, and
  no `Http.handler` `inspection` verifier, exists yet), and 18's
  inspection-default docs. So the ticket stays in progress.
- 2026-12-16: adjustments. `$SHEM_URL` is left alone by `serve` (only a
  `--url` on its command line is a mistake), so a shell that exported
  it can restart the server; likewise `--target` (ticket 78) is refused
  and `$SHEM_TARGET` left alone. A module on its own Layer reports its
  provider as `memory` (no store), `persistent` (a store; its platform
  string is `memory` too, which would mislead) or its platform, and
  `store: null`, since the Layer chooses the store unseen. The `Host`
  refusal is 403 with `{"error": ...}` (so a `shem` client exits 4).
  The ports file is written after the start line and `--json`'s line,
  so it is the last readiness signal. A stop cuts open exchanges
  without aborting their requests, so the handler does not interrupt
  their calls.
- 2026-12-16: open questions. Request logging: not added (left to
  `shem events`, ticket 68). The store lock's home: deferred with 10
  (above), not chosen. Exit 0 on a signal: kept, per the Plan.
- 2026-12-16: SIGHUP stops `serve` as SIGINT and SIGTERM do (exit 0, the
  ports file removed, pending work kept), so closing its terminal stops
  it. No watch on the parent process: a `serve` started with `nohup` or
  under a process manager is meant to outlive the shell that started it.
  Found when three `serve` processes from this ticket's tests outlived
  their run (parent pid 1): the tests now spawn servers through
  `test/children.ts` (a registry, `Effect.acquireRelease` in the file's
  scope, a kill-on-exit and on-signal backstop, a final check that none
  is left), and the test runner fails a file that leaves a
  `bin/shem.mjs` process running in its process group.
- 2026-12-16: for ticket 72 (`shem restart`), `serve` runs a module in
  a `shem serve` process of its own (a version, `cli/versions.ts`, as
  `dev` runs each) behind the process that holds the port, which
  forwards each request and answers the restart route; an application
  given to `Cli.run` still runs in `serve`'s own process. The ports
  file, start line, stop and exit codes are unchanged
  (test/cli-serve.ts passes as it was).
- 2026-12-16: ticket 57 landed the module without its provider, and with
  it criteria 1 (`.shem/store.db` beside the package.json naming the
  app, `provider: "sqlite"`, the store's absolute path), 9 (`--memory`)
  and 10 (one process per store): test/cli-serve.ts SERVE9. The store
  lock lives with the store choice, in the CLI (`cli/provider.ts`'s
  `holdStore`: a `<store>.serve.json` holding the pid and URL, a dead
  holder taken over), so it covers the stores `shem` chooses, not one a
  module's own Layer opens. `--provider` is taken (any provider; `--store
  <f>` is `--provider sqlite:<f>`). Only the inspection criteria remain
  (14, 15's verifier, 18's inspection docs: tickets 65 to 69), so the
  ticket stays in progress.
- 2026-12-17: criteria 14, 15 and 18's inspection part met with ticket
  65 (branch `cli-inspection`): bound to loopback the inspection routes
  answer without credentials, `--no-inspect` turns them off (403, `shem
  actors` exits 4), beyond loopback they answer only through the
  module's `inspection` verifier (`Cli.app`), and `--inspect` is no
  flag; test/cli-actors.ts (ACT12, ACT13). Documented in the guide,
  guides/cli.md and the Providers overview, with the reverse-proxy
  limit. Every criterion now holds, so the ticket is closed.
