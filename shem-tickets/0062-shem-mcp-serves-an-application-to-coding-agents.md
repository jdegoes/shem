---
id: 62
title: "shem mcp serves an application to coding agents over MCP"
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

Coding agents drive tools over MCP; Inngest, Convex (with production gating),
Encore, Rivet and Golem's server each ship an MCP server
(research/shem-cli-landscape.md, Patterns 10). Shem has `Mcp.serve` and JSON
Schemas for every target, but no command serves an application.

## Expected

`shem mcp` runs an MCP server on stdio over the application (in process,
`--provider`, or `--url`), with tools: `list`, `describe`, `call` (any method
or function, its argument validated by its Schema), `submit`, `attach`, and
the inspection tools as they land (`inspect`, `actors`, `calls`, `events`). It
is read-only unless `--allow-writes`: without it, only `list`, `describe` and
the inspection tools are offered.

## Plan

- Build on `Mcp.serve` (effect/ai's MCP server); tool input schemas are the
  targets' JSON Schemas.
- Streaming calls return their elements and end as one result (MCP has no
  streams), bounded by `--max-elements`.
- Over `--url`, headers come from the module, `-H` or `--target`.
- Document how to add it to Claude Code and other MCP clients.

## Done when

- A test connects an MCP client to `shem mcp` and lists tools, calls a method
  and a function, and is refused a write without `--allow-writes`.
- Documented in guides/cli.md, with a configuration snippet.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
