/**
 * Workspaces: a working directory with files and a shell, for harnesses.
 *
 * - `Workspace` is the definition: what callers and harnesses need. Its
 *   methods are the basic tools (read, write, edit, list, exec, upload).
 * - `Sandbox` is what an implementation needs: one function per operation,
 *   keyed by workspace. An adapter implements them (as Layers): in memory
 *   over just-bash (`shem/workspace-memory`, as Flue's virtual sandbox), or a
 *   local directory, a container or a VM (Cloudflare Sandbox, E2B, ...).
 *   Shem has no VM abstraction; that is the adapter's business.
 * - `sandboxed` is the actor implementation over a sandbox: pure, relaying each method to
 *   its sandbox function for this workspace. Hosted with an adapter, it is
 *   an actor whose client a harness uses, and whose methods become
 *   tools (`Actor.tools(Workspace)(id)`, for `Fn.toolkit` or a harness).
 */
import { Exit, Option, Schema } from "effect"
import { define as defineActor } from "./internal/actor.js"
import type { Method } from "./internal/actor.js"
import { define as defineFn } from "./internal/function.js"
import type { Definition, Signature } from "./internal/function.js"
import { implement as implementActor, method } from "./internal/implement.js"
import { one } from "./internal/node.js"
import type { Def, MkSpec, Norm, One } from "./internal/node.js"
import type { HandlerRun } from "./internal/implement.js"

const Path = Schema.String
export const Files = Schema.Record(Schema.String, Schema.String)
export const ExecResult = Schema.Struct({ stdout: Schema.String, stderr: Schema.String, code: Schema.Number })
export const NotFound = Schema.Literal("not found")
export const EditError = Schema.Literals(["not found", "no match"])

/** A working directory with files and a shell. */
export const Workspace = defineActor("workspace", {
  description: "A working directory with files and a shell",
  make: { name: Schema.String },
  methods: {
    upload: { description: "Write several files", argument: { files: Files } },
    read: { description: "Read a file", argument: { path: Path }, result: Schema.String, error: NotFound },
    write: { description: "Write a file", argument: { path: Path, content: Schema.String } },
    edit: { description: "Replace exact text in a file", argument: { path: Path, old: Schema.String, new: Schema.String }, error: EditError },
    list: { description: "List a directory", argument: { path: Path }, result: Schema.Array(Schema.String) },
    exec: { description: "Run a shell command", argument: { command: Schema.String }, result: ExecResult }
  }
})

const Ws = { workspace: Schema.String }
/** The sandbox operations a workspace implementation needs, keyed by workspace. */
export const Sandbox = {
  upload: defineFn("sandbox.upload", { argument: { ...Ws, files: Files } }),
  read: defineFn("sandbox.read", { argument: { ...Ws, path: Path }, result: Schema.String, error: NotFound }),
  write: defineFn("sandbox.write", { argument: { ...Ws, path: Path, content: Schema.String } }),
  edit: defineFn("sandbox.edit", { argument: { ...Ws, path: Path, old: Schema.String, new: Schema.String }, error: EditError }),
  list: defineFn("sandbox.list", { argument: { ...Ws, path: Path }, result: Schema.Array(Schema.String) }),
  exec: defineFn("sandbox.exec", { argument: { ...Ws, command: Schema.String }, result: ExecResult })
}

/** An invocation child relaying to function `Fg`: its type keeps the request, so
 *  the workspace's requirements include every sandbox function. */
type Relay<Sg extends Signature, Fg extends Signature> =
  Def<MkSpec<"invocation", Sg, Sg["argument"], HandlerRun, Sg["result"], Sg["error"], Sg["yields"], {}, never>, { readonly op: One<Norm<Definition<Fg>>, false> }>
/** A method handled by requesting its sandbox function for this workspace, relaying
 *  the outcome. (The casts only move values through; the result type is exact.) */
const relay = <Sg extends Signature, Fg extends Signature>(m: Method<Sg>, f: Definition<Fg>): Relay<Sg, Fg> =>
  method(m as never)({
    calls: { op: one(f) },
    on: {
      start: ({ argument, request, self }: any) => [request.op({ workspace: self.key, ...argument })],
      response: {
        op: ({ response, succeed, fail, interrupt, caller }: any) => {
          const error = Exit.findErrorOption(response)
          return [Exit.isSuccess(response) ? succeed(response.value) : Option.isSome(error) ? fail(error.value) : interrupt(caller)]
        }
      }
    }
  } as never) as never

