---
id: 80
title: "An agent skill and llms.txt for Shem"
state: open
kind: docs
area: [docs, website]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Coding agents learn tools from packaged skills and `llms.txt`: Golem ships
`npx skills add golemcloud/skills`, Wrangler `--install-skills`
(research/shem-cli-landscape.md, Patterns 10). Shem has neither.

## Expected

The website serves `llms.txt` (and a full-text variant) for Shem's docs, and a
skill teaches an agent to explore and test a Shem application with `shem`
(list, describe, call, inspect, doctor, mcp).

## Plan

- Generate `llms.txt` from the docs at build time; write the skill once the P1
  commands exist.

## Done when

- The website's build produces `llms.txt`; the skill is published and linked
  from guides/cli.md.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
