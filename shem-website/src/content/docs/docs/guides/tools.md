---
title: Tools
description: Turn Shem functions and actor methods into tools for a loop harness or Effect AI, and connect MCP servers both ways.
---

A **tool** is something a model may call. In Shem, a tool is a function's
definition, a named client (`Fn.tool(client, { name })`, a composite
included), or an actor's method bound to an actor. One list of tools
serves both a loop harness and Effect AI, and MCP servers plug in as
functions too.

```ts
// a tool: a function's definition, a named client, or a bound method
const approve = Actor.tool(Approver.methods.approve, { to: approverId })
const wsTools = Actor.tools(Workspace.Workspace)(Actor.idOf(ws),
  { exclude: ["upload"] })

const ai = Fn.toolkit(Price, approve, ...wsTools)        // for Effect AI
const harness = Harness.loop({ tools: [Price, approve] }) // for a harness
```

## Functions as tools

Any function definition is a tool, and so is a creation, `Actor.create(D)`,
which lets the model start an actor. A tool's name, `description` and
argument Schema tell the model what it is and what to send. Calling it runs
the function's implementation, so the harness host needs that
implementation:

```ts
ShemProvider.host(Harness.loop({ tools: [Price] }))
  .pipe(Layer.provide(Layer.mergeAll(Model.languageModel, price)))
```

## Clients as tools

A [client](/docs/concepts/clients/) carries its Schemas, so it becomes a
tool once it has a name. A composite counts too. A model's tools are a
namespace, so the name is required:

```ts
const quote = Fn.andThen(Fn.client(Parse), Fn.client(Price))
const quoteTool = Fn.tool(quote,
  { name: "quote", description: "Price an order." })
const ai = Fn.toolkit(quoteTool, Price)   // handlers need Parse and Price
```

The tool's Schemas are the client's. Its description is the one given,
or else the client's. A call to the tool is a call of the client, and
the handlers need what the client's calls need.

A client tool is [client-side](/docs/concepts/pieces/), so `Fn.toolkit` and
`Mcp.serve` take it but
`Harness.loop` does not. A loop harness is a durable actor, and its
turns call functions by address so that each request can be logged and
replayed. To give it a composite, implement a definition with the composite
first, `Fn.implement(Quote)(quote)`, and list `Quote`.

## Methods as tools

An actor's method is a tool only through `Actor.tool`, which names the
actor it calls:

- `Actor.tool(method, { to: id })` binds the tool to one actor.
- `Actor.tool(method)` without `to` leaves it unbound. A loop harness
  binds it per instance, through its constructor's `bindings`.

A call to a method tool is a request to that actor, which may take as long
as it likes: a human approval, for example. See the
[Approval pattern](/docs/guides/patterns/).

`Actor.tools(D)(id, options)` gives every method of one actor that
answers one value as tools; `{ exclude: [...] }` leaves some out.

## `Fn.toolkit` for Effect AI

`Fn.toolkit(...tools)` builds an Effect AI toolkit from the same list,
with client tools added. It calls each method tool's actor itself, so
it takes only bound method tools (`{ to }`), and its handlers need that
actor type available.

## Rules for a tool list

- Names are unique. A name used twice is a requirement no Layer provides; in a
  harness, a clash with a workspace method or with `finish` is refused
  when the harness is built.
- Calls are one value: a streaming function is not a tool.
- The types check a literal list. A spread list, such as `...wsTools`, is
  checked when the toolkit or harness is built.

## Tool parameters

A tool's parameters are what models and MCP clients send. They are JSON
(a `Date` arrives as its ISO text) and always an object:

| Argument | Parameters |
| --- | --- |
| named fields | the fields' object |
| none | `{}` |
| JSON that is no object (a string, a union, an array) | `{ value }` |

The parameter types are read from the argument's TypeScript type, which
may differ from its JSON. Give a tool an argument whose JSON and type
agree, or wrap it in a struct.

:::caution[Arguments to avoid]
Map, Set, URL, a date-time, a JSON-string field, a transform to or from an
object, a one-member union, and an empty struct all have JSON that differs
from their type. Wrap such a value in a struct field instead.
:::

## MCP tools in a harness

An MCP server's tools are functions too. `Mcp.tools(client)` gives their
definitions and a Layer that implements them:

```ts
const env = Layer.unwrap(Effect.map(Mcp.tools(client), (mcp) =>
  ShemProvider.host(Harness.loop({ tools: mcp.definitions }))
    .pipe(Layer.provide(Layer.merge(model, mcp.layer)))))
```

The client is Effect AI's connected `McpClient` (Shem reads every page of
its tools), or a protocol-level client such as McpTest's `makeClient`
gives.

## Serving Shem functions over MCP

`Mcp.serve(...functions)` serves Shem functions, and client tools
(`Fn.tool`), as tools of the MCP server in context (Effect AI's
`McpServer`). It needs each function's implementation, as any caller
does:

```ts
const tools = Mcp.serve(Price, Lint).pipe(Layer.provide(Layer.merge(price, lint)))
```

Put it behind an MCP transport, for any MCP client. A
[Claude Agent harness](/docs/guides/claude-agent/) does not need it: it
takes Shem tools through its `tools` option, as `Harness.loop` does.

To give a coding agent a whole application (its actors and functions,
listed, described and called through a few generic tools) run
[`shem mcp`](/docs/guides/cli/#coding-agents-shem-mcp) instead: an MCP
server on stdio, read-only unless `--allow-writes`.

## See also

- [Harnesses](/docs/guides/harnesses/)
- [Workspaces](/docs/guides/workspaces/)
