---
id: 59
title: "shem init scaffolds an application"
state: closed
kind: feature
area: [core, provider-cloudflare, provider-golem, docs]
assignee: agent (ticket 59 branch)
created: 2026-12-16
updated: 2026-12-17
decisions: [495]
resolution: fixed
closed_by: 2aa70367
---

## Problem

Starting a Shem application means copying an example by hand: definitions,
implementations, a `Cli.app` module, package.json's `"shem"` field, and a
provider's files (golem.yaml, a Worker entry). `golem new`, `wash new` and
`encore app create` start a project in one command
(research/shem-cli-landscape.md).

## Expected

`shem init [dir] [--provider memory|sqlite|cloudflare|golem]` writes a small
working application (a counter actor and a greeting function), its tests, its
package.json (with `"shem": {"app"}`), and, for Cloudflare or Golem, the files
`shem deploy` uses, then prints the next commands. Every template's module
leaves its provider out (`Cli.app(definitions, implementations)`, ticket 57),
so it runs on any provider with `--provider`; while Shem is not on npm, its
`shem` dependency is a `file:` path to the package running `init`.

## Plan

- Templates kept in the shem package and tested by generating each and running
  its tests.
- Refuse a non-empty folder unless `--force`.
- Golem's template pins effect to the Golem Effect SDK's version (4.0.0
  today).

## Done when

