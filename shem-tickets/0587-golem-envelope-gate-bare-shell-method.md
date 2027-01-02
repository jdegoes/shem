---
id: 587
title: "Golem's envelope gate does not read a shell invoke's method when it is a bare word"
state: closed
kind: bug
area: [shem-golem, tests]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a823
---

## Problem

`scripts/envelope-gate.mjs` reads a method name only from a string
literal. In shell text, `golem agent invoke -L "<agent>" <method> ...`,
a method given as a bare word is never read, so `test.sh`'s
invocations, all of which name their method bare (for example
`invoke -L "ShemCounter(...)" deliver "${ENV[@]}"`), are never checked.
A raw call of an enveloped method there would pass the gate. Named as
the gate's limit in ticket 586's fix; the coordinator, 2027-01-01: a
hole, not a limit.

## To do

- Read the method after `invoke <agent>` (past the CLI's flags, such
  as `-L`), quoted or bare.
- Cases: a bare-word raw call is named, a quoted one is named, and each
  through the envelope (`$ENV`, `"${ENV[@]}"`) passes.
- Fail-first on main's gate with the bare-word case.

## Fix

- `shellMethod` reads a shell invoke's method: the word after the
  agent, past the CLI's flags (one that takes a value, such as
  `--format`, skips it too), quoted or bare. A method in a variable is
  not read. `"${ENV[@]}"` counts as the envelope, as `$ENV` does.
- Cases: a bare raw `deliver` as test.sh writes it, and a bare raw
  `attach` past `--format json`, are named; a bare `deliver` with
  `"${ENV[@]}"`, a quoted one with `$ENV`, and a ShemCall `invoke` of
  a user method pass.
- Mutant `raw-deliver-bare`: test.sh's first bare `deliver` with its
  envelope dropped, caught at `test.sh:412`.
- Fail-first: that same test.sh, judged by main's gate at 9b5c743d6,
  had no finding for it; the fixed gate names `test.sh:412`. On main's
  own test.sh the fixed gate finds nothing: its two bare `deliver`
  calls carry `"${ENV[@]}"`.
- The coordinator's order, 2027-01-01: taken now, offline rows only,
  not after 566.

## Rank

After ticket 566 lands (the coordinator's order).

## Log

- 2027-01-01: filed by agent a823, from ticket 586's stated limit.
- 2027-01-01: fixed and closed (agent a823).
