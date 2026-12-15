/**
 * just-bash's in-memory filesystem, made to resolve, open, make, copy, move
 * and remove files as a POSIX kernel does, for WorkspaceMemory: its
 * commands (redirections, `mkdir`, `rm`, `cp`, `mv`, `tee`, `touch`) then
 * fail where `sh`'s do in WorkspaceLocal, with a non-zero status, and
 * change nothing where they fail.
 *
 * just-bash 3.6's own `InMemoryFs` makes a file's missing directories when
 * it is written, copied or moved (`echo x > d/f` made `d`), writes nothing
 * and reports success under a file (`echo x > f/g`), resolves `..` and `.`
 * by text (`echo x > nodir/../f` wrote `f`), resets a file's mode when it is
 * overwritten, and keeps modes without obeying them (a file after `chmod
 * a-w` was overwritten). Here each path is first walked as the kernel walks
 * it, from the root: a missing directory is ENOENT, a file where a
 * directory is needed ENOTDIR (a `.`, `..` or trailing `/` after it
 * included), a directory it may not search (no `x`) EACCES. Then the
 * target: a write to a directory is EISDIR; to a file without `w`, or a new
 * entry in a directory without `w`, EACCES; a read of a file without `r`
 * EACCES. A process run by root obeys no modes (the kernel lets root
 * through), so the checks of modes are skipped there, and WorkspaceMemory
 * keeps to what WorkspaceLocal does on the same host.
 */
import { AsyncLocalStorage } from "node:async_hooks"
import { posix } from "node:path"
import { defineCommand, InMemoryFs } from "just-bash"

type FileContent = Parameters<InMemoryFs["writeFile"]>[1]
type WriteOptions = Parameters<InMemoryFs["writeFile"]>[2]
type ReadOptions = Parameters<InMemoryFs["readFile"]>[1]
type Stat = Awaited<ReturnType<InMemoryFs["stat"]>>

const TEXT = {
  ENOENT: "no such file or directory", ENOTDIR: "not a directory", EACCES: "permission denied",
  EISDIR: "illegal operation on a directory", EEXIST: "file already exists", ELOOP: "too many symbolic links encountered"
} as const
type Code = keyof typeof TEXT
/** An error as node's `fs` and just-bash's own filesystem give it: its code, and the code first in its message. */
const error = (code: Code, syscall: string, path: string, as: string = code) =>
  Object.assign(new Error(`${code}: ${TEXT[code]}, ${syscall} '${path}'`), { code: as, syscall, path })
const codeOf = (e: unknown): string | undefined => (e as { code?: unknown })?.code as string | undefined
/** Whether this process obeys modes: root's is let through by the kernel, so WorkspaceLocal's shell writes a read-only file there. */
const obeysModes = () => !(typeof process.geteuid === "function" && process.geteuid() === 0)
/** Whether a path needs the kernel's walk: a `.` or `..` in it, or a trailing `/` (which `InMemoryFs` drops by text). */
const dotted = (p: string) => p.length > 1 && (p.endsWith("/") || p.split("/").some((s) => s === "." || s === ".."))
/** Inside a move: `InMemoryFs.mv` moves a directory's entries one by one through `mkdir` and `mv`, which a rename does not check. */
const moving = new AsyncLocalStorage<boolean>()

/** The parts of `InMemoryFs` the synchronous `resolvePath` reads: its entries, and its walk through links. */
interface Internals {
  readonly data: Map<string, { readonly type: string }>
  resolvePathWithSymlinks(path: string): string
}

