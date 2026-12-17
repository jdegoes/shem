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
<command>` runs one `shem` command on each provider (ticket 57) and prints a
diff of stdout, stderr and exit codes, exit 1 if they differ; ids and handles
that differ by nature are normalized.

## Plan

- Depends on ticket 57's launchers.

## Done when

- A test shows agreement for a call and a reported difference for a
  deliberately divergent stub provider; documented.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
