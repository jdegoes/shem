---
id: 587
title: "Golem's envelope gate does not read a shell invoke's method when it is a bare word"
state: open
kind: bug
area: [shem-golem, tests]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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

## Rank

After ticket 566 lands (the coordinator's order).

## Log

- 2027-01-01: filed by agent a823, from ticket 586's stated limit.
