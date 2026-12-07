/**
 * The local-directory workspace adapter: one directory per workspace under
 * `root`, and a real shell (`sh -c`) run in it, as Flue's local sandbox.
 * Durable: the files are on disk, so a workspace restored after a restart
 * finds them. Not isolated: commands run as this process's user, so use it
 * for trusted work (development, a container you already sandbox).
 *
 * Paths are relative to the workspace (a leading `/` included, as the
 * other adapters read them); one that leaves it, through `..` or a
 * symbolic link, is refused. Commands get no input (stdin is closed) and
 * are killed when their call is interrupted. Edits to one workspace run
 * one at a time, so concurrent edits all land; each file is written whole
 * (a temporary file beside it, renamed over it), so a read sees its old
 * text or its new one, and a crash mid-write leaves the old; in a
 * directory it may not add to (read-only), a writable file is written in
 * place instead, and a file it may not write is refused, as in place.
 *
 *     import * as WorkspaceLocal from "shem/workspace-local"
 *     ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceLocal.layer("./workspaces")))
 */
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { access, chmod, link, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, stat, writeFile } from "node:fs/promises"
import type { Stats } from "node:fs"
import { constants as fs } from "node:fs"
import { constants } from "node:os"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { Effect, Layer } from "effect"
import { derive } from "./Idempotency.js"
import { implement as implementFn } from "./internal/launch.js"
import { serialized } from "./internal/serial.js"
import { Sandbox } from "./Workspace.js"

/** A write's temporary file, beside its target until renamed over it: never listed. */
const TEMP = /^\.shem-write-[0-9a-f-]{36}\.tmp$/
const tempName = () => `.shem-write-${randomUUID()}.tmp`
/** The most output a command keeps of each stream. */
const MAX_OUTPUT = 16 * 1024 * 1024

