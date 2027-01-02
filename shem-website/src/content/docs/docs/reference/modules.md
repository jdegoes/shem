---
title: Modules
description: Shem's package entry points and source modules, and what each one contains.
---

Shem is one package, `shem`, with a main entry point and a few others for
adapters and lower layers. This page lists the entry points you import and
the source files behind them.

```ts
import { Actor, Call, Fn, Method, Mode, ShemProvider } from "shem"
import * as Core from "shem/core"
import * as WorkspaceMemory from "shem/workspace-memory"
import * as Cli from "shem/cli"
```

## Entry points

| Import | Contents |
| --- | --- |
| `shem` | The main API (below) |
| `shem/core` | The foundation: `Core.callee`, `Core.caller` |
| `shem/workspace-memory` | The just-bash workspace adapter, in memory |
| `shem/workspace-local` | The local-directory workspace adapter, on disk |
| `shem/workspace-remote` | A sandbox over HTTP |
| `shem/meta` | Provider metadata, extended by declaration merging |
| `shem/provider` | The provider SPI: `executeCall`, `keptRun` |
| `shem/cli` | `Cli.app`, `Cli.run` and `Cli.main`: the `shem` command |
| `shem/node` | Node only: `longFetch`, for `Http.provider` |
| `shem/internal/*` | Exported only so declarations can name types; not API |

The main entry point exports the namespaces `Fn`, `Actor`, `Call`,
`Method`, `Mode`, `ShemProvider`, `Workspace`, `Model`, `Harness`, `Idempotency`,
`Invocation`, `Timer`, `Policy`, `Budget`, `Http`, `Mcp` and `ClaudeAgent`,
and `TestRuntime`, the deterministic runtime for tests. `shem/core` builds
actors from decide, evolve and outputs directly.

The package also installs a `shem` command (`shem call`, `trigger`,
`submit`, `attach`, `create`, `list`); see
[The command line](/docs/guides/cli/).

:::note
The package is not published to npm. Build it from `shem` as the
[Quickstart](/docs/quickstart/) shows.
:::

## Source modules

| File | Contents |
| --- | --- |
| `Fn.ts` | functions: define, implement, call, compose, intercept |
| `Actor.ts` | actors: define, implement, call, compose, intercept |
| `Call.ts` | `one`, `linked`, `many`, `handled`: what a machine calls |
| `Method.ts` | `implement`: a method's machine, lasting many turns |
| `Mode.ts` | `make`: a mode with behavior of its own |
| `ShemProvider.ts` | `memory`, `persistent`, stores, `host`, `remote`, ... |
| `Meta.ts` | provider metadata, extended by declaration merging |
| `Provider.ts` | the provider SPI (`shem/provider`) |
| `WorkspaceMemory.ts` | the just-bash adapter (`shem/workspace-memory`) |
| `WorkspaceLocal.ts` | the local-directory adapter (`shem/workspace-local`) |
| `WorkspaceRemote.ts` | a sandbox over HTTP (`shem/workspace-remote`) |
| `Workspace.ts` | the Workspace actor and its `Sandbox` functions |
| `Model.ts` | `Model.Step`, entries, Effect AI and scripted models |
| `Harness.ts` | the `Harness` definition and `Harness.loop` |
| `ClaudeAgent.ts` | `Harness` over the Claude Agent SDK |
| `Idempotency.ts` | idempotency keys in context, and their derivation |
| `Invocation.ts` | receipts and re-attaching to submitted invocations |
| `Timer.ts`, `Policy.ts`, `Budget.ts` | timers, retries and timeouts, budgets |
| `Http.ts` | a fetch handler over actors; a client; webhooks; OpenAPI |
| `Cli.ts` | the `shem` command (`shem/cli`), on `effect/cli` |
| `cli/*` | `Cli.ts`'s modules, one per command; the tree in `cli/root.ts` |
| `Mcp.ts` | MCP both ways, through Effect AI |
| `index.ts`, `core.ts` | the main and foundation entry points |

### `Fn` and `Actor` at a glance

- `Fn`: `define`, `implement`, `client`; the composition operators
  `andThen`, `orElse`, `race`, `zip`, `map`, `mapInput`, `taggedUnion`,
  `cases`, `provide`; `intercept`; `tool` and `toolkit`; `fold`; and the
  handle Schemas `incomingSchema` and `outgoingSchema`.
- `Actor`: `define`, `implement`; `client`, `create`, `fromId`, `idFor`,
  `idOf`, `idSchema`; `fn`, `taggedUnion`, `cases`; `intercept`,
  `interceptAll`, `before`, `after`, `beforeAll`, `afterAll`; `tool` and
  `tools`; `messages`, `messageSchema`, `messageClient`, `methodClient`;
  `permissions`.
- `Invocation`: `attach` and `receiptSchema`, for receipts, and
  `ReceiptNotFound`, an attach's error once no record is kept.

## Internal modules

These are exported so that declarations can name their types. They are not
API and may change at any time.

| File | Contents |
| --- | --- |
| `internal/function.ts` | signatures, handles, outcomes |
| `internal/actor.ts` | actor definitions, methods, actor ids |
| `internal/node.ts` | machine nodes, inputs, operations, checks |
| `internal/implement.ts` | the handler API |
| `internal/engine.ts` | the pure engine and the log's Schema codecs |
| `internal/forms.ts` | message and method forms, calls |
| `internal/bounds.ts` | the bounds on what callers and callees hold |
| `internal/runtime.ts` | the deterministic runtime (`TestRuntime`) |
| `internal/launch.ts` | availability, hosting, remote, clients |
| `internal/requirements.ts` | requirements computed from implementation types |
| `internal/registry.ts` | the untyped registry |
| `internal/tools.ts` | tools: one descriptor, for harnesses and Effect AI |
| `internal/path.ts` | actor keys as URL path segments; JSON Schema refs |
| `internal/openapi.ts` | `Http.openApi`'s document; JSON Schemas; examples |

## Providers outside the package

The Effect Cluster, Golem and Cloudflare providers live beside Shem, in
`shem-cluster`, `shem-golem` and `shem-cloudflare`. Each
hosts actors through its own `host`. See [Providers](/docs/providers/).
