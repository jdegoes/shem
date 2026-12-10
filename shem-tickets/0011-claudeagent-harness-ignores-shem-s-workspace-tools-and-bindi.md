---
id: 11
title: "ClaudeAgent.harness ignores Shem's workspace, tools and bindings"
state: closed
kind: bug
area: [claude-agent, harness]
assignee: docs-0e
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: fixed
closed_by: null
---

## Problem

Swapping `Harness.loop` for `ClaudeAgent.harness()` keeps the
definition, but the SDK uses its own `cwd` and tools: the constructor's
`workspace` is kept but unused, `Harness.loop`'s `tools`,
`workspaceTools`, `contextFiles`, `skills` and `maxSteps` have no
counterpart, and `bindings` is ignored (website
`guides/claude-agent.md`; third-party review).

## Expected

Callers get the same tools, workspace, bindings, context files, skills
and step limit from either harness.

## Plan

`ClaudeAgent.harness` takes `Harness.loop`'s options. Each run exposes
the tools to the SDK through an in-process MCP server; a tool call is
emitted from the run, the harness actor requests it (routed as the loop
routes it) and sends the answer back into the run. Context files and
skills go into the system prompt; `maxSteps` becomes `maxTurns`.

## Done when

Tests with a fake SDK cover each tool kind, the binding refusals,
steering, interruption with a tool call pending, context files, skills
and the step limit; the guide and `guides/claude-agent.md` list only
what remains the SDK's own (its built-in tools).

## Log

- 2026-12-10: fixed. `ClaudeAgent.harness` takes `Harness.loop`'s options
  (`tools`, `workspaceTools`, `contextFiles`, `skills`, `maxSteps`, `as`),
  checked and typed as the loop's. Each run lists the Shem tools to the
  SDK through an in-process MCP server built in Shem (no MCP or zod
  dependency); the harness actor makes each call, routed and refused as
  the loop does (`Harness.ts`'s shared `routeCall`), and shows the same
  `tool` and `result` events, with the model's ids. Context files and
  skills join the system prompt; `maxSteps` is the SDK's `maxTurns`
  (default 16, as the loop's). `layer` refuses a server of the caller's
  named `shem`. Tests: `test/claude-agent-tools.ts` (9),
  `test/claude-agent-tools-types.ts`.
- What remains the SDK's own, documented in `guides/claude-agent.md` and
  the guide: its built-in tools and their options, which work on its
  `cwd`, and `history` mirroring its session. These are the SDK, not a
  difference in Shem's behaviour. The live example was not run (it needs
  a Claude login).
