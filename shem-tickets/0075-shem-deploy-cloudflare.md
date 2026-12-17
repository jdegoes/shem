---
id: 75
title: "shem deploy cloudflare deploys an application as a Worker"
state: closed
kind: feature
area: [core, provider-cloudflare, docs]
assignee: agent (ticket 75)
created: 2026-12-16
updated: 2026-12-17
decisions: [495, 507]
resolution: "built: shem deploy cloudflare generates the Worker entry and config from the module and runs wrangler deploy (or --dry-run, --temporary); accepted on the stand-in Wrangler and Miniflare (decision 507); the real-account runs are ticket 98"
closed_by: 428581fa
---

## Problem

Deploying a Shem application to Cloudflare means hand-writing a Worker entry
(`host({ actors, functions })`, as shem-cloudflare's src/worker.ts), bundling
it, and writing a Wrangler config with the Durable Object binding. It is easy
to automate: the provider uses one Durable Object class for every actor type
and function (`ShemActor`, bound as `SHEM`), so the config is fixed and adding
or renaming actor types needs no Durable Object migration
(research/shem-cli-landscape.md, Deploy wrapping notes, corrected 2026-12-16).

## Expected

`shem deploy cloudflare [--name n] [--dry-run] [--temporary] [--yes]`
generates the Worker entry from the module, bundles it (esbuild, as
shem-cloudflare's build), writes `wrangler.jsonc` if absent (name, main,
compatibility date and flags `nodejs_compat` and `enable_request_signal`,
binding `SHEM` to class `ShemActor`, one migration creating the class), and
runs `wrangler deploy`, printing the URL to use with `--url`. `--dry-run` runs
`wrangler deploy --dry-run --outdir`; `--entry <file>` deploys an entry the
user wrote instead of a generated one. Rollback, versions and auth are
Wrangler's (ticket 77).

## Plan

- The module's implementations must be hostable in a Worker (no Node-only
  Layers): `host`'s own startup check refuses one, and `deploy` reports it
  before uploading.
