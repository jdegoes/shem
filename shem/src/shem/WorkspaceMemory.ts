/**
 * The in-memory workspace adapter: one just-bash instance (an in-memory
 * filesystem and a bash emulator) per workspace, as Flue's virtual sandbox.
 * Not durable. A separate entry point, so platforms that cannot run
 * just-bash (a Golem component) never load it.
 *
 * Paths are relative to the workspace (a leading `/` included); edits to
 * one workspace run one at a time; an interrupted command is aborted; a listing has the directory's names,
 * dotfiles included, and nothing for a file: the same rules as the other
 * adapters.
 *
 *     import * as WorkspaceMemory from "shem/workspace-memory"
 *     ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer))
 */
import { posix } from "node:path"
import { Effect, Layer } from "effect"
import { Bash } from "just-bash"
import { Sandbox } from "./Workspace.js"
import { implement as implementFn } from "./internal/launch.js"
import { serialized } from "./internal/serial.js"
import { rm, StrictFs } from "./internal/strict-fs.js"

const HOME = "/workspace"

/** The adapter: implementations of every `Sandbox` function. */
export const layer = Layer.unwrap(Effect.sync(() => {
  const shells = new Map<string, Bash>()
  const shell = (ws: string) => {
    let b = shells.get(ws)
    // (a filesystem and an `rm` that fail as the kernel's and sh's do: internal/strict-fs)
    if (!b) { const fs = new StrictFs(); b = new Bash({ fs, cwd: "/", customCommands: [rm] }); shells.set(ws, b) }
    return b
  }
  const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`
  const ready = (ws: string) => Effect.promise(() => shell(ws).exec(`mkdir -p ${HOME}`))
  // (with the call's signal: an interrupted command is aborted, as WorkspaceLocal kills it, its later writes never landing)
  const run = (ws: string, command: string) => Effect.andThen(ready(ws), Effect.promise((signal) => shell(ws).exec(`cd ${HOME} && ${command}`, { signal })))
  /** A path inside the workspace, or a defect (one that leaves it). */
  // (a `..` above the workspace's root leaves it, wherever it comes back: as `Workspace.files` and WorkspaceLocal)
  const at = (path: string) => {
    const parts: Array<string> = []
    for (const p of path.split("/")) {
      if (p === "" || p === ".") continue
      if (p === "..") { if (parts.pop() === undefined) throw new Error(`the path ${path} leaves its workspace`) }
      else parts.push(p)
    }
    return parts.length === 0 ? HOME : `${HOME}/${parts.join("/")}`
  }
  /** Why a file's path is no name a filesystem holds (a NUL), checked before anything is made for it: a write found it
   *  only once its directories were made, and an upload after its earlier files were written (adversarial pass 103).
   *  A name's length is not limited: just-bash's filesystem holds any, and WorkspaceLocal no longer predicts its
   *  filesystem's limits (adversarial pass 104); `Workspace.files` keeps any name. */
  const unholdable = (full: string): string | undefined => full.includes("\u0000") ? "it holds a NUL" : undefined
  /** No file among the parents of `full` (a defect): just-bash's `mkdir -p` makes a directory under a file two levels
   *  down, so its exit code does not tell (adversarial pass 103). */
  const parentsAreDirectories = (ws: string, full: string, what: string) => Effect.gen(function* () {
    for (let d = posix.dirname(full); d.length > HOME.length; d = posix.dirname(d)) {
      const isFile = yield* Effect.promise(() => shell(ws).exec(`test -f ${quote(d)}`))
      if (isFile.exitCode === 0) return yield* Effect.die(new Error(`${what}: a parent of it is a file`))
    }
  })
  /** An upload's paths, checked before any is written (no file under a file, none over a directory, among them
   *  or against the files there), so a refused upload writes nothing, as `Workspace.files` refuses it. */
  // (the workspace's root made first, as for every edit and read: on a fresh one, a write of "/" would make it a file)
  const uploadable = (ws: string, paths: ReadonlyArray<string>) => Effect.gen(function* () {
    yield* ready(ws)
    const fulls = yield* Effect.sync(() => paths.map(at))
    for (const f of fulls) for (const g of fulls) if (g.startsWith(`${f}/`)) return yield* Effect.die(new Error(`cannot upload ${f.slice(HOME.length + 1)}: it is a directory of the upload`))
    for (const f of fulls) { const why = unholdable(f); if (why) return yield* Effect.die(new Error(`cannot upload ${JSON.stringify(f.slice(HOME.length + 1))}: ${why}`)) }
    for (const f of fulls) {
      const isDir = yield* Effect.promise(() => shell(ws).exec(`test -d ${quote(f)}`))
      if (isDir.exitCode === 0) return yield* Effect.die(new Error(`cannot upload ${f.slice(HOME.length + 1)}: it is a directory`))
      yield* parentsAreDirectories(ws, f, `cannot upload ${f.slice(HOME.length + 1)}`)
    }
  })
  const readFile = (ws: string, path: string) => Effect.flatMap(Effect.andThen(ready(ws), Effect.sync(() => at(path))), (full) =>
    Effect.tryPromise({ try: () => shell(ws).readFile(full), catch: () => "not found" as const }))
  const writeFile = (ws: string, path: string, content: string) => Effect.flatMap(Effect.andThen(ready(ws), Effect.sync(() => at(path))), (full) => Effect.gen(function* () {
    // as a filesystem does (and WorkspaceLocal): no file under a file, none over a directory, no name it cannot hold (a defect)
    const why = unholdable(full)
    if (why) return yield* Effect.die(new Error(`cannot write ${JSON.stringify(path)}: ${why}`))
    yield* parentsAreDirectories(ws, full, `cannot write ${path}`)
    // (the first directory its `mkdir -p` makes, removed again if the write fails: a write refused for room, ENOSPC
    // past just-bash's 1 GiB, left the directories it made, adversarial pass 107)
    const fs = shell(ws).fs
    let missing: string | undefined
    for (let d = posix.dirname(full); d.length > HOME.length && !(yield* Effect.promise(() => fs.exists(d))); d = posix.dirname(d)) missing = d
    const undo = missing === undefined ? Effect.void : Effect.promise(() => fs.rm(missing!, { recursive: true, force: true }).catch(() => undefined))
    const made = yield* Effect.promise(() => shell(ws).exec(`mkdir -p ${quote(posix.dirname(full))}`))
    // (a parent that is a file, or a directory it may not add to: internal/strict-fs)
    if (made.exitCode !== 0) { yield* undo; return yield* Effect.die(new Error(`cannot write ${path}: its directories cannot be made (${made.stderr.trim()})`)) }
    const isDir = yield* Effect.promise(() => shell(ws).exec(`test -d ${quote(full)}`))
    if (isDir.exitCode === 0) return yield* Effect.die(new Error(`cannot write ${path}: it is a directory`))
    yield* Effect.onError(Effect.promise(() => shell(ws).writeFile(full, content)), () => undo)
  }))
  /**
   * An upload's files, written in order, what each overwrote kept first (its bytes, or that it was not there, and the
   * first directory its write made), so one that fails puts them back: a failed upload writes nothing. The checks
   * (`uploadable`) cannot foresee every failure: just-bash's filesystem holds at most 1 GiB, and a file past it failed
   * with ENOSPC after the files before it were written, which stayed (adversarial pass 106). Uninterruptible, its undo
   * included: an interruption takes effect once the files are written or put back.
   */
  const upload = (ws: string, files: Readonly<Record<string, string>>) => Effect.uninterruptible(Effect.gen(function* () {
    yield* uploadable(ws, Object.keys(files))
    const fs = shell(ws).fs
    const kept: Array<{ readonly full: string; readonly old: Uint8Array | undefined }> = []
    const made: Array<string> = []
    const exit = yield* Effect.exit(Effect.forEach(Object.entries(files), ([p, c]) => Effect.gen(function* () {
      const full = at(p)
      let missing: string | undefined
      for (let d = posix.dirname(full); d.length > HOME.length && !(yield* Effect.promise(() => fs.exists(d))); d = posix.dirname(d)) missing = d
      if (missing !== undefined) made.push(missing)
      kept.push({ full, old: yield* Effect.promise(() => fs.exists(full).then((e) => e ? fs.readFileBuffer(full) : undefined)) })
      yield* writeFile(ws, p, c)
    }), { discard: true }))
    if (exit._tag === "Success") return
    for (const k of [...kept].reverse()) yield* Effect.promise(() => (k.old !== undefined ? fs.writeFile(k.full, k.old) : fs.rm(k.full, { force: true })).catch(() => undefined))
    for (const d of [...made].reverse()) yield* Effect.promise(() => fs.rm(d, { recursive: true, force: true }).catch(() => undefined))
    return yield* exit
  }))
  const edits = serialized()
  return Layer.mergeAll(
    implementFn(Sandbox.upload)(({ workspace, files }) => edits(workspace, upload(workspace, files))),
    implementFn(Sandbox.read)(({ workspace, path }) => readFile(workspace, path)),
    implementFn(Sandbox.write)(({ workspace, path, content }) => edits(workspace, Effect.uninterruptible(writeFile(workspace, path, content)))),
    implementFn(Sandbox.edit)(({ workspace, path, old, new: replacement }) => edits(workspace, Effect.gen(function* () {
      const text = yield* readFile(workspace, path)
      if (!text.includes(old)) return yield* Effect.fail("no match" as const)
      yield* Effect.uninterruptible(writeFile(workspace, path, text.replace(old, () => replacement)))   // the replacement as written
    }))),
    // (through the filesystem, not `ls`, whose lines would split a name that holds a newline)
    implementFn(Sandbox.list)(({ workspace, path }) => Effect.flatMap(Effect.sync(() => at(path)), (full) =>
      Effect.andThen(ready(workspace), Effect.promise(async () => {
        const fs = shell(workspace).fs
        try { if (!(await fs.stat(full)).isDirectory) return [] } catch { return [] }
        return [...(await fs.readdir(full))].filter((n) => n !== "").sort()
      })))),
    implementFn(Sandbox.exec)(({ workspace, command }) =>
      Effect.map(run(workspace, command), (r) => ({ stdout: r.stdout, stderr: r.stderr, code: r.exitCode })))
  )
}))
