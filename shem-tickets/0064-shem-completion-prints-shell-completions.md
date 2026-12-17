---
id: 64
title: "shem completion prints shell completions"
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

The redesign turned off effect/cli's built-in completions with its other
built-ins (Cli.ts, `config`).

## Expected

`shem completion bash|zsh|fish|powershell` prints a completion script for
the shell effect/cli generates (it supports these four), completing commands
and flags; and, as a second step, actor names, methods and `fn/` names from
the module.

## Plan

- Add the subcommand over effect/cli's completion generator; keep its
  `--completions` global flag off (one spelling).
- effect/cli's completion descriptors are static (Completions.d.ts:
  commands, flags, arguments and flag types, no values computed at
  completion time), so targets need Shem's own step: the script asks `shem`
  for candidates, which loads the module. Ship the static script first.

## Done when

- A test checks each shell's script is produced and parses in that shell
  (where installed), and completes commands and flags; documented in
  guides/cli.md, with how to install it in each shell.
- With the second step: a test completes targets from test/cli-app.ts.

## Spec

**Form.** `shem completion <shell>`, `<shell>` one of `bash`, `zsh`, `fish`,
`powershell`. It prints the script on stdout and exits 0. It needs no
module, builds nothing and sends nothing: the script is the same for every
application.

**What it completes.**

- Static, from the command tree: command names (`call`, `trigger`,
  `submit`, `attach`, `create`, `list`, and the commands added later);
  each command's flags and the shared ones; flag values with a fixed set
  (`--provider`'s once ticket 57 lands); files for `--app` and after `@`
  in an argument (`@arg.json`).
- Targets (second step), when a module is found as any command finds it
  (`--app` on the line, `$SHEM_APP`, package.json): actor names and
  `fn/<name>` in the target position; `null` in the key position for a
  singleton (no other key is guessed: a key is JSON); method names after
  an actor's key; actor names after `create` and `list`; methods after
  `describe <actor>` (ticket 60).
- Completing a target loads the module but never builds its Layer and
  never sends a request. When it cannot load the module, or takes longer
  than a short limit (half a second, say), it offers nothing and prints
  nothing, so a broken module never breaks the shell. With `--url` and no
  module, targets are not completed (no router lists an API, decision
  487).

**Output.** stdout: the script. stderr: a mistake, as one `shem:` line.
Completion itself writes nothing to stderr.

**Exit codes.** 0 printed. 2 no shell, an unknown shell (naming the four),
or extra words. 1, 3 and 4 do not occur.

**Providers.** Not applicable: completion reads definitions at most. The
same on every provider; Cloudflare- or Golem-only modules that Node cannot
load complete statically only.

**Refuses.** `sh` and `pwsh` as names (effect/cli's flag accepts them as
aliases; the subcommand keeps one spelling per shell, as decision D10
keeps one verb per action, shem-cli-design.md); `--json`.

**Open questions.**

- Whether target completion is worth its cost: each Tab loads the module
  (an import, a few hundred milliseconds for a large app). A cache keyed
  by the module file's modification time would help; not proposed yet.
- Completing a key from live actors would need ticket 65's listing and a
  request; not proposed (completion sends nothing).

## Use cases

- A developer adds `source <(shem completion bash)` to `.bashrc` and
  tabs through commands and flags instead of reading `--help`.
- A developer types `shem call c<Tab>` and gets `counter`, then after the
  key, `<Tab>` lists counter's methods.
- A package or dotfiles script installs the zsh script into `$fpath` once,
  non-interactively.
- A developer with a broken module still gets command and flag
  completion, with no error spam in the terminal.

## Help sketch

```text
DESCRIPTION
  print a shell completion script for shem: commands, flags and files;
  actors, methods and fn/ names from the module when it loads

USAGE
  shem completion [flags] <shell>

ARGUMENTS
  shell choice    bash, zsh, fish or powershell

INHERITED FLAGS
  --app module                  the application module (default:
                                $SHEM_APP, else "shem": {"app": ...}
                                in the nearest package.json)
  --url base                    call a deployment (default: $SHEM_URL)
  --header, -H 'Name: value'    send a header with --url (repeatable)

GLOBAL FLAGS
  --help, -h       Show help information
  --version, -v    Show version information

$ source <(shem completion bash)                  # bash, in ~/.bashrc
$ shem completion zsh > "${fpath[1]}/_shem"       # zsh
$ shem completion fish > ~/.config/fish/completions/shem.fish
$ shem completion tcsh
shem: completion: "tcsh" is not one of: bash, zsh, fish, powershell
shem: see 'shem completion --help'
(exit 2)
```

## Acceptance criteria

1. `shem completion bash`, `zsh`, `fish` and `powershell` each exit 0 and
   print a non-empty script on stdout, nothing on stderr.
2. Each script parses in its shell where installed (`bash -n`, `zsh -n`,
   `fish --no-execute`); the test skips a shell not installed and says so.
3. In bash, completing `shem ca` offers `call`; `shem call --id` offers
   `--idempotency-key`; Tab after `shem --app` offers files.
4. Every command and flag in `shem --help` is offered by every shell's
   script (checked against the command tree, so a new command cannot be
   forgotten).
5. No shell, `tcsh`, `sh`, or an extra word: one `shem:` line, exit 2.
6. It runs with no module and with a broken one (test/cli-bad.ts), the
   same script either way.
7. Second step: with test/cli-app.ts, Tab after `shem call` offers
   `counter`, `ticker` and each `fn/<name>`; after `shem call ticker`,
   `null`; after `shem call counter '{"start":0}'`, counter's methods.
8. Second step: with a module whose Layer fails, targets still complete
   (the Layer is not built); with one that does not load, nothing is
   offered and nothing is printed; no request is sent with `--url`.
9. guides/cli.md documents `completion` and installing it in each shell.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
- 2026-12-16: Expected adds powershell (effect/cli generates it) and makes
  target completion a second step: effect/cli's completions are static,
  so targets need Shem's own step (Plan, Done when).