- A test runs `shem init` for each provider into a temp folder, installs,
  builds, and runs `shem call` against it (Golem and Cloudflare in their
  packages' tests).
- The website's quick start uses it.

## Spec

`shem init` writes a small working application into a folder: a local
action, no route, no module needed. It never prompts, so a script or a
coding agent runs it as a human does.

Form: `shem init [dir] [--provider memory|sqlite|cloudflare|golem]
[--name <package>] [--force] [--dry-run] [--json]`.

- **dir** defaults to the working folder, and is made if missing.
- **`--provider`** names where the application is meant to run (default
  `sqlite`, so keys `create` prints outlive a command); see the open
  question on its name. Every template writes the same module form, the
  one without its provider (ticket 57), so any template's application
  also runs on the others with `--provider`; the choice sets the default
  provider and adds the deploy target's files.
- **What every template writes**: `package.json` (`--name`, else the
  folder's name made a valid npm name; `"type": "module"`; scripts
  `build`, `test`; `effect`, `shem`; `"shem": {"app": "./dist/app.js",
  "provider": ...}` with `sqlite`, `memory`, `cloudflare-local` or
  `golem-local`), `tsconfig.json`, `.gitignore` (`node_modules`, `dist`,
  `.shem`), `src/definitions.ts` (an actor `counter` with a constructor
  `{ start: number }` and methods `next` and `add`, and a function
  `greet`), `src/implementations.ts`, `src/app.ts`
  (`Cli.app(definitions, implementations)`), a test that calls each
  through `shem` on memory, and a short `README.md` with the commands
  below.
- **`shem` dependency.** Shem is not on npm (the website's Quickstart), so
  `shem` is `file:` the package running `init`, with an `.npmrc` holding
  `install-links=true`, as the providers' packages do; `effect` is the
  version that package uses. Once Shem is published, a version range.
- **cloudflare** adds what `shem deploy cloudflare` (ticket 75) reads
  beyond the module (at least the Worker's name), and `wrangler` and
  `miniflare` as dev dependencies; implementations stay Worker-hostable
  (no Node-only imports).
- **golem** adds what `shem deploy golem` (ticket 76) reads beyond the
  module (the application's name and `local`/`cloud` environments, as
  shem-golem's `golem.yaml` has), pins `effect` to the Golem Effect SDK's
  version (4.0.0 today) and adds `@golemcloud/effect-golem` at the version
  shem-golem uses. The `golem` CLI is needed later, not by `init`.
- **memory** and **sqlite** add nothing more: `shem serve` is their
  deploy story (ticket 56).
- **A folder that is not empty** is refused (exit 2), listing the files
  in the way, unless `--force`, which writes the template's files over
  any of the same name and leaves every other file as it is.
- **`--dry-run`** prints the files it would write, and writes none.
- **Output.** stdout, as `list` does: human text by default, the files
  written, one per line, then the next commands:

  ```text
  cd hello && npm install && npm run build && npm test
  shem call counter '{"start":0}' next
  shem serve
  ```

  (and `shem deploy cloudflare` or `shem deploy golem` for those).
  `--json` prints one object: `{"dir", "provider", "files": [...],
  "next": [...]}`, `dir` absolute, with `"written": false` under
  `--dry-run`. stderr holds only `shem:` messages.
- **Nothing installed or built**: `init` writes files only; the next
  commands install. (Golem's `golem new` and wasmCloud's `wash new`
  start a project from a template, shem-cli-landscape.md; whether they
  install was not recorded there.)
- **Exit codes.** 0 written (or listed, with `--dry-run`); 2 a usage
  mistake (an unknown provider, a folder not empty without `--force`,
  `dir` a file, a name npm refuses, `--app`, `--url` or `-H` given, which
  `init` does not use); 1 a write that failed (`shem: cannot write ...`),
  with the files already written listed so they can be removed.

Open questions:

- The flag's name: `init --provider cloudflare` names a platform, where
  the shared `--provider` (ticket 57) names `cloudflare-local`; `--for` or
  `--target` would keep one meaning per flag name, but ticket 78 uses
  `--target` for deployments.
- Which files tickets 75 and 76 read beyond the module (a Wrangler config
  and `golem.yaml` written once and checked in, or generated at each
  deploy): `init` writes exactly those.
- Whether `init` writes an `AGENTS.md` pointing at the agent skill and
  `llms.txt` (ticket 80).
- Default `sqlite` or `memory`.

## Use cases

- A developer new to Shem runs `shem init hello`, then the printed
  commands, and has a counter answering `shem call` within minutes.
- A developer starting a Worker runs `shem init api --provider
  cloudflare`, runs it locally with `--provider cloudflare-local`, then
  `shem deploy cloudflare`.
- A coding agent asked for a Golem application runs `shem init --provider
  golem --json`, reads the `next` commands, runs them, and builds on the
  generated definitions instead of copying an example by hand.
- CI generates every template into a temp folder, installs, builds and
  runs its tests and one `shem call`, so a template that breaks fails the
  build.
- A developer adds Shem to an existing package with `shem init --force
  --dry-run` to see what would be overwritten before writing.

## Help sketch

```text
DESCRIPTION
  write a small working application (a counter actor, a greeting
  function, its tests) into a folder; print the next commands

USAGE
  shem init [flags] [<dir>]

ARGUMENTS
  dir string           the folder (default: the working folder);
                       made if missing (optional)

FLAGS
  --provider name      memory, sqlite, cloudflare or golem: where it
                       is meant to run (default: sqlite)
  --name package       the package's name (default: the folder's)
  --force              write into a folder that is not empty,
                       over files of the same name
  --dry-run            list the files; write none
  --json               print {"dir", "provider", "files", "next"}

EXAMPLES
  shem init hello
  # hello/package.json
  # hello/src/definitions.ts
  # ...
  # next:
  #   cd hello && npm install && npm run build && npm test
  #   shem call counter '{"start":0}' next
  #   shem serve

  shem init .
  # stderr: shem: . is not empty (package.json, src/); --force
  #         writes over the template's files   (exit 2)
```

## Acceptance criteria

1. `shem init <tmp> --provider p`, for each of memory, sqlite,
   cloudflare and golem, writes the files listed above and exits 0; then
   `npm install`, `npm run build` and `npm test` pass in it (cloudflare
   in shem-cloudflare's tests, golem in shem-golem's test.sh).
2. In each generated folder, `shem call counter '{"start":0}' next`
   prints 1 and `shem call fn/greet name=Ada` prints the greeting, with
   no flags (package.json names the app and provider).
3. A sqlite template's `shem create counter start:=5` key is called by a
   later command; a memory template's prints the memory note.
4. The golem template pins `effect` to 4.0.0 (the SDK's) and deploys with
   `shem deploy golem` against a local server; the cloudflare template
   deploys with `shem deploy cloudflare --dry-run`.
5. A folder that is not empty exits 2 and lists what is in the way;
   `--force` writes the template's files and leaves the others.
6. `--dry-run` writes nothing and lists the same files a real run writes.
7. `--json` prints one object with `dir`, `provider`, `files` and `next`.
8. An unknown provider, `dir` naming a file, an invalid `--name`, or
   `--url`/`--app`/`-H` exit 2; a write that fails exits 1 listing the
   files written.
9. `init` never prompts: it runs with stdin closed.
10. `shem init --help` prints the help above; `shem --help` lists `init`.
11. The website's Quickstart starts with `shem init`, and guides/cli.md
    and the guide document it.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent). Expected now says every template writes the
  module without its provider (ticket 57) and that `shem` is a `file:`
  dependency while Shem is not on npm.
- 2026-12-17: built: `shem init` (`code/shem/src/shem/cli/init.ts`,
  its templates in `cli/templates.ts`), tested by
  `code/shem/test/cli-init.ts` (memory and sqlite generated into a
  temporary folder, installed with shem from this repository as their
  `file:` dependency, built, their tests run, called with no flags,
  served and called over `--url`; the cloudflare and golem templates'
  files; not empty, `--force`, `--dry-run`, `--json`, the mistakes, a
  failed write, stdin closed, help), shem-cloudflare's
  `test/cli-init.mjs` (the cloudflare template installed, built,
  tested, called on cloudflare-local with no flags, a created key
  called later, served and called over `--url`) and shem-golem's
  `scripts/cli-init.mjs` in test.sh's setup part (the golem template
  installed, built, tested and called on memory: no server needed).
- 2026-12-17: open questions, as chosen. The flag stays `--provider`:
  it is the shared flag (effect/cli refuses a command flag that
  repeats a shared one's name), read by `init` with its own four values
  (`cloudflare-local` and `golem-local` are refused with "did you mean
  cloudflare/golem"), and said in `init --help`'s description rather
  than its FLAGS block. The default is `sqlite`. `init` writes no
  `wrangler.jsonc` or `golem.yaml`: tickets 75 and 76 write each once,
  when absent, at the first deploy, named from package.json's `name`;
  what `init` adds for them is the provider's package (`shem-cloudflare`
  or `shem-golem`, `file:` beside the running shem, where their deploys
  resolve their code and where cloudflare-local and golem-local find
  their launchers), and for cloudflare esbuild, Miniflare (at
  shem-cloudflare's versions) and Wrangler (`^4.102.0`, which has
  `--temporary`). No `AGENTS.md` until ticket 80 has a skill to point
  at.
- 2026-12-17: adjusted: the golem template does not pin `effect` to
  4.0.0 in its package.json. The `shem` command needs effect 4.1
  (`@effect/platform-node-shared` 4.1.2 requires `^4.1.2`; with effect
  4.0.0 the CLI does not load, and with platform-node-shared 4.0.0
  overridden it fails at its first pipe), so an application pinned to
  4.0.0 cannot run `shem` at all. Its `effect` is the running shem's,
  as in the other templates; the Golem Effect SDK (at shem-golem's
  version) brings its own 4.0.0, and ticket 76's generated component
  (`.shem/deploy/golem/`, its package.json pinning effect to the SDK's
  version, per its spec) is where the pin applies: code needing a newer
  effect fails that build (76's exit 1). Criterion 4's pin is met
  there, when 76 lands.
- 2026-12-17: small additions: `.wrangler` in the cloudflare
  template's `.gitignore`; `--force` marks each file it writes over
  (`(replaces the file there)`, and `"replaced"` in `--json`), for the
  `--force --dry-run` use case; `--golem-server` is refused beside
  `--app`, `--url` and `-H` (`--target` is not, since `$SHEM_TARGET`
  fills it).
- 2026-12-17: not testable until the tickets they need land:
  `shem deploy cloudflare --dry-run` on the cloudflare template
  (criterion 4) waits on ticket 75; the golem template's `shem call`
  with no flags on golem-local (criterion 2: golem-local stops before
  starting, exit 3, until 76 generates the component) and
  `shem deploy golem` against a local server (criterion 4) wait on
  ticket 76, whose checks belong in shem-golem's test.sh beside
  `scripts/cli-init.mjs`. Every other criterion holds, with a test.
- 2026-12-17: CLI-INIT-GL1 failed shem-golem's test:parallel setup (it
  passed run alone): in parallel's clone the core is a link to the
  checkout's, so `init` names the checkout's shem-golem, and the check
  wanted the clone's path. It now asks for a `file:` dependency on a
  directory holding the shem-golem package.
- 2026-12-17: tightened on main-18's review: the dependency's real path
  must be the shem-golem beside the real path of the shem that ran
  `init` (this package, or the checkout's in parallel's clone);
  CLI-INIT-GL1-MUTANT shows another copy of shem-golem is caught. Both
  pass alone and in parallel's clone (setup part).
