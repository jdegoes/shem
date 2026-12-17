---
id: 60
title: "shem describe shows one target in full"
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

`shem list` names targets with brief signatures; to make a valid call an agent
still reads the source. Schema descriptions and annotations, an example
argument and the exact command line are nowhere in one place
(research/shem-cli-roadmap.md).

## Expected

`shem describe <target>` (`<actor>`, `<actor> <method>` or `fn/<name>`) prints
the target's signature; each Schema (argument, result, emits, receives, error,
and an actor's constructor) as JSON Schema with its description and
annotations; an example argument generated from the Schema; and the `shem
call` and `curl` lines for it. `--json` gives the same as one document. It
reads the module.

## Plan

- Examples from Effect Schema's arbitrary with a fixed seed (stable output),
  preferring a Schema's `examples` annotation when given.
- The curl line uses `$SHEM_URL` and the route's path (guides/http.md).
- Shares rendering with `list`.

## Done when

- test/cli.ts checks describe for a method, a streaming method, a function and
  an actor (constructor and methods), human and `--json`, and that the printed
  example argument decodes and the printed `shem call` line succeeds.
- Documented in guides/cli.md.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
