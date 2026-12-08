---
title: Names
description: The rules behind Shem's API names, so one name can be guessed from another, and the names define refuses.
---

Shem's API names follow a few rules, so that once you know some names you
can guess the rest. This page states those rules, then the rules for the
names you give your own definitions.

```ts
Harness.Harness          // a definition: a noun in PascalCase
Harness.native({ ... })  // an implementation, named by what backs it
Model.scripted(turn)     // takes an argument: a function
Workspace.files          // takes none: a value
```

## Definitions and implementations

A definition is a noun in PascalCase: `Workspace.Workspace`,
`Harness.Harness`, `Model.Turn`.

Its implementations are named by what backs them: `Workspace.sandboxed`,
`Workspace.files`, `Harness.native`, `ClaudeAgent.harness`,
`Model.languageModel`, `Model.scripted`. An implementation that takes
options is a function; one that does not is a value.

## Layers

A Layer of a service is named by its backing:

- plainly, where the module has one such service: `Budget.memory`;
- with the service's name, where it has several:
  `ShemProvider.memoryStore`, `sqliteStore`; `ClaudeAgent.memorySessions`,
  `storeSessions`.

The provider itself is `ShemProvider.memory` or `ShemProvider.persistent`.

A module that is itself one backing, an adapter, names its Layer `layer`,
or after what it provides: `WorkspaceLocal.layer(root)`,
`ClaudeAgent.layer(query)`, `Http.provider(url)`, and in
`shem-cluster`, `ShemCluster.provider`.

## Lists

A list as the only argument is variadic: `Http.handler(A, B)`,
`Fn.toolkit(F, G)`. Beside other arguments it is an array:
`Cli.app([A, B], layer)`, `ShemProvider.remote({ actors: [A] })`.

## When you name something

A name is needed only where something enters a namespace that others look
it up in:

- a definition: `Fn.define(name, …)`, `Actor.define(name, …)`;
- a tool given to a model: `Fn.tool(client, { name })`;
- `before` and `after` functions: `Actor.before(D, "m", name)`,
  `Actor.after(D, "m", name)`, `Actor.beforeAll(D, name)` and
  `Actor.afterAll(D, name)`, which define functions.

Composites (`Fn.andThen`, `Fn.zip`, ...), unions of actors
(`Actor.taggedUnion`) and `Actor.fn` stay anonymous; implement a
definition with a composite to give it that definition's name. See
[How the pieces fit](/docs/concepts/pieces/).

## Ending an invocation

One verb per meaning, with a `For` form for invocations you serve rather
than your own:

| My own invocation | One I serve |
| --- | --- |
| `succeed(v)` | `succeedFor(h, v)` |
| `fail(e)` | `failFor(h, e)` |
| `emit(v)` | `emitFor(h, v)` |

## Equivalent forms

An actor's interface has a message form and a method form, each named by
its form: `Actor.messageClient` and `Actor.methodClient`. Neither is the
default name.

## Names you choose

Names travel as they are, in URLs and in the store, so `define` refuses
names that cannot:

- an actor's name may not hold `/`;
- no actor, method or function may be named `.` or `..`, which a URL path
  resolves away;
- no name may hold a lone surrogate, which has no UTF-8 to percent-encode;
- a function may not be named `shem.…` or `create:…`, which are Shem's own
  names.

:::tip
Give definitions literal names. Evidence that a definition is available is
keyed by its name, so names typed as a runtime `string` share it. In a
generic helper, constrain the name to a pattern of its own, such as
`` `reviewer.${string}` ``.
:::

## See also

- [Glossary](/docs/reference/glossary/) defines the vocabulary.
- [HTTP](/docs/guides/http/) shows how names and keys appear in URLs.
