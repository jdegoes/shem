---
id: 63
title: "shem doctor diagnoses an application's setup"
state: closed
kind: feature
area: [core, provider-cloudflare, provider-golem, docs, tests]
assignee: agent (ticket 63)
created: 2026-12-16
updated: 2026-12-17
decisions: [495]
resolution: "shem doctor [--json] built (cli/doctor.ts): twelve checks, in process and over --url, exit 1 on a failed check"
closed_by: 210f959a
---

## Problem

Most failures an agent hits running Shem are setup failures: no module found,
a definition not implemented, a Layer that does not build, a store it cannot
open, a `--url` that is not Shem, mismatched versions of shem and effect
(Golem pins effect 4.0.0). Each shows up as a different error on a different
command; `encore check` boots and probes in one
(research/shem-cli-landscape.md).

## Expected

`shem doctor` runs every check and prints one line per check (ok, or what is
wrong and how to fix it), and exits 0 only if none fails; `--json` for
agents. It changes nothing: it builds the Layer and closes it, and sends a
deployment only requests that run nothing.

## Plan

- Checks: the module is found (and by which rule) and loads; it exports
  `Cli.app`; each definition is implemented (the Layer builds and
  `Http.handler` finds each); the provider and its store open; with `--url`,
  the deployment answers a probe as Shem (a 405 in Shem's words to a `GET`);
  Node's version; one copy of effect, and shem, effect and the provider
  packages' versions agree; `$SHEM_APP`/`$SHEM_URL` and package.json's
  `"shem"` field are well formed.
- Reuse the checks Cli.ts already makes; no new semantics.

## Done when

- test/cli.ts runs doctor against a good app and against each broken app it
  already has (cli-app-broken, cli-app-unimplemented, cli-bad, a missing
  module, a dead `--url`), checking each failure names its cause.
- Documented in guides/cli.md.

## Spec

**Form.** `shem doctor [--json]`, with the shared `--app`, `--url` and `-H`
(and `--provider`, `--target` once tickets 57 and 78 land). It diagnoses
what the next `shem` command would use, found the same way.

**Checks**, in order; each is `ok`, `warn` (works, but likely not as
meant), `fail`, or `skip` (a check it depends on failed, or it does not
apply). Each `warn` and `fail` says what is wrong and one way to fix it.

| Id | Checks |
| --- | --- |
| `node` | Node's version is one Shem supports (24 or later loads `.ts`) |
| `config` | `$SHEM_APP`, `$SHEM_URL` and package.json's `"shem"` well formed |
| `module.found` | a module is named, and by which rule |
| `module.loads` | it imports (a `.ts` module's `.js` specifiers named) |
| `module.app` | its default export is `Cli.app(...)` |
| `versions` | one copy of effect; shem's peer range and pins agree |
| `layer` | the Layer builds, then closes (in process only) |
| `definitions` | `Http.handler` finds every listed actor and function |
| `provider` | which provider, and that its store opens |
| `url` | `--url` is reached and answers as Shem |
| `url.auth` | the headers sent are accepted |
| `url.definitions` | the deployment serves every listed definition |

- `versions` fails when two copies of effect load (Context tags then do
  not match) or a provider package pins another effect than the one
  resolved (shem-golem pins effect 4.0.0; shem-cloudflare 4.1.2).
- `provider` warns on `ShemProvider.memory`: nothing `create`, `submit` or
  `trigger` leave outlives a command; it names `shem serve` (ticket 56) or
  a persistent store. On SQLite it names the store file and checks it
  opens for writing. On Cluster, building the Layer reaches its storage
  and shard manager, so a failure names which.
- `url` sends `GET /`, which every Shem router answers 405 with a JSON
  `error` (Http.ts, shem-golem.ts; the Worker passes it to the same
  handler). Unreachable, or a body that is not JSON (a gateway's page),
  fails as exit 3 conditions are described in guides/cli.md.
- `url.auth` fails on 401 or 403, naming `-H` and `Cli.app`'s `headers`.
  **Inference:** `Http.verified` answers 401 before routing, so the probe
  sees it.
- `url.definitions` (needs the module) asks for each actor a create with
  a body that does not decode, and for each function a call with one: a
  400 says it is served, a 404 that it is not. Nothing runs, if each
  router decodes before it creates or calls (**to verify** per router;
  ticket 24 shows Golem can leave an agent behind on a lookup).
- With `--url`, `layer`, `definitions` and `provider` are `skip`: the
  Layer is never built remotely (guides/cli.md, A deployment).

**Output.** stdout is the report (it is the answer, also when a check
fails): one line per check, `ok`, `warn`, `fail` or `skip`, its id, and
what it found, a fix on the next line, indented. `--json` prints one
document:

```json
{ "ok": false,
  "checks": [
    { "id": "module.found", "status": "ok",
      "message": "./dist/app.js (from package.json)" },
    { "id": "layer", "status": "fail",
      "message": "the application did not start: the database is not there",
      "fix": "make the Layer build: ..." } ] }
```

stderr: usage mistakes only, as one `shem:` line.

**Exit codes.** 0 no check failed (warnings allowed). 1 a check failed.
2 a usage mistake in doctor's own command line. 3 and 4 do not occur:
those conditions are check results.

**Providers.** memory and SQLite: all checks in process. Cluster: in
process when the module builds a runner's Layer, else `--url` to a
runner. Cloudflare and Golem: their modules usually cannot load in Node
(a Worker or Golem component entry), so `--url` is the form; with the
provider-less `Cli.app` and `--provider cloudflare-local`/`golem-local`
(ticket 57), checks join for Wrangler and Miniflare, or the `golem` CLI and
its local server. The deploy tickets (75, 76) add their tools' checks
(Wrangler signed in, `golem` installed) when they land.

**Refuses.** `--idempotency-key`, `--at`. Nothing that changes state
runs: the Layer is built and closed, and the probes run nothing.

**Open questions.**

- Exit 1 for a failed check, or the code the first failure would give
  another command (2, 3 or 4)? 1 keeps "doctor ran and found a problem"
  apart from doctor's own mistakes; the per-check status is in `--json`.
- Building the Layer runs its effects (opens a store, connects to a
  database). Acceptable for a diagnosis, but a `--no-build` may be
  wanted for production modules.
- Whether `url.definitions` should be opt-in (`--deep`), since it sends
  one request per definition.

## Use cases

- A developer whose `shem call` exits 3 runs `shem doctor` and reads
  `fail layer: the application did not start: SQLITE_CANTOPEN ...`.
- A coding agent that cannot get a first call to work runs `shem doctor
  --json` and fixes each failed check in order.
- CI runs `shem doctor --url "$PREVIEW_URL" -H "Authorization: Bearer
  $TOKEN"` after a deploy and fails the job unless every check passes.
- A developer on Golem learns from `versions` that the app resolved
  effect 4.1.2 while shem-golem pins 4.0.0.
- A newcomer who forgot `"shem": {"app": ...}` gets the three ways to
  name a module instead of a bare usage error.

## Help sketch

```text
DESCRIPTION
  check the setup the next shem command would use (module, versions,
  Layer, provider and store, --url) and say what is wrong and how to
  fix it; changes nothing

USAGE
  shem doctor [flags]

FLAGS
  --json    one JSON document: ok, and each check's status

INHERITED FLAGS
  --app module                  the application module (default:
                                $SHEM_APP, else "shem": {"app": ...}
                                in the nearest package.json)
  --url base                    check a deployment (default:
                                $SHEM_URL)
  --header, -H 'Name: value'    send a header with --url (repeatable)

GLOBAL FLAGS
  --help, -h       Show help information
  --version, -v    Show version information

$ shem doctor
ok    node            v24.11.0
ok    config          package.json "shem" is {"app": ...}
ok    module.found    ./dist/app.js (from package.json)
ok    module.loads
ok    module.app      2 actors, 4 functions
ok    versions        effect 4.1.2, shem 0.1.0
fail  layer           the application did not start: the database
                      is not there
      fix: make its Layer build (run it alone to see the cause)
skip  definitions     the Layer did not build
skip  provider        the Layer did not build
skip  url             no --url
(exit 1)
```

## Acceptance criteria

1. Against test/cli-app.ts: every in-process check is `ok` or `skip`,
   `provider` warns about memory, exit 0.
2. test/cli-app-broken.ts: `layer` fails naming "the database is not
   there"; `definitions` and `provider` skip; exit 1.
3. test/cli-app-unimplemented.ts: `definitions` fails naming `fn/greet`
   and `counter` as not implemented; exit 1.
4. test/cli-bad.ts: `module.app` fails, saying the default export is not
   `Cli.app`; exit 1.
5. A missing module file, and no module at all: `module.found` fails
   naming `--app`, `$SHEM_APP` and package.json; exit 1.
6. A `.ts` module whose relative imports end in `.js`: `module.loads`
   fails and names the specifier rule.
7. A malformed `"shem"` field or `$SHEM_URL` without a scheme: `config`
   fails.
8. test/cli-app-sqlite.ts: `provider` names the store file; an unwritable
   path fails.
9. `--url` to a running `Http.handler`: `url` ok; to a closed port: fails
   as unreachable; to a server answering HTML: fails as not Shem; behind
   `Http.verified` without headers: `url.auth` fails; with them, ok.
10. `--url` with a module: `url.definitions` is ok when all are served,
    fails naming each one the deployment lacks; no implementation ran
    (a counter's state is unchanged after).
11. `--json` prints one document matching the text, `ok` false exactly
    when the exit code is 1.
12. Two copies of effect loaded: `versions` fails.
13. A bad doctor flag: one `shem:` line on stderr, exit 2.
14. One `--url` run each against the Cloudflare Worker (Miniflare) and
    Golem's router passes `url` and `url.definitions` in their providers'
    tests.
15. guides/cli.md documents `doctor`, each check, and the exit codes.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: Expected says doctor changes nothing; Plan's `--url` probe is
  a `GET` answered 405 in Shem's words (a 404 needs a request that could
  run something), and adds a check for duplicate effect copies.
- 2026-12-16: built as `cli/doctor.ts` (one line in `root.ts`'s
  `commands`). Reuses the other commands' lookups: `modulePath` (now
  exported, its package.json walk split out as `packageModule` in
  `cli/app.ts`), `selectedTarget`, `expand` and `warnLiterals` (run
  with a Console of doctor's own, so what they would say on stderr
  becomes the `config` check), `headersOf`, `urlProblem` and
  `outgoing` (split out of `whereOf` and `exchange` in
  `cli/transport.ts`). `SystemStore` gained an optional `file`
  (`sqliteStore` sets it), so `provider` names the store file.
  Adjustments and open questions, decided:
  - Exit 1 for a failed check (open question 1, as the ticket leans);
    no `--no-build` and no `--deep` (open questions 2 and 3): the Layer
    is built and closed, and `url.definitions` runs whenever a module
    and `--url` are both given.
  - The tests are `test/cli-doctor.ts` (DOC1 to DOC10), not
    `test/cli.ts`, as `serve` and `completion` have files of their own.
  - `url.definitions` sends a body that is not JSON (`{`): Http.handler,
    the Worker and the Golem router all refuse it 400 before creating or
    calling, and answer 404 first for a definition they lack (checked
    in Http.handler's and the Golem router's source, and run against
    Http.handler and the Worker).
  - A 401 or 403 to the `GET /` is `url` ok (reached, JSON) and
    `url.auth` fail; any other JSON status than 405 fails `url` (a
    handler mounted under a prefix).
  - `versions` compares the effect package Node finds from the module's
    folder with the one shem runs on (each folder's `node_modules`,
    walking up), not copies loaded; a provider package's exact `effect`
    pin other than the one resolved fails it.
  - `--url` without a scheme, a bad `-H`, and `-H` with no URL named
    anywhere are doctor's own command line (exit 2); `$SHEM_URL`
    without a scheme, a malformed `"shem"` and an unknown target are a
    failed `config`.
  - `provider` on SQLite: the store file opens for writing (`r+`) and
    its folder is writable (the journal); a read-only file fails.
  - Waiting on ticket 57: `--provider` is not a doctor flag yet; a
    target without a `url` fails `config` (as `whereOf` refuses it);
    `layer` and `provider` read the provider from the module's Layer;
    the Wrangler and Miniflare, and `golem` CLI, checks do not exist.
    Recorded in ticket 57's Log.
  - Criterion 14: the Worker's run is `shem-cloudflare`'s
    `test/doctor-url.mjs` (CF-DOC1, CF-DOC2, passing); Golem's is
    `shem-golem`'s `scripts/doctor-url.mjs`, run by `test.sh` after
    `router-checks` (`doctor-url`, `doctor-url-lacking`), written but
    not yet run here: Golem servers were reserved for the coordinator.
- 2026-12-16: ticket 57 did the three items left to it: doctor reads
  `--provider`, a target's `provider` and `$SHEM_PROVIDER`; builds a
  module without its provider over memory for `layer` and
  `definitions`; and checks the provider chosen without starting it
  (cloudflare-local: shem-cloudflare, esbuild and Miniflare, not
  Wrangler, which cloudflare-local does not use; golem-local: the
  `golem` CLI and `--golem-server`, then a failure while its component
  is not generated). test/cli-doctor.ts DOC11.
- 2026-12-17: verified on Golem by the coordinator (S7 of shem-golem's
  test:parallel at 78608691, 151 ok): `doctor-url` and
  `doctor-url-lacking` pass, so criterion 14's Golem half holds.
