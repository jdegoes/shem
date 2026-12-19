---
id: 108
title: "Golem 1.6.5's build rewrites a user project's effect-golem version under `shem deploy golem`"
state: open
kind: task
area: [provider-golem, deploy, cli]
assignee: unassigned
created: 2026-12-18
updated: 2026-12-18
decisions: [573]
resolution: null
closed_by: null
---

## Problem

On Golem 1.6.5, `golem build`'s check step prints "Planned required changes
for dependencies and configurations" and applies them. It moves
package.json's @golemcloud/effect-golem from 2.0.4 to 2.0.5, installs it,
and writes AGENTS.md and .agents/skills/. Golem 1.6.4 changes nothing. The
CLI's help describes the step only as checking tool requirements, and
`--skip-check` turns it off. This was seen on 2026-12-18 by ticket 32's
lead, and is recorded in decision 573.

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
