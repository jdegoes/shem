---
id: 58
title: "shem dev serves and reloads on change"
state: closed
kind: feature
area: [core, docs]
assignee: agent (ticket 58 branch)
created: 2026-12-16
updated: 2026-12-17
decisions: [495]
resolution: fixed
closed_by: 71e22ec6, 502f7f49
---

## Problem

Developing against `shem serve` (ticket 56) means restarting it after each
change. `wrangler dev`, `convex dev` and `trigger.dev dev` rebuild and reload
(research/shem-cli-landscape.md).

## Expected

`shem dev` is `serve` that watches the module's sources, rebuilds when they
change (or reloads a `.ts` module directly), and restarts the application over
the same store, so actors keep their state and pending work resumes as after
any restart.

## Plan

- Watch the module's folder (or `--watch <glob>`), debounce, and run the
  package's build script if `--build <cmd>` or package.json's `"shem":
  {"build"}` names one.
- A reload is a deploy (guides/deploys.md): the application stops as
  `serve` stops (pending work kept, HTTP exchanges cut off) and the new
  code starts over the same store, which resumes that work, as Shem
  already does; print what resumed once tickets 67 and 72 can count it.
- The new module is loaded fresh (Node caches ES modules, so in practice
  a new process) and checked before the old application stops.
- A build or load failure keeps the old application serving and prints the
  error; a Layer that fails after the swap leaves none, answered 503 in
  plain text (exit 3 for a `shem` client) until the next good change.

## Done when

- A test edits a method's implementation while `dev` serves and sees the new
  result on the next call, with an actor's state kept.
- Documented beside `serve`.

## Spec

`shem dev` is `shem serve` (ticket 56) that reloads the application when its
sources change. Each reload is a deploy in the website's sense
(guides/deploys.md: "a deploy is a restart in which the code changed"):
the application stops as `serve` stops, and the new code starts over the
same store, so actors keep their state, pending work resumes, and what the
Deploys guide says of a deploy holds (newest code wins, a snapshot read
strictly through the new Schemas, a removed method's work ending
`Unavailable`).

Form: `shem dev [serve's flags] [--watch <path>]... [--build <cmd>]`.

- **Serve's flags and defaults** hold: `--port` (default 8787), `--host`,
  `--store`/`--memory`, `--provider` (ticket 57; default `sqlite`),
  `--ports-file`, `--json`, `--app`. The URL never changes across
  reloads: the port is held for the whole session.
- **What is watched.** `--watch <path>` (repeatable; a file or folder),
  else the folder of the package.json that names the app, without
  `node_modules`, `.git` and `.shem`. When a build is named, the built
  module's folder is left out (the build writes there); with no build,
  the module's folder is watched, so a `tsc --watch` run elsewhere, or a
  `.ts` module loaded directly, reloads on its own.
- **Build.** `--build <cmd>`, else package.json's `"shem": {"build"}`,
  else none. Run in the package.json's folder after a quiet moment
  (changes are batched), its output passed to stderr. A change during a
  build starts one more build after it ends, never two at once.
- **Reload.** After a build that succeeds (or a change, with none), the new
  module is loaded fresh (no module cached from the previous one) and
  checked to default-export `Cli.app`. Only then is the running
  application stopped and the new one started. Requests arriving during
  the swap wait for the new application. A call in flight is cut off (its
  `shem` client exits 3 and prints its idempotency key, as for any lost
  connection); its work resumes under the new code as after any restart,
  and a submitted call's receipt attaches again.
- **When a reload fails.** A build that fails, or a module that does not
  load or is not `Cli.app`, leaves the running application serving, with
  `shem: reload failed: <first line>; still serving the previous code`
  on stderr. A new application whose Layer fails to start leaves none
  running: until the next good change, every request is answered with
  status 503 and a plain-text body saying so (not JSON, so a `shem`
  client exits 3, "what answered is not Shem"), and dev keeps watching.
- **Output.** stderr: serve's start line, then one line per reload,
  `shem: reloaded in 1.4 s (build 1.1 s)`, or the failure line. With
  `--json`, stdout gets serve's start object, then one compact line per
  reload: `{"reloaded":true,"ms":1400}` or `{"reloaded":false,
  "stage":"build"|"load"|"start","error":"..."}`, so an agent can wait for
  the reload it caused.
- **On each provider.** sqlite (default): state kept across reloads.
  memory (`--memory`): each reload starts empty, said once per reload in a
  note. cloudflare-local and golem-local (ticket 57): a reload rebundles
  for Miniflare over its kept storage, or redeploys the component to the
  local Golem server (slow: Golem's own deploy, with the hold and agent
  moves of ticket 76), so actors move to the new code as they would on
  the platform. Cluster: not offered, as with `serve`. A module that
  includes its provider is reloaded on its own Layer; a store it opens is
  closed and reopened with it.
