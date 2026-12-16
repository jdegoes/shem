---
id: 52
title: "The verb run suggests running a program"
state: open
kind: chore
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: null
closed_by: null
---

## Problem

`shem run` invokes one method, but `run` reads as running a program or server
(`npm run`, `docker run`); Flue's `flue run` was the precedent.

## Expected

A decision on the verb (`call` or `invoke`, with `run` as an alias for a while,
or keeping `run`), taken before there are users.

## Plan

Weigh the options against the subcommands to come (tickets 46 and 50) and record
a decision; rename if chosen.

## Done when

- A decision is logged.
- The command, usage text, guide and website use the chosen verb.