/** The in-memory filesystem with POSIX's path walk and checks. */
export class StrictFs extends InMemoryFs {
  constructor(...args: ConstructorParameters<typeof InMemoryFs>) {
    super(...args)
    const self = this as unknown as Internals
    // (just-bash's private parts this relies on: a version without them fails here, not silently)
    if (!(self.data instanceof Map) || typeof self.resolvePathWithSymlinks !== "function") throw new Error("StrictFs: this just-bash's InMemoryFs has no entries map or link walk")
  }
  private get internals(): Internals { return this as unknown as Internals }
  private kindSync(path: string): "directory" | "other" | undefined {
    try {
      const e = this.internals.data.get(this.internals.resolvePathWithSymlinks(path))
      return e === undefined ? undefined : e.type === "directory" ? "directory" : "other"
    } catch { return undefined }
  }
  /** Where a link chain ends (a dangling one: the path it names), or ELOOP. */
  private real(full: string, syscall: string, path: string): string {
    try { return this.internals.resolvePathWithSymlinks(full) } catch { throw error("ELOOP", syscall, path) }
  }
  /**
   * A path resolved as `InMemoryFs` resolves it (`..` and `.` by text), unless the kernel's walk would fail: a `.`,
   * `..` or trailing `/` after an entry that is missing or no directory. Then the path is kept as written, so each
   * method here walks it and fails as the kernel does (every command resolves its arguments here first).
   */
  override resolvePath(base: string, path: string): string {
    const resolved = super.resolvePath(base, path)
    const raw = path.startsWith("/") ? path : `${base}/${path}`
    if (!dotted(raw)) return resolved
    const segs = raw.split("/"), cur: Array<string> = []
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!
      if (s === "" && i < segs.length - 1) continue
      if (s === "" || s === "." || s === "..") {
        if (this.kindSync(`/${cur.join("/")}`) !== "directory") return raw
        if (s === "..") cur.pop()
        continue
      }
      cur.push(s)
    }
    return resolved
  }
  private async statOf(path: string): Promise<Stat | undefined> {
    try { return await super.stat(path) } catch { return undefined }
  }
  private async lstatOf(path: string): Promise<Stat | undefined> {
    try { return await super.lstat(path) } catch { return undefined }
  }
  /** `dir` there, a directory this process may search, as are those it is reached through. */
  private async searchable(dir: string, syscall: string, path: string): Promise<void> {
    const parts = dir.split("/").filter((p) => p !== "")
    for (let i = 0; i <= parts.length; i++) {
      const d = `/${parts.slice(0, i).join("/")}`
      const s = await this.statOf(d)
      if (s === undefined) throw error("ENOENT", syscall, path)
      if (!s.isDirectory) throw error("ENOTDIR", syscall, path)
      if (obeysModes() && (s.mode & 0o100) === 0) throw error("EACCES", syscall, path)
    }
  }
  /** The directories `full` is reached through: each there, a directory, searchable. */
  private reach(full: string, syscall: string, path: string): Promise<void> {
    return full === "/" ? Promise.resolve() : this.searchable(posix.dirname(full), syscall, path)
  }
  /** Whether `dir` may be changed (an entry added or removed): it has `w`. */
  private async changeable(dir: string, syscall: string, path: string): Promise<void> {
    const s = await this.statOf(dir)
    if (obeysModes() && s !== undefined && (s.mode & 0o200) === 0) throw error("EACCES", syscall, path)
  }
  /** A path walked as the kernel walks it (`.`, `..` and a trailing `/` each need a directory before them), normalized. */
  private async physical(path: string, syscall: string): Promise<string> {
    if (!dotted(path)) return path
    const segs = path.split("/"), cur: Array<string> = []
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!
      if (s === "" && i < segs.length - 1) continue
      if (s === "" || s === "." || s === "..") {
        await this.searchable(`/${cur.join("/")}`, syscall, path)
        if (s === "..") cur.pop()
        continue
      }
      cur.push(s)
    }
    return `/${cur.join("/")}`
  }
  /** The checks of an open, for reading or for writing (creating the file if it is not there): the file opened. */
  private async open(path: string, how: "read" | "write"): Promise<string> {
    const full = await this.physical(path, "open")
    await this.reach(full, "open", path)
    const real = this.real(full, "open", path)
    if (real !== full) await this.reach(real, "open", path)
    const s = await this.statOf(real)
    if (s === undefined) { if (how === "write") await this.changeable(posix.dirname(real), "open", path); return real }
    if (s.isDirectory) { if (how === "write") throw error("EISDIR", "open", path); return real }
    if (obeysModes() && (s.mode & (how === "read" ? 0o400 : 0o200)) === 0) throw error("EACCES", "open", path)
    return real
  }
  /**
   * An open for writing. just-bash's redirection reports ENOENT and ENOTDIR with bash's text and rethrows any
   * other error out of the whole script (`Qn` in dist/bundle/index.js, called with `s=false` for `>`, `>>`, `>|`,
   * `&>`), so EACCES and EISDIR travel with the code ENOENT (their message names them): the command fails with
   * status 1 and writes nothing, as `sh`'s does, and the script goes on.
   */
  private async openToWrite(path: string): Promise<{ readonly real: string; readonly mode: number | undefined }> {
    try {
      const real = await this.open(path, "write")
      return { real, mode: (await this.statOf(real))?.mode }
    } catch (e) {
      if (e instanceof Error && (codeOf(e) === "EACCES" || codeOf(e) === "EISDIR")) throw Object.assign(e, { code: "ENOENT" })
      throw e
    }
  }
  override async readFile(path: string, options?: ReadOptions): Promise<string> {
    return super.readFile(await this.open(path, "read"), options)
  }
  override async readFileBytes(path: string): ReturnType<InMemoryFs["readFileBytes"]> {
    return super.readFileBytes(await this.open(path, "read"))
  }
  override async readFileBuffer(path: string): Promise<Uint8Array> {
    return super.readFileBuffer(await this.open(path, "read"))
  }
  /** A write: through a link to its target, and an existing file keeps its mode (`InMemoryFs` reset it to 644). */
  override async writeFile(path: string, content: FileContent, options?: WriteOptions): Promise<void> {
    if (path.includes("\u0000")) return super.writeFile(path, content, options)
    const { real, mode } = await this.openToWrite(path)
    await super.writeFile(real, content, options)
    if (mode !== undefined) await super.chmod(real, mode)
  }
  override async appendFile(path: string, content: FileContent, options?: WriteOptions): Promise<void> {
    if (path.includes("\u0000")) return super.appendFile(path, content, options)
    const { real } = await this.openToWrite(path)
    return super.appendFile(real, content, options)
  }
  override async exists(path: string): Promise<boolean> {
    try { return await super.exists(await this.physical(path, "access")) } catch { return false }
  }
  /** A missing entry's error is the kernel's: ENOTDIR under a file, EACCES under a directory it may not search. */
  override async stat(path: string): Promise<Stat> {
    const full = await this.physical(path, "stat")
    try { return await super.stat(full) } catch (e) { await this.reach(full, "stat", path); throw e }
  }
  override async lstat(path: string): Promise<Stat> {
    const full = await this.physical(path, "lstat")
    try { return await super.lstat(full) } catch (e) { await this.reach(full, "lstat", path); throw e }
  }
  override async readdir(path: string): Promise<Array<string>> {
    return super.readdir(await this.physical(path, "scandir"))
  }
  override async readdirWithFileTypes(path: string): ReturnType<InMemoryFs["readdirWithFileTypes"]> {
    return super.readdirWithFileTypes(await this.physical(path, "scandir"))
  }
  override async chmod(path: string, mode: number): Promise<void> {
    const full = await this.physical(path, "chmod")
    await this.reach(full, "chmod", path)
    return super.chmod(full, mode)
  }
  override async readlink(path: string): Promise<string> { return super.readlink(await this.physical(path, "readlink")) }
  override async realpath(path: string): Promise<string> { return super.realpath(await this.physical(path, "realpath")) }
  override async utimes(path: string, atime: Date, mtime: Date): Promise<void> { return super.utimes(await this.physical(path, "utime"), atime, mtime) }
  /** A new entry (a link): its directory there, a directory, searchable and changeable (`InMemoryFs` made it). */
  private async creatable(path: string, syscall: string): Promise<string> {
    const full = await this.physical(path, syscall)
    await this.reach(full, syscall, path)
    await this.changeable(posix.dirname(full), syscall, path)
    return full
  }
  override async symlink(target: string, linkPath: string): Promise<void> { return super.symlink(target, await this.creatable(linkPath, "symlink")) }
  override async link(existingPath: string, newPath: string): Promise<void> {
    const from = await this.physical(existingPath, "link")
    await this.reach(from, "link", existingPath)
    return super.link(from, await this.creatable(newPath, "link"))
  }
  /** `mkdir`, `-p` included, walked as the kernel walks it: each directory made needs its parent there, a directory,
   *  searchable and changeable (just-bash's made one under a file, and in a read-only directory). */
  override async mkdir(path: string, options?: Parameters<InMemoryFs["mkdir"]>[1]): Promise<void> {
    if (path.includes("\u0000") || moving.getStore()) return super.mkdir(path, options)
    if (!options?.recursive) {
      const full = await this.creatable(path, "mkdir")
      if ((await this.lstatOf(full)) !== undefined) throw error("EEXIST", "mkdir", path)
      return super.mkdir(full)
    }
    const segs = path.split("/").filter((s) => s !== "" && s !== ".")
    let cur = "/"
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!
      await this.searchable(cur, "mkdir", path)
      if (s === "..") { cur = posix.dirname(cur); continue }
      const next = posix.join(cur, s)
      const st = await this.statOf(next)
      if (st === undefined) {
        await this.changeable(cur, "mkdir", path)
        await super.mkdir(next)
      } else if (!st.isDirectory) throw error(i === segs.length - 1 || segs.slice(i + 1).every((x) => x === "..") ? "EEXIST" : "ENOTDIR", "mkdir", path)
      cur = next
    }
  }
  /** `rm`: an entry there needs its directory searchable and changeable. A directory's entries go first, each on
   *  its own, the rest still tried when one cannot go, as `rm -r` does (just-bash's stopped at the first). */
  override async rm(path: string, options?: Parameters<InMemoryFs["rm"]>[1]): Promise<void> {
    if (path.includes("\u0000")) return super.rm(path, options)
    const full = await this.physical(path, "rm")
    const l = await this.lstatOf(full)
    if (l === undefined) {
      await this.reach(full, "rm", path)
      if (options?.force) return
      throw error("ENOENT", "rm", path)
    }
    await this.reach(full, "rm", path)
    if (l.isDirectory && options?.recursive) {
      let first: unknown
      for (const name of await super.readdir(full)) {
        try { await this.rm(posix.join(full, name), options) } catch (e) { first ??= e }
      }
      if (first !== undefined) throw first
    }
    await this.changeable(posix.dirname(full), "rm", path)
    return super.rm(full, { ...options, recursive: false })
  }
  /** `cp`: the source readable, the target's directory there (`InMemoryFs` made it) and changeable, or the target
   *  writable, keeping its mode; a directory's entries each through here (so into a directory made read-only by
   *  its mode only once they are in). */
  override async cp(src: string, dest: string, options?: Parameters<InMemoryFs["cp"]>[2]): Promise<void> {
    const from = await this.physical(src, "cp"), to = await this.physical(dest, "cp")
    const s = await this.stat(from)
    if (s.isDirectory) {
      if (!options?.recursive) return super.cp(from, to, options)
      await this.searchable(posix.dirname(to), "cp", dest)
      const made = (await this.lstatOf(to)) === undefined
      await super.cp(from, to, options)
      // (a directory made takes its source's mode once its entries are in, as a file copied does: `InMemoryFs` gave 755)
      if (made) await super.chmod(to, s.mode)
      return
    }
    await this.open(from, "read")
    const target = await this.open(to, "write")
    const mode = (await this.statOf(target))?.mode
    await super.cp(from, target, options)
    if (mode !== undefined) await super.chmod(target, mode)
  }
  /** `mv`, a rename: the source there, its directory and the target's changeable, the target's directory there
   *  (`InMemoryFs` made it). The entries of a directory moved go with it, unchecked, as a rename moves them. */
  override async mv(src: string, dest: string): Promise<void> {
    if (moving.getStore()) return super.mv(src, dest)
    const from = await this.physical(src, "rename"), to = await this.physical(dest, "rename")
    await this.reach(from, "rename", src)
    if ((await this.lstatOf(from)) === undefined) throw error("ENOENT", "rename", src)
    await this.reach(to, "rename", dest)
    const there = await this.statOf(to)
    const moved = await this.statOf(from)
    if (there?.isDirectory && !moved?.isDirectory) throw error("EISDIR", "rename", dest)
    if (there !== undefined && !there.isDirectory && moved?.isDirectory) throw error("ENOTDIR", "rename", dest)
    await this.changeable(posix.dirname(from), "rename", src)
    await this.changeable(posix.dirname(to), "rename", dest)
    return moving.run(true, () => super.mv(from, to))
  }
}