- With ticket 57's provider-less modules the entry is generated directly;
  until then `deploy cloudflare` takes an `--entry <file>` the user wrote
  (named as ticket 76's, for symmetry).
- An existing `wrangler.jsonc` is kept, checked for the binding and class, and
  never rewritten; the migration is added only if the class is new.
- Wrangler is a peer: say how to install it if missing.

## Done when

- shem-cloudflare's tests generate the entry and config for a test app and run
  it on Miniflare (`--dry-run` output), and a manual deploy to a Cloudflare
  account is recorded once.
- Documented in guides/cli.md and the Cloudflare provider page.

## Spec

`shem deploy cloudflare` turns the application module into a Cloudflare
Worker and deploys it, so that every other command reaches it with
`--url`. It is one local action: generate, bundle, then run Wrangler's
one deploy command (`wrangler deploy`). Versions, rollback, secrets, logs
and sign-in stay Wrangler's (ticket 77 lists and rolls back).

Forms:

- `shem deploy cloudflare [--name <n>] [--entry <file>] [--yes] [--json]`
  deploys.
- `shem deploy cloudflare --dry-run [--outdir <dir>]` builds everything
  and runs `wrangler deploy --dry-run --outdir`, uploading nothing.
- `shem deploy cloudflare --temporary` deploys with Wrangler's temporary
  preview account (`wrangler deploy --temporary`, Wrangler 4.102.0 and
  later; it errors if credentials exist and prints a URL to claim the
  Worker within 60 minutes: research/shem-cli-landscape.md, Cloudflare
  Wrangler).
- `shem deploy` alone, or with another word, is a usage mistake naming
  `cloudflare` and `golem`; `shem deploy memory|sqlite|cluster` says
  those have no platform to deploy to and points at `shem serve` (ticket
  56).

Inputs:

- The module, found as every command finds it (`--app`, `$SHEM_APP`,
  package.json's `"shem": {"app"}`). It must be one a Worker can host: its
  implementations without a provider (ticket 57's `Cli.app(definitions,
  implementations)`), needing no Node-only service. A module that includes
  its provider is refused, since the Worker supplies its own (the
  Cloudflare provider's `host`). Until ticket 57 lands, `--entry <file>`
  names a Worker entry the user wrote (as shem-cloudflare's
  src/worker.ts); with `--entry` the module is not read.
- `wrangler.jsonc` in the project folder (the nearest package.json's).
  When absent it is written once: name, `main` (the generated bundle),
  compatibility date and flags `nodejs_compat` and `enable_request_signal`
  (as shem-cloudflare's Miniflare tests), the Durable Object binding
  `SHEM` to class `ShemActor`, and one migration creating `ShemActor`.
  From then on it is the user's: never rewritten, only checked for that
  binding and class. A config whose `main` is not the generated bundle is
  taken as the user's own entry and deployed as it is, with a note.
- The name: `--name`, else the existing config's, else the package.json
  `name` made a valid Worker name; with none, a usage mistake asking for
  `--name`.
- Generated files (the entry, `host({ actors, functions })`, and its
  bundle) go to `.shem/deploy/cloudflare/`, rewritten on every deploy and
  not meant to be edited.

Outputs:

- stdout: the deployed Worker's base URL, alone on one line, so
  `export SHEM_URL=$(shem deploy cloudflare --yes)` works. With `--json`,
  one object: `{"provider":"cloudflare","name":"counter-app",
  "url":"https://counter-app.<sub>.workers.dev","version":"<id>",
  "temporary":false}` (`claimUrl` and `expires` with `--temporary`).
  `version` is the version id Wrangler reports, when it reports one
  (**to verify** against Wrangler's output).
- With `--dry-run`: stdout is the outdir's path; `--json` gives
  `{"provider":"cloudflare","dryRun":true,"outdir":…,"config":…,
  "writes":[…]}` (`writes` names project files a real deploy would write,
  such as a new `wrangler.jsonc`). A dry run writes nothing outside the
  outdir and `.shem/`.
- stderr: each step as a `shem:` line, Wrangler's own output passed
  through, and a note when the deployed routes are open to any caller
  (the generated entry serves Shem's routes without a verifier; see Open
  questions).

Changes and confirmation: on a terminal, `deploy` says what it will
deploy (name, account as Wrangler reports it, whether `wrangler.jsonc`
is new) and asks; `--yes` skips the question. Not on a terminal and
without `--yes`, it refuses (exit 2). `--dry-run` never asks.

Exit codes (the CLI's convention, read for a deploy):

- 0: deployed (or the dry run built).
- 1: the deploy failed: Wrangler refused it, or the upload failed for a
  reason other than below; Wrangler's reason is on stderr.
- 2: a usage mistake: the command line; no module; a module with its
  provider, or one a Worker cannot host; a `wrangler.jsonc` without the
  `SHEM` binding to `ShemActor`; no name; not on a terminal without
  `--yes`; Wrangler not installed (with how to install it).
- 3: the application did not start: the Worker's startup threw (a
  `functions` Layer that fails, as `host` checks at startup, so
  `wrangler deploy` refuses it), or Cloudflare cannot be reached.
- 4: not authorized: Wrangler is not signed in, or its credentials are
  refused (`--temporary` exists for that case).

Per provider and mode:

- Cloudflare is the only target. The module's own provider, if any, is
  never used; `--provider` (ticket 57) is refused.
- In process versus `--url`: `deploy` never calls an application;
  `--url`, `-H` and `--idempotency-key` are refused. After it, every
  command works against the printed URL as against any deployment.
- `serve`: unrelated; a local server is not a deploy target.
- What a redeploy does to running actors is the provider's documented
  rule: each Durable Object adopts the newest code when it next starts,
  and one whose snapshot no longer decodes is not hosted and answers
  `Unavailable` (shem-cloudflare's README, Deploys). Adding, renaming or
  removing an actor type needs no Durable Object migration, since every
  actor and function lives in the one class `ShemActor`.

Refuses: the cases under exit 2 above; `--dry-run` with `--temporary`
(nothing to claim); `--outdir` without `--dry-run`; `--entry` with a
module that is also given by `--app` (one source of the Worker).

Open questions:

- How a deployed Worker is protected. The generated entry serves Shem's
  routes to anyone with the URL. Whether `Cli.app` grows an option (a
  verifier the entry wraps around the Worker with `Http.verified`) is
  open; until then `deploy` warns on stderr.
- Whether `host` can take the module's implementations as ticket 57
  shapes them (a Layer), or the module must also say which actors it
  hosts in the Worker's form (`{ actors, functions }`). **Inference:** a
  small adapter in shem-cloudflare; to settle with ticket 57.
- The migration's storage backend (`new_sqlite_classes` or the
  key-value backend): it cannot change in place later
  (research/shem-cli-landscape.md, Deploy wrapping notes), so it is
  chosen once, before the first user deploys.
- Where `shem deploy cloudflare` resolves its code: **inference:** from
  shem-cloudflare in the project's dependencies, so `shem` itself stays
  free of Cloudflare code; missing, it says to install it (exit 2).

## Use cases

- A developer with a working local app runs `shem deploy cloudflare` and
  then `shem call counter null next --url <printed URL>` against it.
- A CI job runs `shem deploy cloudflare --yes --json`, reads `.url` with
  `jq`, and runs a smoke `shem call` against it, failing the job on any
  non-zero exit.
- A coding agent with no Cloudflare account runs `shem deploy cloudflare
  --temporary --yes` to check that its change hosts and answers on real
  Workers, and hands the claim URL to its user.
- A reviewer runs `shem deploy cloudflare --dry-run` to see the generated
  entry, bundle and config before anything is uploaded.
- A developer whose Layer needs a Node-only service learns before any
  upload why the app cannot run in a Worker (exit 2 or 3, the reason on
  stderr).

## Help sketch

```text
DESCRIPTION
  deploy the application to Cloudflare as a Worker (wrangler deploy);
  print its URL

USAGE
  shem deploy cloudflare [flags]

FLAGS
  --name name       the Worker's name (default: wrangler.jsonc's, else
                    package.json's name)
  --entry file      a Worker entry you wrote, deployed instead of one
                    generated from the module
  --dry-run         build the entry, bundle and config; upload nothing
  --outdir dir      where --dry-run writes (default:
                    .shem/deploy/cloudflare/dry-run)
  --temporary       deploy to a temporary account, no sign-in needed;
                    claim it within 60 minutes
  --yes             do not ask before deploying
  --json            print the deployment as JSON

INHERITED FLAGS
  --app module      the application module (default: $SHEM_APP, else
                    "shem": {"app": ...} in the nearest package.json)

EXAMPLES
  # deploy, then call it
  shem deploy cloudflare --yes
  https://counter-app.example.workers.dev
  shem call counter null next --url https://counter-app.example.workers.dev
  1

  # as JSON, for a script
  shem deploy cloudflare --yes --json
  {"provider":"cloudflare","name":"counter-app",
   "url":"https://counter-app.example.workers.dev",
   "version":"5c1e...","temporary":false}

  # see what would be deployed
  shem deploy cloudflare --dry-run
  .shem/deploy/cloudflare/dry-run
```

## Acceptance criteria

1. Given a provider-less test app (ticket 57) and no `wrangler.jsonc`,
   `shem deploy cloudflare --dry-run` writes the entry, bundle and config
   to the outdir, prints the outdir on stdout, writes nothing else in the
   project, and exits 0.
2. The generated config has the name, `main`, compatibility date and
   flags `nodejs_compat` and `enable_request_signal`, the binding `SHEM`
   to `ShemActor`, and one migration creating `ShemActor`; the generated
   bundle runs on Miniflare with that config and answers `shem call
   --url` for every target of the test app.
3. Given an existing `wrangler.jsonc` with the binding, a deploy leaves
   it byte for byte unchanged; given one without it, exit 2 naming the
   missing binding.
4. Adding an actor type to the test app and deploying again changes no
   migration in the config.
5. A module that includes its provider, a module whose Layer needs a
   Node-only service, no module, no name, `--outdir` without
   `--dry-run`, `--dry-run --temporary`, `--url`, and `deploy` with no
   provider word each exit 2 with one `shem:` line naming the cause.
6. `shem deploy memory`, `sqlite` and `cluster` exit 2 and name `shem
   serve`.
7. Not on a terminal and without `--yes`, `deploy` exits 2 before
   building; on a terminal it asks, and `--yes` skips the question.
8. With Wrangler missing from the path, exit 2 with how to install it.
9. A test app whose `functions` Layer fails at startup exits 3, with the
   Layer's error on stderr (Miniflare in tests; the real deploy in the
   manual record).
10. Wrangler not signed in (and `--temporary` not given) exits 4.
11. A successful deploy prints only the URL on stdout; `--json` prints
    one object with `provider`, `name`, `url`, `version` (when reported)
    and `temporary`, valid against its schema (ticket 79).
12. ~~A manual deploy to a Cloudflare account, and one with `--temporary`,
    are recorded once in the Log with the commands and output.~~ Moved
    to ticket 98 (decision 507): the stand-in Wrangler is the bar.
13. guides/cli.md and the Cloudflare provider page document the command,
    the files it writes and owns, the open-routes warning, and the exit
    codes; the Shem guide's command line section names it.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
  Renamed `--worker` to `--entry` (shared with ticket 76) and named it in
  Expected.
- 2026-12-16: ticket 78 left `deploy --target <name>` here (its
  criterion 10): after a deploy that is not `--dry-run`, call
  `recordDeployment(name, { url, provider: "cloudflare" })` from
  `cli/targets.ts`, which writes the URL and platform into the target
  (built and tested in test/cli.ts CLI17).
- 2026-12-16: ticket 57 settled the open question on `host`: an adapter
  in shem-cloudflare, `hostApp(application)` (`src/app-host.ts`), takes
  a module without its provider and gives `host`'s `{ ShemActor, worker
  }`, collecting the actor implementations from the module's Layer; the
  generated entry is the one `src/local.mjs` writes for cloudflare-local
  (with `shem/cli` bundled as `cli/app.js` only).
- 2026-12-17: built, every criterion but 12 met and tested; open until
  the manual deploys (criterion 12) are recorded. `cli/deploy.ts`
  (`deploy`, its `cloudflare` subcommand, `--entry` exported for ticket
  76) and shem-cloudflare's `src/deploy.mjs` (`shem-cloudflare/deploy`:
  prepare, account, build, deploy), reusing `src/local.mjs`'s bundle
  (now its exported `bundle`) and `hostApp`. Tests: core
  `test/cli-deploy.ts` (DEP1 to DEP6, a deployer of the test's own:
  criteria 5, 6, 7, 10, 11 and ticket 78's criterion 10) and
  shem-cloudflare `test/cli-deploy.mjs` (CD1 to CD9, a stand-in
  Wrangler, `test/wrangler-stub.mjs`, and the files written run on
  Miniflare: criteria 1 to 5, 8 to 11). Docs: guides/cli.md, the
  Cloudflare provider page, the Shem guide, shem-cloudflare's README.
  Checked by hand with Wrangler 4.175.0 (in a scratch folder, not
  signed in): `wrangler deploy --dry-run` on the generated config and
  bundle exits 0 (Total Upload 2078.33 KiB / gzip 431.97 KiB, the
  binding `env.SHEM (ShemActor)`); `wrangler dev --local` on them
  answered `shem call --url` for every target of shem-cloudflare's
  test app as memory does; `wrangler whoami --json` signed out prints
  `{"loggedIn":false}` and exits 1.
  **Never exercised against real Cloudflare** (no deploy was made, by
  instruction): the upload; `whoami --json` signed in (its `accounts`
  read for the question); the `deploy` entry of Wrangler's output file
  (`targets`, `version_id`) after a real upload, read as Wrangler
  4.175.0's source writes it; `--temporary`'s claim lines (`Claim URL:`,
  `Claim within:`, from the same source); and the text that classifies
  a failed upload (exit 4 auth, 3 startup `[code: 10021]` or not
  reached, else 1). Criterion 12 is John's: `shem deploy cloudflare
  --yes` and `--temporary --yes` from a project with shem-cloudflare
  and wrangler installed, recorded here.
  Open questions decided: the storage backend is SQLite (see the next
  entry for its form);
  protection stays a warning on stderr, with `--entry` (an entry that
  wraps the Worker with `Http.verified`) as the way to protect it;
  `deploy` resolves its code from shem-cloudflare in the project
  (`shem-cloudflare/deploy`), missing it exit 2 saying to install it.
  Adjustments: (1) the bundle is started once on Miniflare before any
  upload (also in a dry run), so criterion 9's failing Layer is exit 3
  before uploading; without Miniflare installed that check is skipped
  with a note. A Layer that fails in Node is not refused there: the
  Worker's startup is the judge. (2) A dry run without a config writes
  the config to the outdir (`main` `worker.mjs`, beside copies of the
  entry and bundle) and runs Wrangler there, its own build in
  `<outdir>/wrangler/`, so Wrangler's `.wrangler/` stays in the outdir
  too; with a config it runs on the project's. (3) Besides
  `wrangler.jsonc`, Wrangler's other config names (`wrangler.json`,
  `wrangler.toml`, in its order) count as the existing config; a TOML
  one is checked for the binding by its keys only. (4) Criterion 5's
  "one `shem:` line": the step lines (`shem: building ...`) may precede
  it; the tests check exactly one other `shem:` line, the last.
  (5) `shem deploy golem` is exit 2 ("not available yet") until ticket
  76. (6) Ticket 79's schema does not exist yet: the JSON is checked
  against its keys and types in the tests. (7) `url` is `null` in the
  JSON, with a note, if Wrangler reports none (`workers_dev` off).
  (8) `--temporary` checks Wrangler's version (4.102.0 or later, exit
  2); `--name` is passed to Wrangler and must be a Worker's name.
- 2026-12-17: the generated config declares `ShemActor` in `exports`
  (`{"type": "durable-object", "storage": "sqlite"}`) instead of a
  `migrations` entry, and the existing-config check accepts either form
  (exit 2 naming the class when neither declares it; CD3). Sources,
  accessed 2026-12-17: Cloudflare's
  <https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/>,
  now "Durable Object class exports" ("The `exports` field replaces the
  imperative `migrations` array used by older Workers"; a new SQLite
  class is `"storage": "sqlite"` under `exports`; "Storage type is
  immutable once a namespace exists"); its legacy migrations page ("For
  new Workers, use the declarative exports field instead of the
  migrations array"); and the Durable Objects pricing page (the Free
  plan has only SQLite-backed Durable Objects). Wrangler 4.175.0 (the
  version tested) accepts it: its `config-schema.json` has `exports`
  (`DurableObjectExport`, `storage` `sqlite` or `legacy-kv`, "mutually
  exclusive with `migrations`"); `wrangler deploy --dry-run` on the
  generated config exits 0 with no warning, and `wrangler dev --local`
  on it answered every target of the test app. The first Wrangler
  version with `exports` was not looked up (not needed: 4.175.0 takes
  it). cloudflare-local (`src/local.mjs`) reads no Wrangler config: its
  Miniflare options name the class themselves (`durableObjects: { SHEM:
  "ShemActor" }`), key-value-backed, as before; left so, since its kept
  `.shem/cloudflare/` storage would not carry over. The deploy's own
  startup check and the tests' Miniflare runs of the generated files
  use SQLite-backed objects, as the config declares.
- 2026-12-17: cloudflare-local's Durable Objects are now SQLite-backed
  (Miniflare's `durableObjects: { SHEM: { className: "ShemActor",
  useSQLite: true } }`, checked against the installed Miniflare's types),
  the backend the generated `exports` config declares, so a local run
  stores what a deploy stores; the earlier Log line keeping it
  key-value-backed is superseded. Its store is marked
  (`.shem/cloudflare/backend`, `sqlite`); one an earlier
  cloudflare-local wrote (files, no marker) is refused, exit 2, saying
  to move it aside (`mv .shem/cloudflare .shem/cloudflare.kv`), never
  opened or mixed; `shem doctor` fails its provider check the same way
  (shem-cloudflare `test/cli-local.mjs` CLI-CF7; ticket 57's Log).
- 2026-12-17: closed by John's ruling (decision 507): the stand-in
  Wrangler and Miniflare are the bar; criterion 12, the manual deploys on
  a Cloudflare account, moved to ticket 98. Wrangler 4.175.0 does have
  `deploy --temporary` (hidden from `--help`; `temporaryArgDefinition` in
  its `wrangler-dist/cli.js`), as the earlier Log lines assume.
