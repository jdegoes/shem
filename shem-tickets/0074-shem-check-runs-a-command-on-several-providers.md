---
id: 74
title: "shem check runs a command on several providers and compares"
state: open
kind: feature
area: [core, tests, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Differences between providers are bugs (code/AGENTS.md), but checking one
means running the same call on each by hand.

## Expected

`shem check --providers memory,sqlite,cloudflare-local,golem-local --
<command>` runs one `shem` command on each provider (ticket 57), each a fresh
instance, and prints a diff of stdout, stderr and exit codes, exit 1 if they
differ, 3 if a provider could not start; keys, handles, timer ids and
idempotency keys that differ by nature are normalized. `--providers` defaults
to `memory,sqlite`.

## Plan

- Depends on ticket 57's launchers.

## Done when

- A test shows agreement for a call and a reported difference for a
  deliberately divergent stub provider; documented.

## Spec

`shem check` runs one `shem` command on each of several providers, each a
fresh instance of the application, and says whether they agree: the same
stdout, stderr and exit code once values that differ by nature are
normalized.

- **Form.** `shem check [--providers <list>] [flags] -- <command...>`,
  where `<command...>` is a `shem` command line without `shem` (`call
  counter '{"start":0}' add by:=2`). Everything after `--` is the command.
- **Options.** `--providers` a comma-separated list of ticket 57's
  providers (`memory`, `sqlite`, `cloudflare-local`, `golem-local`), or
  `all` for every one installed; default `memory,sqlite`. `--timeout
  <duration>` per provider (default 60s; 5m for `golem-local`, which
  starts a server and deploys). `--json`. `--keep` leaves each provider's
  store or server and prints where. The inherited `--app` names the
  module, which must leave its provider out (ticket 57).
- **What runs.** For each provider, a fresh instance (a new store, a new
  Miniflare, a throwaway Golem server or one given with `--golem-server`),
  then the command against it as `shem` would run it with `--provider`,
  stdout a pipe (so compact JSON), then the instance torn down. Providers
  run concurrently; each run is independent.
- **Normalization.** Before comparing, each output's values that differ
  by nature are replaced by numbered placeholders, consistently within
  one run: keys made by `create` (`create:<uuid>` becomes `create:#1`),
  receipt handles, timer ids (ticket 71), idempotency keys `shem` prints
  for a cut-off call, and times printed by a timer reference. `shem:
  note:` lines (such as the memory note) are shown but not compared.
  Nothing else is normalized: a defect's words, an error's JSON, the order
  of stream elements and the exit code must agree.
- **Output.** stdout is the verdict. Agreement, as text: `agree: memory,
  sqlite, cloudflare-local (exit 0)` and the common stdout. A difference:
  the providers grouped by identical normalized output, and for each
  part that differs (exit code, stdout, stderr) each group's value, as a
  unified diff against the first group's. With `--json`, one object:
  `{"command":["call","counter","{\"start\":0}","add","by:=2"],
  "agree":false,"differ":["exit","stderr"],
  "runs":[{"provider":"memory","exit":0,"stdout":"2\n","stderr":"",
  "ms":40}],"groups":[{"providers":["memory","sqlite"],"exit":0,
  "stdout":"2\n","stderr":""}]}`, the outputs normalized. This `--json`
  is check's own; the command's goes after `--`.
- **Exit codes.** 0 every provider agrees (whatever the command's own
  exit code, which the report shows); 1 they differ; 2 a usage mistake (no
  command after `--`, an unknown provider, a module that includes its
  provider, a command that does not reach the application or names a
  place: below); 3 a provider could not be started (its tool missing,
  Miniflare or Golem failing to start, a timeout), naming it on stderr,
  with the others still reported on stdout.
- **Refuses** (exit 2): a command with `--url`, `--target`, `--provider`
  or `-H` (check supplies the place); `check` itself, `serve`, `dev`,
  `deploy`, `rollback`, `restart`, `mcp`, `completion`, `help` and
  `--version` (they do not run one call against an application); `list`
  and `describe` (they read the module, not the provider: always alike).
  `attach`, `cancel` and `timers cancel` run but are of little use alone,
  as their receipt names an instance gone; the docs point to the
  sequences question below.
- **Providers.** Cluster is not offered, as ticket 57 leaves it out.
  memory and sqlite run in process; cloudflare-local and golem-local need
  their tools (Wrangler's Miniflare, the `golem` CLI) and say how to
  install one that is missing (exit 3). A difference that is a documented
  limit (Golem not running a cut-off call again, say; README, Durability)
  is still reported: `check` does not hide it.

Open questions:

- Sequences. Most behaviours need several commands on one instance
  (`create` then `call` the key; `submit | attach`). A `--file <f>` of
  commands, one per line, run in order on each instance, with a
  placeholder for the previous stdout (`@prev`), would cover them;
  normalization then spans the whole sequence. Worth it, but after the
  single command.
- Expected differences: a list of documented limits to mark as known
  rather than failing? Kept out, so that a limit stays visible.
- Deployments: `--targets staging,prod` (ticket 78) to compare live
  deployments, read-only commands only.

## Use cases

- A developer who changed the SQLite store runs `shem check --providers
  memory,sqlite -- call counter '{"start":0}' add by:=2` and sees
  `agree`, exit 0.
- CI runs a fixed set of `shem check --providers all -- ...` lines on
  every change to a provider and fails on exit 1, the diff in its log.
- A coding agent that suspects Cloudflare differs on an error runs
  `shem check --json --providers memory,cloudflare-local -- call fn/parse
  '"x"'`, reads `groups`, and opens a ticket with both outputs.
- An agent combines it with `try` (ticket 73): `shem check -- try fn/parse
  --seed 7 --json` compares the findings of the same generated calls on
  each provider.

## Help sketch

```text
DESCRIPTION
  run one shem command on several providers, each fresh, and compare
  stdout, stderr and exit codes

USAGE
  shem check [flags] -- <command...>

ARGUMENTS
  command... string    a shem command without "shem", after --

FLAGS
  --providers list      memory, sqlite, cloudflare-local, golem-local,
                        or all (default memory,sqlite)
  --timeout duration    per provider (default 60s; golem-local 5m)
  --keep                keep each provider's store or server
  --json                the verdict as JSON

INHERITED FLAGS
  --app module    the application module (its provider left out)

EXAMPLES
  shem check --providers memory,sqlite -- call fn/greet name=Ada
  # agree: memory, sqlite (exit 0)
  # "Hello, Ada!"

  shem check --providers memory,cloudflare-local -- call fn/parse '"x"'
  # differ: stderr
  # memory            exit 1  stderr {"error":"not a number"}
  # cloudflare-local  exit 1  stderr {"defect":"..."}
  # (exit 1)
```

## Acceptance criteria

1. Given a call that every provider answers alike, `shem check
   --providers memory,sqlite -- <call>` prints `agree` with the common
   stdout and exits 0, whatever the call's own exit code.
2. Given a deliberately divergent stub provider, check groups the
   providers, shows each differing part (exit, stdout, stderr), and exits
   1.
3. Keys from `create`, receipt handles, timer ids and cut-off idempotency
   keys are normalized consistently: two runs that differ only in them
   agree; a run that prints the same key twice where another prints two
   keys differs.
4. `shem: note:` lines are shown and not compared.
5. `--json` prints one object with `command`, `agree`, `differ`, `runs`
   and `groups`, as documented (ticket 79's schema).
6. Refusals exit 2: nothing after `--`; an unknown provider; a module that
   includes its provider; `--url`, `--target`, `--provider` or `-H` in the
   command; a command from the refused list.
7. A provider that cannot start (its tool missing, a timeout) exits 3,
   named on stderr, with the other providers' runs on stdout.
8. Each run starts from a fresh instance: a `create` in one provider's
   run is not seen by another's, nor by a second `check`.
9. `--keep` leaves each store or server and prints where; without it
   nothing is left behind.
10. guides/cli.md and the guide's command-line section document `check`,
    its normalization and its limits; `shem check --help` matches the
    sketch.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent). Expected tightened: `--providers` defaults to
  `memory,sqlite`; exit 3 for a provider that cannot start.
- 2026-12-16: ticket 73 (`shem try`) is in: `--seed` repeats its
  arguments, and `--json` gives `findings` with `repeat` lines, for
  `shem check -- try <target> --seed s` to compare across providers.
- 2026-12-16: ticket 57's providers are in: `--provider` on every
  command, memory, sqlite and cloudflare-local running; golem-local
  waits on ticket 76's component generation.