const REASONS: Record<string, string> = {
  ENOENT: "No such file or directory", ENOTDIR: "Not a directory", EACCES: "Permission denied", EISDIR: "Is a directory",
  ENOTEMPTY: "Directory not empty", ELOOP: "Too many levels of symbolic links"
}
const errnoOf = (e: unknown): string | undefined => codeOf(e) ?? /^(E[A-Z]+)\b/.exec(e instanceof Error ? e.message : String(e))?.[1]

/**
 * Whose `rm` the host has: BSD's (macOS and the BSDs) or GNU's (Linux, and the rest). The one place WorkspaceMemory's
 * commands follow the host: an operand under a file (`rm -f f/x`, `f` a file) is one not there to GNU's `rm -f`
 * (answer 0), and to BSD's only with `-r` (`rm -f` answers 1, `rm -rf` 0), and WorkspaceLocal's shell runs the host's.
 */
export type RmFlavor = "bsd" | "gnu"
export const hostRm = (platform: string = process.platform): RmFlavor =>
  ["darwin", "freebsd", "openbsd", "netbsd"].includes(platform) ? "bsd" : "gnu"
/** Whether `rm -f` (`recursive`: `-rf`) of an operand under a file answers 0, as the flavor's `rm` does. */
export const ignoresUnderFile = (flavor: RmFlavor, recursive: boolean): boolean => flavor === "gnu" || recursive

