---
title: Workspaces
description: The Workspace actor gives an agent files and a shell; choose a sandboxed implementation with an adapter, or files kept in the actor's state.
---

A **workspace** is an actor that holds a working directory: files, and
usually a shell. A harness uses one as its place to work, and its methods
become the harness's tools. This page covers the definition, its two
implementations, and the adapters that back a sandbox.

```ts
const env = ShemProvider.host(Workspace.sandboxed).pipe(
  Layer.provide(WorkspaceMemory.layer),               // in-memory adapter (just-bash)
  Layer.provideMerge(ShemProvider.memory))

const ws = yield* Actor.create(Workspace.Workspace)({ name: "w1" })
yield* ws.upload({ files: { "README.md": "# Demo" } })
yield* ws.exec({ command: "cat README.md" })     // { stdout, stderr, code }
```

## The definition

`Workspace.Workspace` is an actor definition whose constructor takes a
`name`. Its methods:

| Method | Argument | Result | Error |
| --- | --- | --- | --- |
| `upload` | `{ files }` (path to text) | void | |
| `read` | `{ path }` | the text | `"not found"` |
| `write` | `{ path, content }` | void | |
| `edit` | `{ path, old, new }` | void | `"not found"`, `"no match"` |
| `list` | `{ path }` | names | |
| `exec` | `{ command }` | `{ stdout, stderr, code }` | |

`edit` replaces exact text in a file. Callers need only this definition;
the implementation you host decides where the files live.

## Two implementations

**`Workspace.sandboxed`** is pure: it relays each method to a `Sandbox`
function (`Workspace.Sandbox.read`, `.exec`, and so on), keyed by the
workspace. An adapter implements those functions. Hosting
`Workspace.sandboxed` therefore needs an adapter Layer.

**`Workspace.files`** keeps the files in the actor's own state. It needs no
adapter and runs on every provider, Golem and Cloudflare included. It has
no shell: `exec` answers code 127.

| | `Workspace.sandboxed` | `Workspace.files` |
| --- | --- | --- |
| Files live in | the adapter | the actor's state |
| Shell | yes | no (`exec` gives 127) |
| Needs an adapter | yes | no |
| Golem, Cloudflare | through `WorkspaceRemote` | yes |

## Adapters

Three adapters come with Shem, each in its own entry point:

| Adapter | Import | Backing |
| --- | --- | --- |
| `WorkspaceMemory.layer` | `shem/workspace-memory` | just-bash, in memory |
| `WorkspaceLocal.layer(root)` | `shem/workspace-local` | a directory, `sh` |
| `WorkspaceRemote.layer(url)` | `shem/workspace-remote` | any, over HTTP |

`WorkspaceMemory` is not durable. `WorkspaceLocal` gives each workspace a
directory and a real `sh`, durable on disk, and keeps paths, links
included, inside that directory. Commands get no input and die with their
call. They run as this process's user, so use it for trusted work.

## A sandbox in a container

To run commands in a container or VM, serve an adapter inside the box with
`WorkspaceRemote.handler`, a fetch handler over the `Sandbox` functions.
Outside, `WorkspaceRemote.layer(url)` implements the `Sandbox` functions
over it using only `fetch`, so real shells reach Golem and Cloudflare too.

```ts
// outside the box
const env = ShemProvider.host(Workspace.sandboxed).pipe(
  Layer.provide(WorkspaceRemote.layer("https://box.internal/sandbox", {
    headers: { authorization: `Bearer ${token}` } })))
```

`WorkspaceRemote.layer` takes `fetch` and `headers` options. `headers` may
also be a function of the request body, such as `Http.signHmacSha256`,
for an endpoint behind `Http.verified`.

## Rules every implementation follows

Whichever implementation and adapter you choose, a workspace behaves the
same way:

- Paths are relative to the workspace, a leading `/` included.
- Concurrent edits all land.
- A replacement is text.
- A listing has a directory's names, dotfiles included.

## Workspaces and harnesses

A harness's constructor takes the workspace's actor id:

```ts
const h = yield* Actor.create(Harness.Harness)({
  instructions: "You maintain this repository.", workspace: Actor.idOf(ws) })
```

Its tools then include the workspace's methods, unless you limit them with
`workspaceTools`. Its `contextFiles` (default `AGENTS.md`) and `skills` are
read from the workspace. To expose some workspace methods to another tool
list, use `Actor.tools`; see [Tools](/docs/guides/tools/).

:::note[Bundling]
When you bundle an application that uses `WorkspaceMemory`, mark
`just-bash` as external: its optional native compressors do not bundle.
:::

## See also

- [Harnesses](/docs/guides/harnesses/)
- [Providers](/docs/providers/)
