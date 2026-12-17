---
id: 78
title: "Named targets for deployments (--target and shem.json)"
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

Calling a deployment repeats `--url` and `-H` on every command; Golem has
environments and profiles, Wrangler environments
(research/shem-cli-landscape.md, Patterns 11).

## Expected

A `shem.json` (or package.json's `"shem": {"targets"}`) names targets: `{
"prod": { "url": "https://...", "headers": { "Authorization": "Bearer
${PROD_TOKEN}" }, "provider": "cloudflare" } }`; `--target prod` (or
`$SHEM_TARGET`) uses one. Values may name environment variables, never hold
secrets literally (warn when they do). `shem targets [--json]` lists them,
header names but never values.

## Plan

- Precedence: flags over target over environment.
- `deploy` records the URL it deployed to in the target it was given.

## Done when

- test/cli.ts covers lookup, precedence and environment expansion; documented.

## Spec

A project names the places its application runs, and `--target <name>`
picks one, so a command need not repeat `--url` and `-H`.

- **Where targets live.** `shem.json`, found walking up from the working
  folder as `package.json` is found for `"shem": {"app"}`, or the
  `"targets"` object under `"shem"` in the nearest `package.json`. The
  nearer file wins; both in one folder is a mistake (exit 2, naming both),
  so a target is never defined twice.
- **Shape.**

  ```json
  { "targets": {
      "prod": { "url": "https://shem.example.com",
                "headers": { "Authorization": "Bearer ${PROD_TOKEN}" },
                "provider": "cloudflare" },
      "dev": { "provider": "sqlite:.shem/dev.db" } } }
  ```

  A target has `url` (a deployment, `http://` or `https://`), `headers`
  (name to value, sent as `-H` sends them), `provider`, and `app` (a
  module path, resolved against the file's folder, for a target whose
  module differs). With `url`, `provider` names the platform it runs on
  (`cloudflare`, `golem`, `cluster`, `http`), read by `deploy`,
  `rollback` and `doctor` (tickets 75 to 77, 63), not by calls. Without
  `url`, `provider` is ticket 57's in-process provider (`memory`,
  `sqlite[:file]`, `cloudflare-local`, `golem-local`) and the module must
  leave its provider out. A target with neither is a mistake. An unknown
  key is refused, naming it and the key it may misspell, as Shem's
  options objects refuse one (README, Policies).
- **Environment variables.** `${NAME}` in `url`, `headers` values and
  `app` is replaced by the variable's value when the target is used
  (`$${` writes a literal `${`). An unset variable is a mistake (exit 2,
  naming the target and the variable), never an empty value sent.
  Nothing else is expanded: no `$NAME`, no defaults, no commands.
- **Secrets.** A header value with no `${...}` in a header that carries
  credentials (`Authorization`, `Proxy-Authorization`, `Cookie`, or a
  name holding `token`, `secret`, `key` or `auth`, case ignored) is
  warned about on stderr each time it is used (`shem: warning: target
  "prod" holds a literal Authorization header; name an environment
  variable, ${PROD_TOKEN}`); the command still runs. Likewise a `url`
  holding a password (`https://user:pass@...`).
- **Selection.** `--target <name>` on every command that reaches an
  application (`call`, `trigger`, `submit`, `attach`, `create`, `list`,
  and the new ones: `cancel`, `timers`, `inspect`, `calls`, `actors`,
  `events`, `try`, `mcp`, `doctor`, `deploy`, `rollback`); else
  `$SHEM_TARGET`; else no target. There is no default target in the file:
  a command with no target never reaches a deployment by surprise.
- **Precedence.** Flags over the target over the environment: `--url`
  replaces the target's `url`, and the target's `url` replaces
  `$SHEM_URL`; `--app` replaces its `app`, which replaces `$SHEM_APP`
  and package.json's `"app"`; `--provider` replaces its `provider`. A
  `-H` of a header the target names replaces it; other `-H` are added.
  A target with `url` and `--provider` together is a mistake, as `--url`
  with `--provider` is.
- **Listing.** `shem targets [--json]` prints each target: name, `url`,
  `provider`, the file it is in, and its header names, never their
  values. `--json`: `[{"name":"prod","url":"https://...","provider":
  "cloudflare","headers":["Authorization"],"file":"/.../shem.json"}]`,
  with `${...}` left unexpanded. Exit 0, or 2 for a file that does not
  parse.
- **Deploy.** `shem deploy <platform> --target <name>` (tickets 75, 76)
  writes the URL it deployed to and the platform into that target, in
  the file that defines it, or into a new `shem.json` beside the nearest
  `package.json` when no target of that name exists; it never writes
  `headers`. `--dry-run` writes nothing. The write keeps the file's other
  content and key order.
- **Exit codes.** As the command run: a target changes where it goes, not
  what it means. An unknown target is 2 (naming the targets there are,
  and the closest to a typo); a target's `url` that cannot be reached is
  3, as `--url`; a target's header refused is 4.

Open questions:

- A guard for production: a target marked `"confirm": true` that makes
  every change (`trigger`, `cancel`, `deploy`, `try`) ask or need `--yes`
  even where it would not. Useful against an agent's mistakes; left out
  until asked.
- Reading a `.env` file for the variables: left out; the shell or the CI
  sets them.
- YAML as well as JSON: left out; one format.

## Use cases

- A developer puts `prod` and `staging` in `shem.json` with tokens from
  environment variables, and calls `shem call counter '{"start":0}' next
  --target staging` instead of a URL and a header.
- CI sets `SHEM_TARGET=staging` and `STAGING_TOKEN` from its secrets, so
  every `shem` line in the job reaches staging with no flags.
- A coding agent runs `shem targets --json` to learn where the
  application runs, then works against `dev`, an in-process SQLite
  target, never against `prod`.
- `shem deploy cloudflare --target staging` deploys and records the URL,
  so the next `shem call --target staging` reaches the new deployment.

## Help sketch

```text
DESCRIPTION
  list the named targets (shem.json, or "shem": {"targets"} in the
  nearest package.json); --target <name> on any command uses one

USAGE
  shem targets [flags]

FLAGS
  --json    the targets as JSON (header names only, never values)

TARGETS (shem.json)
  { "targets": { "<name>": { "url": ..., "headers": {...},
                             "provider": ..., "app": ... } } }
  ${NAME} in a value reads the environment variable NAME

EXAMPLES
  shem targets
  # dev      sqlite:.shem/dev.db           (in process)
  # staging  https://staging.example.com   cloudflare  Authorization
  # prod     https://shem.example.com      cloudflare  Authorization

  shem call counter '{"start":0}' next --target staging
  # 1
```

The inherited flags gain one line:

```text
  --target name    a named target (default: $SHEM_TARGET)
```

## Acceptance criteria

1. Given `shem.json` with a target `prod`, `shem call ... --target prod`
   sends the request to its `url` with its headers, expanded from the
   environment, and prints and exits as with `--url` and `-H`.
2. `$SHEM_TARGET` selects a target when `--target` is absent; `--target`
   wins over it.
3. Precedence holds for each field: `--url` over the target's `url` over
   `$SHEM_URL`; `--app` over its `app` over `$SHEM_APP`; a `-H` of the
   same name replaces the target's header, another is added.
4. `${NAME}` is expanded in `url`, header values and `app`; an unset
   variable exits 2 naming target and variable and sends nothing; `$${`
   gives a literal `${`.
5. A literal credential (an `Authorization` header without `${...}`, a
   URL with a password) warns on stderr and the command still runs.
6. Targets in package.json's `"shem": {"targets"}` work alike; the nearer
   file wins; both in one folder exits 2.
7. Refusals exit 2: an unknown target (with the closest name); a file
   that does not parse; an unknown key (with the closest key); a target
   with neither `url` nor `provider`; a `url` target with `--provider`.
8. A target without `url` runs in process on its `provider` (ticket 57).
9. `shem targets` lists name, url, provider and header names, never
   header values; `--json` as documented (ticket 79's schema).
10. `shem deploy ... --target <name>` writes the URL and platform into
    the target's file, keeping the rest; `--dry-run` writes nothing.
11. test/cli.ts covers lookup, precedence, expansion, the warning and each
    refusal; guides/cli.md and the guide's command-line section document
    targets, and `shem targets --help` matches the sketch.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent). Expected tightened: `shem targets` lists the
  targets.
