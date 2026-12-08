---
title: Claude Agent
description: Implement the Harness definition over the Claude Agent SDK with ClaudeAgent.harness, so callers keep the same client while Claude Code runs the loop.
---

`ClaudeAgent.harness()` implements the same `Harness.Harness` definition as
`Harness.loop`, but over the Claude Agent SDK (Claude Code as a library).
Callers do not change: they create a harness, prompt it, steer it and
interrupt it exactly as before. This page shows how to host it and what differs.

```ts
import { query } from "@anthropic-ai/claude-agent-sdk"

const harnesses = ShemProvider.host(ClaudeAgent.harness()).pipe(
  Layer.provide(ClaudeAgent.run),
  Layer.provide(Layer.merge(
    ClaudeAgent.layer(query, { cwd: "/repo", allowedTools: ["Read", "Grep"] }),
    ClaudeAgent.memorySessions)))
```

## How it works

The SDK runs its own agent loop in its own process, so a run is a side
effect. Shem puts side effects behind functions: `ClaudeAgent.Run` is a
streaming function that yields the run's events and receives steering
while it runs, and `ClaudeAgent.run` implements it.

The pieces in the example above:

| Layer | Role |
| --- | --- |
| `ClaudeAgent.harness()` | the harness actor implementation |
| `ClaudeAgent.run` | implements the `ClaudeAgent.Run` function |
| `ClaudeAgent.layer(query, options)` | the SDK's `query` and its options |
| `ClaudeAgent.memorySessions` | harness actors to SDK sessions, in memory |

Shem does not depend on the SDK. `QueryFunction` is the part of `query` it
uses, so you pass `query` in.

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

Each run sets `systemPrompt`, `resume`, `forkSession` and `outputFormat`
itself. If you give `ClaudeAgent.layer` one of these for certain, the layer
requires a `RunOwnedOption` that nothing provides, so the program does not
compile.

## What differs when you swap

The definition is the same, but the SDK brings its own files, tools and
history:

- **Files.** The SDK's files are its `cwd`, not the Shem workspace. The
  constructor's `workspace` is kept but unused.
- **Tools.** Its tools are the SDK's own (`allowedTools`, `mcpServers`), so
  `Harness.loop`'s `tools` do not carry over, and `bindings` is ignored.
  To give it Shem functions, serve them over MCP with `Mcp.serve` behind an
  MCP transport and list that server in `mcpServers`.
- **History.** `history` is a mirror of the SDK's session.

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