/** The adapter over directories under `root`: implementations of every `Sandbox` function. */
export const layer = (root: string) => {
  // a workspace's directory: named by a digest of its key (any key is a safe name)
  const dirOf = (workspace: string) => join(resolve(root), derive(workspace))
  const within = (dir: string, full: string) => { const rel = relative(dir, full); return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) }
  /** Where `full` really is: symbolic links followed, a dangling one's target
   *  included (writing through it would create that target), and a missing
   *  path resolved through its deepest existing ancestor. */
  const realOf = async (full: string, hops = 0): Promise<string> => {
    try { return await realpath(full) } catch {
      const link = await lstat(full).then((s) => s.isSymbolicLink(), () => false)
      if (link) {
        if (hops > 32) throw new Error(`too many symbolic links at ${full}`)
        return realOf(resolve(dirname(full), await readlink(full)), hops + 1)
      }
      const up = dirname(full)
      return up === full ? full : join(await realOf(up, hops), full.slice(up.length))
    }
  }
  /** A path inside the workspace, or a defect: one that leaves it, by `..` or by a link. */
  const inside = (workspace: string, path: string): Effect.Effect<string> => Effect.promise(async (): Promise<{ readonly full: string } | { readonly left: string }> => {
    const dir = dirOf(workspace)
    await mkdir(dir, { recursive: true })
    // (a `..` above the workspace's root leaves it, wherever it comes back: as `Workspace.files`)
    const parts: Array<string> = []
    for (const p of path.split("/")) {
      if (p === "" || p === ".") continue
      if (p === "..") { if (parts.pop() === undefined) return { left: path } }
      else parts.push(p)
    }
    const full = resolve(dir, parts.join("/"))
    const realDir = await realpath(dir)
    if (!within(dir, full) || !within(realDir, await realOf(full))) return { left: path }
    return { full }
  }).pipe(Effect.flatMap((r) => "full" in r ? Effect.succeed(r.full) : Effect.die(new Error(`the path ${r.left} leaves its workspace`))))
  const read = (workspace: string, path: string) => Effect.flatMap(inside(workspace, path), (full) =>
    Effect.tryPromise({ try: () => readFile(full, "utf8"), catch: () => "not found" as const }))
  /** Why a file's path is no name any filesystem holds (a NUL), checked before anything is made for it. Other limits
   *  (a name's length, a path's) differ by filesystem (ext4 counts 255 bytes a name, APFS 255 UTF-16 units), so they
   *  are not predicted: a write that fails undoes what it made (adversarial pass 104: a name APFS holds was refused). */
  const unholdable = (full: string): string | undefined => full.includes("\u0000") ? "it holds a NUL" : undefined
  /** An upload's paths, checked before any is written (no file under a file, none over a directory, among them
   *  or against the files there), so a refused upload writes nothing, as `Workspace.files` refuses it. */
  const uploadable = (workspace: string, paths: ReadonlyArray<string>) => Effect.gen(function* () {
    const fulls = yield* Effect.forEach(paths, (p) => inside(workspace, p))
    const dir = dirOf(workspace)
    for (const f of fulls) { const why = unholdable(f); if (why) return yield* Effect.die(new Error(`cannot upload ${JSON.stringify(f)}: ${why}`)) }
    for (const f of fulls) for (const g of fulls) if (g.startsWith(`${f}/`)) return yield* Effect.die(new Error(`cannot upload ${f}: it is a directory of the upload`))
    for (const f of fulls) {
      const bad = yield* Effect.promise(async () => {
        if ((await stat(f).catch(() => undefined))?.isDirectory()) return "it is a directory"
        // (a parent that is there but no directory: a file, or a link to nothing or to a file)
        for (let d = dirname(f); within(dir, d) && d !== dir; d = dirname(d)) {
          if ((await lstat(d).catch(() => undefined)) === undefined) continue
          if (!(await stat(d).catch(() => undefined))?.isDirectory()) return "a parent of it is not a directory"
        }
        return undefined
      })
      if (bad) return yield* Effect.die(new Error(`cannot upload ${f}: ${bad}`))
    }
    return fulls
  })
  // atomic: the text goes to a temporary file in the target's directory, renamed over it (a concurrent read sees the
  // old text or the new, never a torn file; a crash leaves the old); through a link, the file it names is replaced,
  // not the link; an existing file keeps its mode (an executable script stays one); a failed write leaves no temporary
  // (`made`: the directories this write made, the first of each `mkdir -p`, for the caller to undo on a failure)
  /** `mkdir -p dir`, its first missing directory noted in `made` before it is tried: a `mkdir -p` that fails part way
   *  (a name too long further down) has made the directories above, and says nothing of them. */
  const mkdirs = async (dir: string, made: Array<string>): Promise<void> => {
    let missing: string | undefined
    for (let d = dir; (await lstat(d).catch(() => undefined)) === undefined; d = dirname(d)) { missing = d; if (dirname(d) === d) break }
    if (missing === undefined) return
    made.push(missing)
    await mkdir(dir, { recursive: true })
  }
  // (`keep`: told the real target, and what is there, before anything is written to it, so an upload can keep it to
  // restore; it answers whether the target may be written in place, which would change a file kept by a hard link)
  const writeAt = async (full: string, path: string, content: string, made: Array<string>,
    keep?: (target: string, existing: Stats | undefined) => Promise<boolean>): Promise<void> => {
    const why = unholdable(full)
    if (why) throw new Error(`cannot write ${JSON.stringify(path)}: ${why}`)
    await mkdirs(dirname(full), made)
    const target = await realOf(full)
    await mkdirs(dirname(target), made)
    // a file there that this process may not write (`chmod a-w`) is refused, as writing it in place refused it and
    // the workspace's shell refuses it: the rename below needs only the directory's permission (adversarial pass 94:
    // a read-only file was replaced)
    const existing = await stat(target).catch(() => undefined)
    if (existing?.isFile()) await access(target, fs.W_OK)
    const inPlace = keep ? await keep(target, existing) : true
    const tmp = join(dirname(target), tempName())
    try {
      const mode = existing?.mode
      await writeFile(tmp, content)
      if (mode !== undefined) await chmod(tmp, mode & 0o7777)
      await rename(tmp, target)
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => undefined)
      // a directory this process may not add to or rename in (read-only: `chmod a-w`) still lets a writable file
      // in it be written, in place, as before writes were atomic (adversarial pass 92: it was refused); and a
      // temporary file whose path is longer than the filesystem takes, though the file's own is not, likewise
      // (adversarial pass 104: a path near the limit was refused, after its directories were made)
      const code = (e as { code?: unknown }).code
      if (inPlace && (code === "EACCES" || code === "EPERM" || code === "ENAMETOOLONG")) { await writeFile(target, content); return }
      throw e
    }
  }
  /** A file an upload wrote, as it was before: not there (removed on undo); kept by a hard link beside it (its inode,
   *  so its content and mode, renamed back); or, where no link can be made (a directory it may not add to), its
   *  content and mode, written back in place. Always its real target (`realOf`), not the path asked for: through a
   *  link, the file written is the link's target (adversarial pass 105: the link was removed, the file left). */
  type Kept = { readonly target: string; readonly existed: false } | { readonly target: string; readonly existed: true; readonly backup: string }
    | { readonly target: string; readonly existed: true; readonly content: Buffer; readonly mode: number }
  /** Undo what writes made: files restored to what they were (or removed, if new), then the directories made. */
  const undo = async (files: ReadonlyArray<Kept>, made: ReadonlyArray<string>) => {
    for (const f of [...files].reverse()) {
      await (async () => {
        if (!f.existed) await rm(f.target, { force: true })
        // (renamed back; a backup still there after, the target its own inode never replaced, is removed)
        else if ("backup" in f) { await rename(f.backup, f.target); await rm(f.backup, { force: true }) }
        else { await writeFile(f.target, f.content); await chmod(f.target, f.mode & 0o7777) }
      })().catch(() => undefined)
    }
    for (const d of [...made].reverse()) await rm(d, { recursive: true, force: true }).catch(() => undefined)
  }
  /**
   * Files written in order, each target kept first (`keep`), so one that fails undoes them all: a failed write or
   * upload writes nothing. A write goes through it too: written in place (a directory it may not add to, a path near
   * the limit), a file that failed part way was left truncated (adversarial pass 106). Uninterruptible, its undo
   * included, inside the workspace's lock: an interruption takes effect once the files are written or put back (an
   * interrupted upload went on writing in the background, outside the lock, over a later write, adversarial pass 106).
   */
  const writeAll = (entries: ReadonlyArray<readonly [full: string, path: string, content: string]>) => Effect.uninterruptible(Effect.promise(async () => {
    const made: Array<string> = []
    const written: Array<Kept> = []
    // (what was there is kept without reading it, by a hard link to its inode: a file this process may write and
    // not read was taken for new, as its read failed, and removed by the undo, adversarial pass 105)
    const keep = async (target: string, existing: Stats | undefined): Promise<boolean> => {
      if (existing === undefined) { written.push({ target, existed: false }); return true }
      if (!existing.isFile()) return true
      const backup = join(dirname(target), tempName())
      try { await link(target, backup); written.push({ target, existed: true, backup }); return false } catch { /* no link here */ }
      const content = await readFile(target).catch(() => undefined)
      if (content === undefined) throw new Error(`cannot write over ${JSON.stringify(target)}: it can be neither linked to nor read, so a failed write could not restore it`)
      written.push({ target, existed: true, content, mode: existing.mode })
      return true
    }
    try {
      for (const [full, path, content] of entries) await writeAt(full, path, content, made, keep)
    } catch (e) { await undo(written, made); throw e }
    // (done: the backups go)
    for (const f of written) if (f.existed && "backup" in f) await rm(f.backup, { force: true }).catch(() => undefined)
  }))
  const write = (workspace: string, path: string, content: string) => Effect.flatMap(inside(workspace, path), (full) => writeAll([[full, path, content]]))
  /** An upload's files, written in order; one that fails undoes the upload's writes, so a failed upload writes nothing. */
  const upload = (workspace: string, files: Readonly<Record<string, string>>) => Effect.flatMap(uploadable(workspace, Object.keys(files)), (fulls) =>
    writeAll(Object.entries(files).map(([path, content], i) => [fulls[i]!, path, content] as const)))
  // a run of one command: no input, killed (with its process group) when interrupted
  const exec = (workspace: string, command: string) => Effect.flatMap(Effect.promise(async () => { const cwd = dirOf(workspace); await mkdir(cwd, { recursive: true }); return cwd }), (cwd) =>
    Effect.callback<{ stdout: string; stderr: string; code: number }>((resume, signal) => {
      const child = spawn("sh", ["-c", command], { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true })
      const out: Array<Buffer> = [], err: Array<Buffer> = []
      let outBytes = 0, errBytes = 0
      child.stdout.on("data", (b: Buffer) => { if (outBytes < MAX_OUTPUT) { out.push(b); outBytes += b.length } })
      child.stderr.on("data", (b: Buffer) => { if (errBytes < MAX_OUTPUT) { err.push(b); errBytes += b.length } })
      const kill = () => { try { process.kill(-child.pid!, "SIGKILL") } catch { /* already gone */ } }
      signal.addEventListener("abort", kill)
      child.on("error", (e) => resume(Effect.succeed({ stdout: "", stderr: String(e), code: 127 })))
      child.on("close", (code, sig) => {
        signal.removeEventListener("abort", kill)
        // a command killed by a signal reports 128 + its number, as a shell does
        const status = code ?? (sig ? 128 + ((constants.signals as Record<string, number>)[sig] ?? 0) : 1)
        resume(Effect.succeed({ stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), code: status }))
      })
    }))
  /** Names in a directory, dotfiles included, sorted; nothing for a file or a missing path. */
  const list = (workspace: string, path: string) => Effect.flatMap(inside(workspace, path), (full) =>
    Effect.promise(async () => {
      const s = await stat(full).catch(() => undefined)
      // (a write's temporary file, there while it runs, is not one of the workspace's files)
      return s?.isDirectory() ? (await readdir(full)).filter((n) => !TEMP.test(n)).sort() : []
    }))
  const edits = serialized()
  return Layer.mergeAll(
    implementFn(Sandbox.upload)(({ workspace, files }) => edits(workspace, upload(workspace, files))),
    implementFn(Sandbox.read)(({ workspace, path }) => read(workspace, path)),
    implementFn(Sandbox.write)(({ workspace, path, content }) => edits(workspace, write(workspace, path, content))),
    implementFn(Sandbox.edit)(({ workspace, path, old, new: replacement }) => edits(workspace, Effect.gen(function* () {
      const text = yield* read(workspace, path)
      if (!text.includes(old)) return yield* Effect.fail("no match" as const)
      yield* write(workspace, path, text.replace(old, () => replacement))   // the replacement as written ($& and friends are text)
    }))),
    implementFn(Sandbox.list)(({ workspace, path }) => list(workspace, path)),
    implementFn(Sandbox.exec)(({ workspace, command }) => exec(workspace, command))
  )
}