- **Exit codes.** As `serve`: 0 stopped by a signal, 2 a usage mistake
  (serve's, plus a `--watch` path that does not exist), 3 the first start
  failed (later failures never end `dev`), 1 unforeseen.
- **Refuses:** what `serve` refuses, and `--build` with an empty command.

Open questions:

- What resumed after a reload (counts of re-sent requests, timers,
  triggers) needs the store queries of tickets 67 and 72; until then the
  reload line names none.
- Whether a failed start should restart the previous code instead of
  answering 503 (the previous build's files may be overwritten by then).
- Whether `dev` should, like Trigger.dev's `dev` (shem-cli-landscape.md),
  detect a coding agent and print the commands it can use.

## Use cases

- A developer runs `shem dev --build "npm run build"` and edits a method;
  the next `shem call --url ...` answers with the new code, and the
  counter it was calling keeps its count.
- A developer with `tsc --watch` already running runs `shem dev` with no
  build: each emitted file reloads the application.
- A coding agent runs `shem dev --json` in the background, edits a source
  file, waits for the next `{"reloaded":...}` line, and on `false` reads
  the error instead of calling stale code.
- A developer changes an actor's state Schema and sees, on the next call,
  what the Deploys guide promises (a snapshot that no longer decodes ends
  the actor's work `Unavailable`), locally, before a real deploy.

## Help sketch

```text
DESCRIPTION
  serve the application and reload it when its sources change,
  keeping its store: each reload is a deploy of the new code

USAGE
  shem dev [flags]

FLAGS
  --watch path         watch this file or folder (repeatable; default:
                       the app's package folder, less node_modules,
                       .git, .shem and the build's output)
  --build cmd          build before each reload (default: "shem":
                       {"build": ...} in package.json, else none)
  --port n  --host addr  --store file  --memory  --ports-file file
  --provider name  --json
                       as for shem serve

INHERITED FLAGS
  --app module         the application module (default: $SHEM_APP,
                       else "shem": {"app": ...} in package.json)

EXAMPLES
  shem dev --build "npm run build"
  # stderr: shem: serving ./dist/app.js at http://127.0.0.1:8787
  #         on sqlite .shem/store.db (Ctrl-C stops)
  # stderr: shem: reloaded in 1.4 s (build 1.1 s)

  # a build error keeps the previous code serving
  # stderr: shem: reload failed: src/counter.ts(12,3): error TS2322 ...;
  #         still serving the previous code

  # for agents
  shem dev --json
  # {"url":"http://127.0.0.1:8787","port":8787,...}
  # {"reloaded":true,"ms":1400}
```

## Acceptance criteria

1. With `dev` serving a test app on sqlite, an edit to a method's
   implementation (and the build) makes the next `--url` call answer with
   the new result, and an actor created before keeps its state.
2. With no build named, an edit to the loaded module reloads it; with
   `--build`, changes in the built module's folder alone do not.
3. A build that fails leaves the previous code answering; stderr has the
   failure line; `--json` prints `{"reloaded":false,"stage":"build",...}`.
4. A module that does not load after a change: same, with `"stage":
   "load"`.
5. A new Layer that fails: requests get 503 with a plain-text body and a
   `shem` client exits 3; the next good change serves again on the same
   URL.
6. A call in flight during a reload: its client exits 3 with the
   idempotency key; a submitted call started before the reload attaches
   to its end after it.
7. Changes in quick succession give one build; a change during a build
   gives one more build after it.
8. `--memory`: each reload starts empty and says so.
9. The port and URL stay the same across reloads; `--ports-file` is
   written once.
10. Usage mistakes (a `--watch` path that does not exist, serve's own)
    exit 2; a first start that fails exits 3; SIGINT exits 0.
11. `shem dev --help` prints the help above; `shem --help` lists `dev`.
12. guides/cli.md and the guide document `dev` beside `serve`, and the
    Deploys guide notes that `dev` is a local way to try a deploy.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent). Plan corrected: a reload is a deploy
  (guides/deploys.md), so in-flight HTTP calls are cut off and their work
  resumes, rather than "interrupted and resumed"; a Layer that fails after
  the swap cannot keep the old code serving.
- 2026-12-16: implemented over today's `serve`:
  `code/shem/src/shem/cli/dev.ts`, tested by `test/cli-dev.ts` (DEV1 to
  DEV11, real reloads: the test rewrites a module or its source while
  dev serves). Met: 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12; 8 in part (an
  application on `ShemProvider.memory` starts empty at each reload and
  says so; `--memory` itself, and the spec's default sqlite store and
  `--provider`, wait on ticket 57, as for `serve`). So the ticket stays
  in progress until 57 lands.
- 2026-12-16: how it is built. Each version runs in a `shem serve` of
  its own (Node caches ES modules: new code loads fresh only in a new
  process), on a loopback port it picks, spawned in its own process
  group with an IPC channel; dev's listener is serve's `listening` (the
  same `Host` check) on the port held for the session, forwarding each
  request. The module is checked in a process of its own (`shem list
  --app`: it loads and is `Cli.app`) before the running version stops;
  the new one starts once the old has exited (one process per store).
  `serve` gained, for this: the IPC channel (only dev's) unreferenced
  and its disconnect stopping it as SIGTERM, so a serve dev started ends
  with dev even if dev is killed (checked); and `listening` cuts the
  connection, rather than ending it with error text, when an answer's
  body is cut midway or the handler rejects with `Cut` (dev's, when the
  version behind it stops), so a client sees a lost connection (exit 3).
  serve's refusals, ports file, URL, start line and second-signal exit
  are shared from `serve.ts` (`servable`, `portsFileWritten`, ...).
- 2026-12-16: adjustments. The build also runs once before the first
  start (a fresh clone's built module is not there yet); failing, dev
  exits 3 (`shem: the build failed: <first line>`). The package folder
  (default watch, build folder, `"shem": {"build"}`) is the nearest
  package.json's at or above the module, also when `--app` names it.
  When the built module's folder is itself a watched folder, only the
  module is left out. Changes are found by comparing snapshots (each
  file's size and modification time) taken when the file system reports
  one and every half second: macOS reports changes late under load, and
  sometimes not at all, so events alone lost and doubled reloads in the
  test; the quiet moment is 250 ms. A start that fails says `...; no
  application is serving until the next good change`, as the previous
  code is gone; a version that exits on its own says so and leaves 503.
  The failure line's first line skips the lines npm echoes (starting `>`). A
  version's stdout (the application's own printing) goes to dev's
  stderr, stdout being only the JSON lines. dev refuses an application
  given to `Cli.run` in place of a module (nothing to reload). The
  memory note at the start adds "or a reload".
- 2026-12-16: open questions. What resumed after a reload is not
  counted (tickets 67 and 72). A failed start answers 503 rather than
  restarting the previous code, as the spec says. No coding-agent
  detection: `--json` is the agents' interface.
- 2026-12-16: for ticket 72 (`shem restart`), dev's versions and
  forwarding moved to `cli/versions.ts`, shared with `serve`, which adds
  the restart route; a restart and a reload run one at a time.
- 2026-12-16: ticket 57 landed what waited on it: `dev` serves a module
  without its provider as `serve` does (`.shem/store.db` by default,
  out of what it watches; `--store`, `--memory` and `--provider`
  given to each version's serve), and refuses such a choice for a
  module with its own provider before the first start (exit 2).
  Criterion 8 is met (`--memory`: each reload starts empty, saying
  so): test/cli-dev.ts DEV12, and DEV10's refusals. Nothing else here
  waited on 57, so the ticket can close.
- 2026-12-17: closed by the coordinator: every criterion met (1 to 7
  and 9 to 12 by 71e22ec6, 8 by ticket 57's commit).
- 2026-12-17: a flaky `test/cli-dev.ts` failure (a refused connection,
  once, under load). The refusal itself is a test race, reproduced
  (`shem: cannot reach http://127.0.0.1:<port>: connect ECONNREFUSED`,
  DEV12's first call): every dev of the file shares one ports file;
  DEV8 kills its dev with SIGKILL, which leaves the file behind, and
  `devIn` read the file as soon as the next dev printed its start
  object, before that dev wrote the file (last), so it could take the
  dead dev's URL. `devIn` now takes the URL from the start object and
  waits for the ports file to name it. Looking for it found two product
  bugs in the swap, both fixed.
  (1) dev watched its own store: with `--provider sqlite:other.db` (DEV12)
  the store, SQLite's files beside it and the `.serve.json` a version
  holds it by sit in the package folder, so each start and each write
  reloaded the application (3 calls gave 4 reloads), so a reload could
  stop the version while the test's next call was in flight.
  The store each version reports is now left out of what is watched
  (`dev.ts`). (2) The front (`versions.ts`, shared with `serve`) read
  which version answers, then forwarded; a swap stopping that version in
  between made the forward refused (ECONNREFUSED) and the request was
  cut, though it never reached the old version, against the spec's
  "requests arriving during the swap wait". A forward refused by a
  version the front stopped (or that exited) now waits for the next one,
  its body teed until a version answers. New check DEV13 makes the
  window certain (`SHEM_TEST_FORWARD_AFTER_EXIT=1`, a test-only hook:
  the front waits for the version to exit before forwarding): cut before
  the fix, answered by the new code after; DEV12 checks that the store's
  writes reload nothing. Evidence: 30 runs of `test/cli-dev.ts` in a row
  under the machine's normal load, none failed.
