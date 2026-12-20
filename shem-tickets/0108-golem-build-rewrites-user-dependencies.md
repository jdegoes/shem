---
id: 108
title: "Golem 1.6.5's build rewrites a user project's effect-golem version under `shem deploy golem`"
state: closed
kind: task
area: [provider-golem, deploy, cli]
assignee: agent (ticket 76's, on the coordinator's word)
created: 2026-12-18
updated: 2026-12-20
decisions: [515]
resolution: done
closed_by: cf621651
---

## Problem

On Golem 1.6.5, `golem build`'s check step prints "Planned required changes
for dependencies and configurations" and applies them. It moves
package.json's @golemcloud/effect-golem from 2.0.4 to 2.0.5, installs it,
and writes AGENTS.md and .agents/skills/. Golem 1.6.4 changes nothing. The
CLI's help describes the step only as checking tool requirements, and
`--skip-check` turns it off. This was seen on 2026-12-18 by ticket 32's
lead.

Shem's suites now build with `--skip-check`. But `shem deploy golem` runs
`golem deploy`, which builds too, so a user project on 1.6.5 is likely to
have its SDK moved to a version Shem was not tested on, and nothing says
so.

## Proposal (agent, for John to confirm)

Shem declares the effect-golem versions it supports. After the build,
`shem deploy golem` reads the installed effect-golem version and refuses
with a named error when it falls outside that range, naming both versions
and the fix. Shem does not pass `--skip-check` on the user's behalf, since
the user may want Golem's changes. Moving Shem itself to Golem 1.6.5 and
effect-golem 2.0.5 is a separate decision for John.

## Done when

- John has ruled on the proposal and on the target Golem version.
- `shem deploy golem` behaves as ruled, with a check and a mutant, and the
  guide and website say what happens.

## Log

- 2026-12-20: built (an agent; decision 515), as John ruled (relayed by
  the coordinator): `shem deploy golem` refuses (exit 2, naming the
  version and the supported one) when the build leaves effect-golem
  outside what Shem supports, and Shem moves to Golem 1.6.5.
  - Probe (no server, a `shem init agents` app with its generated
    component, Golem 1.6.5): `golem build` moved
    `.shem/deploy/golem/package.json`'s effect-golem from 2.0.4 to 2.0.5
    and installed it, and wrote AGENTS.md, `.agents` and `.claude`.
    `golem deploy` has no `--skip-check` and contacts the server before
    building. effect-golem 2.0.5 depends on effect 4.0.0, as 2.0.4 does.
  - Shem moves to effect-golem 2.0.5 (shem-golem's package.json and
    lock), which the generator writes into the generated component, so
    a normal deploy's check has nothing to change.
  - The deploy library builds first (`golem build -Y`, Golem's check
    kept: the user may want its other changes), reads the SDK installed
    for the application (`installedSdk`, the nearest
    `node_modules/@golemcloud/effect-golem` at or above its folder), and
    refuses one not in `SUPPORTED_SDK` (this package's own SDK) with
    exit 2 and `unsupported-sdk`, naming both versions and the fix,
    before anything is uploaded. `shem deploy golem` reports it as a
    usage mistake (exit 2, one `shem:` line).
  - Golem 1.6.5 is selected by ticket 32's version gate, ported:
    `GOLEM_VERSION = "1.6.5"` in scripts/env.mjs, and
    scripts/golem-version.mjs, whose binary is `GOLEM_BIN`, else
    `~/.tmp/shem-golem-1.6.5/bin/golem`. That is a wrapper around the
    v1.6.5 release binary (`libexec/golem`; its sha256 matches the
    release's) with a CLI config directory of its own. golem-server.mjs,
    test.sh and parallel.mjs put it first on `PATH` as `golem`; setup
    runs its mutants (`version-unchecked`, `bin-missing`). The server's
    data directory and ports stay golem-server.mjs's own. Nothing under
    `~/.local/bin`, `~/.golem` or ticket 32's golem164bin is touched.
  - Tests: shem-golem scripts/deploy-lib.mjs DL9 (the check: an SDK the
    build moved is refused with exit 2 before `golem deploy`, the mutant
    being that SDK; the supported one deploys), core
    test/cli-deploy-golem.ts GD13 (the command's exit 2 and its line).
    `SHEM_GOLEM_PARTS=setup bash test.sh` passes on 1.6.5 (68 ok).
  - Documented in shem-golem's README (Use, and Test: the install), the
    Golem provider page, guides/cli.md's exit codes and the Shem guide.
- 2026-12-20: every Done-when item met in cf621651 (John's ruling,
  the refusal with its check and mutant, the guide and the website):
  closed. The Golem parts' next run on 1.6.5 is ticket 102's rerun.