/** The workspace implementation: pure, relaying to the sandbox. Needs every
 *  `Sandbox` function available (an adapter). */
export const sandboxed = implementActor(Workspace)({
  methods: {
    upload: relay(Workspace.methods.upload, Sandbox.upload),
    read: relay(Workspace.methods.read, Sandbox.read),
    write: relay(Workspace.methods.write, Sandbox.write),
    edit: relay(Workspace.methods.edit, Sandbox.edit),
    list: relay(Workspace.methods.list, Sandbox.list),
    exec: relay(Workspace.methods.exec, Sandbox.exec)
  }
})


/** A path as a key, relative to the workspace (`.` and `..` resolved, a
 *  leading `/` dropped); one that leaves the workspace is a defect, as in
 *  the other adapters. */
const norm = (path: string) => {
  const parts: Array<string> = []
  for (const p of path.split("/")) {
    if (p === "" || p === ".") continue
    if (p === "..") { if (parts.pop() === undefined) throw new Error(`the path ${path} leaves its workspace`) }
    else parts.push(p)
  }
  return parts.join("/")
}
/** A path to a file: not the workspace itself (`/`, `.`, ""), which is a directory (a defect, as elsewhere). */
const fileKey = (path: string) => {
  const k = norm(path)
  if (k === "") throw new Error(`the path ${JSON.stringify(path)} is the workspace itself, not a file`)
  return k
}
/**
 * A workspace whose files are its own state: no adapter, no sandbox, so it
 * runs on every provider (Golem and Cloudflare included) and lasts as long
 * as the actor (its snapshot is the provider's to keep). It has no shell:
 * `exec` answers code 127. For harnesses that read and write files; one
 * that runs commands needs a `Sandbox` adapter.
 */
/** New file paths, checked against the files there and each other: no file under a file, nor over a directory
 *  (a defect, as the sandbox adapters refuse them). */
const placed = (files: Readonly<Record<string, string>>, keys: ReadonlyArray<string>): ReadonlyArray<string> => {
  const all = [...Object.keys(files), ...keys]
  for (const k of keys) for (const e of all)
    if (e.startsWith(`${k}/`)) throw new Error(`the path ${k} is a directory, not a file`)
    else if (k.startsWith(`${e}/`)) throw new Error(`the path ${k} is under the file ${e}`)
  return keys
}
/** A file's text, or undefined: only the record's own entries are files ("constructor" is not one). */
const fileAt = (files: Readonly<Record<string, string>>, path: string): string | undefined => Object.hasOwn(files, path) ? files[path] : undefined
export const files = implementActor(Workspace)({
  state: Schema.Struct({ files: Files }),
  on: { start: () => ({ state: { files: {} } }) },
  methods: {
    upload: ({ state, argument }) => {
      const entries = Object.entries(argument.files).map(([p, c]) => [fileKey(p), c] as const)
      placed(state.files, entries.map(([k]) => k))
      return { state: { files: { ...state.files, ...Object.fromEntries(entries) } } }
    },
    read: ({ state, argument, succeed, fail }) => {
      const text = fileAt(state.files, norm(argument.path))
      return [text === undefined ? fail("not found") : succeed(text)]
    },
    write: ({ state, argument }) => ({ state: { files: { ...state.files, [placed(state.files, [fileKey(argument.path)])[0]!]: argument.content } } }),
    edit: ({ state, argument, succeed, fail }) => {
      // (the workspace itself is no file: "not found", as the sandbox adapters answer)
      const path = norm(argument.path), text = path === "" ? undefined : fileAt(state.files, path)
      if (text === undefined) return [fail("not found")]
      if (!text.includes(argument.old)) return [fail("no match")]
      return { state: { files: { ...state.files, [path]: text.replace(argument.old, () => argument.new) } }, do: [succeed()] }
    },
    list: ({ state, argument, succeed }) => {
      const dir = norm(argument.path), prefix = dir === "" ? "" : `${dir}/`
      const names = new Set(Object.keys(state.files).filter((p) => p !== "" && p.startsWith(prefix)).map((p) => p.slice(prefix.length).split("/")[0]!))
      return [succeed([...names].sort())]
    },
    exec: ({ succeed }) => [succeed({ stdout: "", stderr: "this workspace has no shell (Workspace.files); use a Sandbox adapter to run commands", code: 127 })]
  }
})
