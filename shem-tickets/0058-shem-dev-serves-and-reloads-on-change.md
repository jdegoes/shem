---
id: 58
title: "shem dev serves and reloads on change"
state: open
kind: feature
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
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