/**
 * `rm`, as just-bash's (`-r`, `-R`, `-f`, `-v`, and their long names) but for `-f`: it ignores only an operand that
 * is not there (just-bash's `rm -f` discarded every error, so one that could not remove a file still answered 0);
 * under a file, as `flavor`'s `rm` (`hostRm`).
 */
export const rmCommand = (flavor: RmFlavor) => defineCommand("rm", async (args, ctx) => {
  let recursive = false, force = false, verbose = false, ended = false
  const absent = (code: string | undefined) => force && (code === "ENOENT" || (code === "ENOTDIR" && ignoresUnderFile(flavor, recursive)))
  const operands: Array<string> = []
  const set = (flag: string): boolean => {
    if (flag === "r" || flag === "R" || flag === "recursive") recursive = true
    else if (flag === "f" || flag === "force") force = true
    else if (flag === "v" || flag === "verbose") verbose = true
    else return false
    return true
  }
  for (const a of args) {
    if (ended || !a.startsWith("-") || a === "-") { operands.push(a); continue }
    if (a === "--") { ended = true; continue }
    if (a.startsWith("--")) { if (!set(a.slice(2))) return { stdout: "", stderr: `rm: unrecognized option '${a}'\n`, exitCode: 1 }; continue }
    for (const c of a.slice(1)) if (!set(c)) return { stdout: "", stderr: `rm: invalid option -- '${c}'\n`, exitCode: 1 }
  }
  if (operands.length === 0) return force ? { stdout: "", stderr: "", exitCode: 0 } : { stdout: "", stderr: "rm: missing operand\n", exitCode: 1 }
  let stdout = "", stderr = "", exitCode = 0
  for (const o of operands) {
    try {
      const full = ctx.fs.resolvePath(ctx.cwd, o)
      const s = await ctx.fs.lstat(full).catch((e: unknown) => { if (absent(errnoOf(e))) return undefined; throw e })
      if (s === undefined) continue
      if (s.isDirectory && !recursive) { stderr += `rm: cannot remove '${o}': Is a directory\n`; exitCode = 1; continue }
      await ctx.fs.rm(full, { recursive, force })
      if (verbose) stdout += `removed '${o}'\n`
    } catch (e) {
      const code = errnoOf(e)
      if (absent(code)) continue
      stderr += `rm: cannot remove '${o}': ${(code && REASONS[code]) ?? (e instanceof Error ? e.message : String(e))}\n`
      exitCode = 1
    }
  }
  return { stdout, stderr, exitCode }
})

/** `rm` as the host's (`hostRm`): the one WorkspaceMemory runs. */
export const rm = rmCommand(hostRm())
