---
id: 73
title: "shem try calls a target with generated arguments"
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

After a change an agent wants a quick check that a target still answers
sensibly; hand-written calls cover one argument. Shem's property suites
generate every shape of their input, with coverage checks.

## Expected

`shem try <target> [--count n] [--seed s] [--provider p]` calls the target
with arguments generated from its Schema, covering shapes (empty, boundary,
each union member), and reports each outcome class: results, typed errors, and
defects (a defect on an argument that decodes is the finding), exit 1 if any
defect.

## Plan

- Arbitraries from Effect Schema, shape-enumerating rather than random-uniform
  where the Schema allows.
- Actors: a fresh key per run, or `--key`.

## Done when

- test/cli.ts tries a function that defects on one shape and sees it reported
  with its seed; documented.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
