---
title: Claude Agent
description: Implement the Harness definition over the Claude Agent SDK with ClaudeAgent.harness, so callers keep the same client while Claude Code runs the loop.
---

`ClaudeAgent.harness(options)` implements the same `Harness.Harness`
definition as `Harness.loop`, but over the Claude Agent SDK (Claude Code as
a library). It takes the same options as `Harness.loop`. Callers do not
change: they create a harness, prompt it, steer it and interrupt it
exactly as before. This page shows how to host it and what differs.

```ts
import { query } from "@anthropic-ai/claude-agent-sdk"

const harnesses = ShemProvider.host(ClaudeAgent.harness({ tools: [Price] })).pipe(
  Layer.provide(ClaudeAgent.run),
  Layer.provide(Layer.mergeAll(
    ClaudeAgent.layer(query, { cwd: "/repo", allowedTools: ["Read", "Grep"] }),
    ClaudeAgent.memorySessions,
    price)))
```

## How it works

The SDK runs its own agent loop in its own process, so a run is a side
effect. Shem puts side effects behind functions: `ClaudeAgent.Run` is a
streaming function that emits the run's events and receives steering and
tool answers while it runs, and `ClaudeAgent.run` implements it.

The pieces in the example above:

| Layer | Role |
| --- | --- |
| `ClaudeAgent.harness(options)` | the harness actor implementation |
| `ClaudeAgent.run` | implements the `ClaudeAgent.Run` function |
| `ClaudeAgent.layer(query, options)` | the SDK's `query` and its options |
| `ClaudeAgent.memorySessions` | harness actors to SDK sessions, in memory |

Shem does not depend on the SDK. `QueryFunction` is the part of `query` it
uses, so you pass `query` in. Shem builds the MCP server for its tools
itself, so it needs neither the MCP SDK nor zod.

## Options

The options are `Harness.loop`'s, checked the same way. A function tool
you do not provide is a compile error, as with the loop.

| Option | Over the SDK |
| --- | --- |
| `as` | the harness definition it implements |
| `tools` | listed to the SDK as Shem tools |
| `workspaceTools` | the workspace's methods, if it has a workspace |
| `contextFiles` | read from the workspace into the system prompt |
| `skills` | listed in the system prompt |
| `maxSteps` | the SDK's `maxTurns` for each run (default 16) |

## Shem tools

Each run lists the harness's Shem tools to the SDK as an in-process MCP
server named `shem`. Their JSON Schemas are the ones the loop gives a
model. Shem adds `mcp__shem` to `allowedTools`, so they run without
asking, as the loop's do.

When the SDK calls a Shem tool, the harness actor makes the call, exactly
as the loop does:

- a workspace method goes to the harness's workspace;
- a function tool goes to the function;
- an actor tool with `to` goes to that actor;
- an unbound method tool goes to the actor named in the constructor's
  `bindings`.

Each call is a durable request. An unknown tool, invalid params, a method
tool that is not bound, or one bound to another type's actor answers
failed, with the loop's message. The answer goes back to the SDK as the
tool's result: its JSON as text, marked as an error when it failed. If the
run is interrupted, tool calls still waiting are answered as interrupted.

With no Shem tools (no `tools`, and no workspace or `workspaceTools:
false`), a run lists no server and leaves `mcpServers` and `allowedTools`
as you gave them. A server of yours named `shem` is refused: that
name is Shem's.

## Sessions

Each harness actor is one SDK session. The `Sessions` service maps the
actor to the SDK's session id.

- `ClaudeAgent.memorySessions` keeps the map in this process.
- `ClaudeAgent.storeSessions` keeps it in the provider's store, so a
  harness restored after a restart resumes its SDK conversation.

Use `storeSessions` on a durable provider:

```ts
Layer.provide(Layer.merge(
  ClaudeAgent.layer(query, { cwd: "/repo" }),
  ClaudeAgent.storeSessions))
```

## The harness methods

The methods map onto the SDK:

| Method | Over the SDK |
| --- | --- |
| `prompt` | a run; its events stream to the caller |
| `steer` | sent to the running query |
| `interrupt` | interrupts the query |
| `compact` | sends `/compact` |
| `Harness.structured` | the result Schema becomes the SDK's `outputFormat` |

Each run sets `systemPrompt`, `resume`, `forkSession`, `outputFormat` and
`maxTurns` itself. If you give `ClaudeAgent.layer` one of these for
certain, the layer requires a `RunOwnedOption` that nothing provides, so
the program does not compile. Set the turn limit with the harness's
`maxSteps`.

## What differs when you swap

The definition and the options are the same, but the SDK brings its own
built-in tools and history:

- **Built-in tools.** The SDK's own tools (Read, Bash and so on) stay
  governed by its options: `allowedTools`, `tools`, `disallowedTools`,
  `permissionMode` and `mcpServers`. They work on the SDK's `cwd`, not on
  the Shem workspace. Shem's workspace tools are offered beside them.
- **History.** `history` is a mirror of the SDK's session.

Shem tool calls show the same `tool` and `result` events as the loop's,
refusals included. The MCP server name `shem` is the harness's:
`ClaudeAgent.layer` refuses a server of yours by that name.

:::caution[Compaction after a restart]
The SDK's `/compact` summarizes what the SDK session holds when its run
executes. Runs are at least once, so a compaction run again after a
restart may summarize an exchange that the history also keeps after the
summary.
:::

## Running it against the real SDK

The repository has a live check against the real SDK. In `shem`:

```sh
npm run test:live
```

It builds Shem, installs `@anthropic-ai/claude-agent-sdk` without saving
it, and runs `examples/claude-agent-live.mjs`. It needs a Claude login.

## See also

- [Harnesses](/docs/guides/harnesses/)
- [Tools](/docs/guides/tools/): `Mcp.serve`
- [Durability](/docs/guides/durability/)
