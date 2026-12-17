---
id: 58
title: "shem dev serves and reloads on change"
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

Developing against `shem serve` (ticket 56) means restarting it after each
change. `wrangler dev`, `convex dev` and `trigger.dev dev` rebuild and reload
(research/shem-cli-landscape.md).

## Expected

`shem dev` is `serve` that watches the module's sources, rebuilds when they
change (or reloads a `.ts` module directly), and restarts the application over
the same store, so actors keep their state and pending work resumes as after
any restart.

## Plan

- Watch the module's folder (or `--watch <glob>`), debounce, and run the
  package's build script if `--build <cmd>` or package.json's `"shem":
  {"build"}` names one.
- A restart is a provider restart over the same store: in-flight calls are
  interrupted and resumed by the new provider, as Shem already does; print
  what resumed.
- A build or load failure keeps the old application serving and prints the
  error.

## Done when

- A test edits a method's implementation while `dev` serves and sees the new
  result on the next call, with an actor's state kept.
- Documented beside `serve`.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
