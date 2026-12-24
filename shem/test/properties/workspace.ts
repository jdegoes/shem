/**
 * Property suite: the workspace adapters against one model (pattern WS of
 * the bug-pattern plan, decision 284: about 18 bugs were an adapter
 * disagreeing with the others or with its rules: `..`, the root, a file
 * under a file, newlines in names, atomic writes, interruption). This turns
 * W6 of `test/workspace.ts`, a fixed conformance test, into a property.
 *
 * Generated operation sequences (write, read, edit with replacement text
 * holding `$&` and friends, list, upload batches, exec of simple commands,
 * a group of concurrent edits and writes, and an exec interrupted while it
 * runs) over awkward paths (`..` chains, a leading or trailing `/`, the
 * root as `/`, `.` or "", dotfiles, `..foo`, spaces, newlines, tabs,
 * quotes, backslashes, `$&`, `%2F`, `-n`, non-ASCII, a file under a file, a
 * directory written as a file, a NUL character and a 256-byte name) run on
 * WorkspaceMemory, WorkspaceLocal (a temporary directory), `Workspace.files`
 * and WorkspaceRemote (its handler over WorkspaceLocal, in-process), each
 * through the Workspace actor's client, and each outcome must be the one an
 * in-memory tree model gives:
 *
 * - (a) every operation's outcome (a result, `not found`, `no match`, or
 *   refused: a defect, which reaches the caller as an interruption);
 * - (b) after each case, the whole tree (listed from the root, every file
 *   read) is the model's: so a refused upload wrote nothing, an
 *   interrupted command wrote nothing after its interruption, and
 *   concurrent edits all landed.
 *
 * - (c) rollback, over every starting shape (decision 289): see its
 *   section below (links, modes, long paths, a fault at each step).
 * - (d) commands, over every target shape: every redirection form × target
 *   state × spelling of its path, and every command that makes, removes,
 *   copies, moves or opens a file × target state (see its section).
 *
 * Documented differences, allowed: `Workspace.files` has no shell (exec
 * answers code 127 and changes nothing); symbolic links (decisions 274 to
 * 278) are not generated in (a, b), only in (c), and modes only as `chmod
 * a-w` and `u+w` through the shell; names that differ only in case
 * or Unicode normalization are not generated (a case-insensitive
 * filesystem, as macOS's, would take them as one: the host's, not Shem's).
 * A command's result is its exit status (zero or not), its stdout and the
 * tree; not stderr's wording, which differs by host (the guide).
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (common.ts);
 * `SHEM_PROPERTY_SCRATCH` (the local adapters' folder); `SHEM_PROPERTY_DEBUG`
 * prints each run on stderr; `SHEM_WORKSPACE_CASE=<case JSON>` runs one case;
 * `SHEM_WORKSPACE_ONLY=rollback` runs (c) alone, `=commands` (d) alone.
 */
import { Arbitrary, Effect, Exit, Layer, Logger } from "effect"
import { spawnSync } from "node:child_process"
import { chmodSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Actor, Fn, ShemProvider, Workspace } from "../../src/shem/index.js"
import { derive } from "../../src/shem/Idempotency.js"
import * as WorkspaceLocal from "../../src/shem/WorkspaceLocal.js"
import * as WorkspaceMemory from "../../src/shem/WorkspaceMemory.js"
import * as WorkspaceRemote from "../../src/shem/WorkspaceRemote.js"
import { hostRm, ignoresUnderFile } from "../../src/shem/internal/strict-fs.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, markFailed, property, runs, show } from "./common.js"
import type { Row } from "./shapes.js"
import { combinations, Coverage, dimension, pick, seedOf, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"

// ---------------------------------------------------------------- operations

/** How `printf` reaches its file: `>`, `>>`, `2>` (its text to stdout, the file made empty), `>|`, `> f 2>&1`, and under
 *  `set -C` (noclobber) `>`, `>|` and `>>`. (`&>` is bash's, not POSIX: dash, Linux's sh, runs `cmd &` then `> f`.) */
const FORMS = [">", ">>", "2>", ">|", "both", "C>", "C>|", "C>>"] as const
type Form = typeof FORMS[number]
/**
 * A command. `p` is a key (a plain relative path); `spell`, where given, is the path as the command is given it
 * (`./<x>/../<p>`, `./<p>/`, `./<p>/.`), whose key the model finds by the kernel's walk; else it is `./<p>`. `cp` and
 * `mv` take the file `s` as their source.
 */
type Cmd =
  | { readonly c: "printf"; readonly p: string; readonly text: string; readonly form?: Form; readonly spell?: string }
  | { readonly c: "mkdir"; readonly p: string } | { readonly c: "mkdir1"; readonly p: string }
  | { readonly c: "rm"; readonly p: string } | { readonly c: "rm!"; readonly p: string } | { readonly c: "rm-rf"; readonly p: string }
  | { readonly c: "cat"; readonly p: string } | { readonly c: "cat<"; readonly p: string; readonly spell?: string }
  | { readonly c: "chmod"; readonly p: string; readonly w: boolean }
  | { readonly c: "cp"; readonly p: string } | { readonly c: "mv"; readonly p: string }
  | { readonly c: "tee"; readonly p: string; readonly text: string } | { readonly c: "touch"; readonly p: string }
type Op =
  | { readonly op: "write"; readonly path: string; readonly content: string }
  | { readonly op: "read"; readonly path: string }
  | { readonly op: "edit"; readonly path: string; readonly old: string; readonly new: string }
  | { readonly op: "list"; readonly path: string }
  | { readonly op: "upload"; readonly files: ReadonlyArray<readonly [string, string]> }
  | { readonly op: "exec"; readonly cmd: Cmd }
  | { readonly op: "together"; readonly path: string; readonly tokens: number; readonly other: string }
  | { readonly op: "killed"; readonly p: string }
interface Case { readonly ops: ReadonlyArray<Op> }

// ---------------------------------------------------------------- the model

class Leaves extends Error {}
/** A path as a key (`.` and `..` resolved, a leading `/` dropped), or `Leaves` (a `..` above the root). */
const norm = (path: string): string => {
  const parts: Array<string> = []
  for (const p of path.split("/")) {
    if (p === "" || p === ".") continue
    if (p === "..") { if (parts.pop() === undefined) throw new Leaves() }
    else parts.push(p)
  }
  return parts.join("/")
}
const parentsOf = (k: string): Array<string> => { const ps = k.split("/"); return ps.slice(0, -1).map((_, i) => ps.slice(0, i + 1).join("/")) }
/** A tree: its files and directories, and (the model's) the entries made read-only by `chmod a-w`. */
interface Tree { readonly files: Map<string, string>; readonly dirs: Set<string>; readonly ro?: Set<string> }
const emptyTree = (): Tree => ({ files: new Map(), dirs: new Set(), ro: new Set() })
/** Whether this process obeys modes: root's is let through by the kernel, so a read-only entry is writable there. */
const OBEYS_MODES = !(typeof process.geteuid === "function" && process.geteuid() === 0)
/** An outcome, as compared: `ok <JSON>`, `error <e>`, `refused` (a defect, or the interruption it becomes), `interrupted` (the caller's own). */
type Outcome = string
const REFUSED = "refused"
const FAILED = "exec fail"
/** Whether a name is one a filesystem cannot hold (NUL, or a segment over 255 bytes): written only to the in-state workspace. */
const unholdable = (k: string) => k.includes("\u0000") || k.split("/").some((s) => new TextEncoder().encode(s).length > 255)
type Flavor = "fs" | "files"
/** Whether an operation names a path some adapters cannot hold (each may refuse it, or hold it exactly). */
const namesUnholdable = (o: Op): boolean => {
  const ks = o.op === "upload" ? o.files.map(([p]) => p) : "path" in o ? [o.path] : []
  return ks.some((k) => { try { return unholdable(norm(k)) } catch { return false } })
}
/** The kernel's walk of a command's path (relative to the root): its key, or undefined where the walk fails (a `.`,
 *  `..` or trailing `/` after an entry that is missing or a file, or a component under a file). */
const walked = (t: Tree, spelled: string): string | undefined => {
  const isDir = (k: string) => k === "" || t.dirs.has(k)
  const segs = spelled.split("/"), cur: Array<string> = []
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!
    if (s === "" && i < segs.length - 1) continue
    if (s === "" || s === "." || s === "..") {
      if (!isDir(cur.join("/"))) return undefined
      if (s === "..") { if (cur.pop() === undefined) return undefined }
      continue
    }
    if (cur.length > 0 && !isDir(cur.join("/"))) return undefined
    cur.push(s)
  }
  return cur.join("/")
}
/** One operation on the model: its outcome, the tree changed in place (`refuseUnholdable`: such a name is refused). */
const apply = (t: Tree, o: Op, flavor: Flavor, refuseUnholdable = false): Outcome => {
  const ro = t.ro ?? new Set<string>()
  const isDir = (k: string) => k === "" || t.dirs.has(k)
  const parentOf = (k: string) => parentsOf(k).pop() ?? ""
  const placeable = (k: string) => k !== "" && !isDir(k) && parentsOf(k).every((p) => !t.files.has(p)) && !(refuseUnholdable && unholdable(k))
  /** Whether a workspace's write may make or replace the file `k` (its directories made as needed): a file there
   *  without `w` may not be replaced, nor an entry added to a directory without `w`. */
  const writable = (k: string) => {
    if (t.files.has(k)) return !ro.has(k)
    const first = [...parentsOf(k), k].find((p) => !isDir(p))
    return first === undefined || !ro.has(parentOf(first))
  }
  const put = (k: string, text: string) => { t.files.set(k, text); for (const p of parentsOf(k)) t.dirs.add(p) }
  const drop = (k: string) => { t.files.delete(k); t.dirs.delete(k); ro.delete(k) }
  /** An open for writing by the shell: its directory there, the target no directory, `w` where needed (`noclobber`:
   *  an existing file refused). */
  const openable = (k: string, noclobber = false) => {
    const parent = parentOf(k)
    if (!isDir(parent) || isDir(k)) return false
    if (t.files.has(k)) return !noclobber && !ro.has(k)
    return !ro.has(parent)
  }
  /** `rm -rf`, as POSIX's: each entry inside first, each on its own, then the directory, if its own all went. */
  const removeTree = (k: string): boolean => {
    if (t.files.has(k)) { if (ro.has(parentOf(k))) return false; drop(k); return true }
    const children = [...new Set([...t.files.keys(), ...t.dirs].filter((x) => x.startsWith(`${k}/`)).map((x) => `${k}/${x.slice(k.length + 1).split("/")[0]!}`))].sort()
    let all = true
    for (const c of children) if (!removeTree(c)) all = false
    if (!all || ro.has(parentOf(k))) return false
    drop(k); return true
  }
  try {
    switch (o.op) {
      case "write": { const k = norm(o.path); if (!placeable(k) || !writable(k)) return REFUSED; put(k, o.content); return "ok null" }
      case "read": { const k = norm(o.path); const f = t.files.get(k); return f === undefined ? `error "not found"` : `ok ${JSON.stringify(f)}` }
      case "edit": {
        const k = norm(o.path); const f = t.files.get(k)
        if (f === undefined) return `error "not found"`
        if (!f.includes(o.old)) return `error "no match"`
        if (!writable(k)) return REFUSED
        put(k, f.replace(o.old, () => o.new)); return "ok null"
      }
      case "list": {
        const k = norm(o.path)
        if (!isDir(k)) return "ok []"
        const prefix = k === "" ? "" : `${k}/`
        const names = new Set<string>()
        for (const x of [...t.files.keys(), ...t.dirs]) if (x.startsWith(prefix) && x !== k) names.add(x.slice(prefix.length).split("/")[0]!)
        return `ok ${JSON.stringify([...names].sort())}`
      }
      case "upload": {
        const ks = o.files.map(([p]) => norm(p))
        for (const k of ks) if (!placeable(k) || ks.some((g) => g.startsWith(`${k}/`))) return REFUSED
        // (written in order, each after the directories of those before it: one that may not be written undoes all)
        const trial: Tree = { files: new Map(t.files), dirs: new Set(t.dirs), ro: new Set(ro) }
        for (const [i, [, c]] of o.files.entries()) if (apply(trial, { op: "write", path: ks[i]!, content: c }, flavor) === REFUSED) return REFUSED
        o.files.forEach(([, c], i) => put(ks[i]!, c))
        return "ok null"
      }
      case "exec": {
        if (flavor === "files") return "exec 127"
        const c = o.cmd
        switch (c.c) {
          case "printf": {
            const form = c.form ?? ">"
            const k = c.spell === undefined ? c.p : walked(t, c.spell)
            if (k === undefined || k === "" || !openable(k, form === "C>")) return FAILED
            if (form === "2>") { put(k, ""); return `exec 0 ${c.text}` }
            put(k, form === ">>" || form === "C>>" ? `${t.files.get(k) ?? ""}${c.text}` : c.text)
            return "exec 0 "
          }
          case "tee": { if (!openable(c.p)) return FAILED; put(c.p, c.text); return `exec 0 ${c.text}` }
          case "touch": {
            if (t.files.has(c.p) || isDir(c.p)) return "exec 0 "
            if (!openable(c.p)) return FAILED
            put(c.p, ""); return "exec 0 "
          }
          case "mkdir": {
            const k = c.p
            if (parentsOf(k).some((p) => t.files.has(p)) || t.files.has(k)) return FAILED
            const first = [...parentsOf(k), k].find((p) => !isDir(p))
            if (first !== undefined && ro.has(parentOf(first))) return FAILED
            t.dirs.add(k); for (const p of parentsOf(k)) t.dirs.add(p); return "exec 0 "
          }
          case "mkdir1": {
            const k = c.p
            if (!isDir(parentOf(k)) || t.files.has(k) || isDir(k) || ro.has(parentOf(k))) return FAILED
            t.dirs.add(k); return "exec 0 "
          }
          // (with `-f`, one not there is nothing to do; one under a file is not there to GNU's `rm -f`, and to BSD's
          // (macOS's) only with `-r`: the host's, as WorkspaceLocal's shell runs it, `hostRm`)
          case "rm": case "rm!": {
            const k = c.p
            if (isDir(k)) return FAILED
            if (parentsOf(k).some((p) => t.files.has(p))) return c.c === "rm" && ignoresUnderFile(hostRm(), false) ? "exec 0 " : FAILED
            if (!t.files.has(k)) return c.c === "rm" ? "exec 0 " : FAILED
            if (ro.has(parentOf(k))) return FAILED
            drop(k); return "exec 0 "
          }
          case "rm-rf": {
            const k = c.p
            if (parentsOf(k).some((p) => t.files.has(p)) || (!t.files.has(k) && !isDir(k))) return "exec 0 "
            return removeTree(k) ? "exec 0 " : FAILED
          }
          case "cat": { const f = t.files.get(c.p); return f === undefined ? FAILED : `exec 0 ${f}` }
          case "cat<": {
            const k = c.spell === undefined ? c.p : walked(t, c.spell)
            const f = k === undefined ? undefined : t.files.get(k)
            return f === undefined ? FAILED : `exec 0 ${f}`
          }
          case "chmod": {
            const k = c.p
            if (parentsOf(k).some((p) => t.files.has(p)) || (!t.files.has(k) && !isDir(k))) return FAILED
            if (OBEYS_MODES) { if (c.w) ro.delete(k); else ro.add(k) }
            return "exec 0 "
          }
          // (the source: the file `s`; into a directory, as `<dir>/s`; a rename replaces a read-only file, needing
          // only its directories' `w`)
          case "cp": case "mv": {
            const src = t.files.get("s")
            if (src === undefined) return FAILED
            const k = isDir(c.p) ? `${c.p}/s` : c.p
            if (!isDir(parentOf(k)) || isDir(k)) return FAILED
            if (c.c === "cp" ? !openable(k) : ro.has(parentOf(k))) return FAILED
            const wasRo = ro.has("s")
            put(k, src)
            if (c.c === "mv") { drop("s"); ro.delete(k); if (wasRo) ro.add(k) }
            return "exec 0 "
          }
        }
      }
      // eslint-disable-next-line no-fallthrough
      case "together": {
        const k = o.path
        const want = Array.from({ length: o.tokens }, (_, i) => `#${i}#`).join(" ")
        put(k, want); put(o.other, "other")
        return "ok"
      }
      case "killed": return flavor === "files" ? "exec 127" : "interrupted"
    }
  } catch (e) { if (e instanceof Leaves) return REFUSED; throw e }
}

// ---------------------------------------------------------------- generating (a seeded PRNG: the case is data)

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const SEGMENTS = ["a", "b", "c", "d.txt", ".env", "..foo", " ", "a b", "x\ny", "é", "日本", "$&", "*", "?", "'", "\"", "\\", "-n", "~", "%2F", "#", "t\tab", "..", ".", ""]
const RARE = ["n\u0000ul", "L".repeat(256)]
/** Names a command may take (no NUL, short): plain relative keys, given to the shell as `./<key>`. */
const SAFE = ["a", "b", "c", "d.txt", ".env", "..foo", "a b", "x\ny", "é", "$&", "*", "'", "\"", "\\", "-n", "~", "#"]
const CONTENTS = ["", "x", "hello world", "line1\nline2\n", "$&0 ($')", "日本語 €", "a\r\nb", "tab\there", "@@ $1 $$ $` $'"]
const generate = (seed: number): Case => {
  const r = rng(seed)
  const n = (k: number) => Math.floor(r() * k)
  const pick = <X>(xs: ReadonlyArray<X>): X => xs[n(xs.length)]!
  const known: Array<string> = []
  const segment = () => r() < 0.06 ? pick(RARE) : pick(SEGMENTS)
  const path = (): string => {
    if (known.length > 0 && r() < 0.35) {
      // (a path written before, respelled: a leading or trailing slash, a `.` or `x/..` inside)
      const k = pick(known)
      return pick([k, `/${k}`, `${k}/`, `./${k}`, `a/../${k}`, `${k}/..`, `${k}/x`, `${k}/x/y`])
    }
    const roll = r()
    if (roll < 0.05) return pick(["/", ".", ""])
    const segs = Array.from({ length: 1 + n(3) }, segment)
    return `${r() < 0.2 ? "/" : ""}${segs.join("/")}${r() < 0.1 ? "/" : ""}`
  }
  const safeKey = () => known.length > 0 && r() < 0.5 && (() => { try { const k = norm(pick(known)); return k !== "" && !k.includes("\u0000") && k.length < 200 } catch { return false } })() ? norm(pick(known)) : Array.from({ length: 1 + n(2) }, () => pick(SAFE)).join("/")
  const remember = (p: string) => { try { if (norm(p) !== "") known.push(p) } catch { /* leaves */ } }
  const ops: Array<Op> = []
  const len = 3 + n(10)
  let together = 0
  for (let i = 0; i < len; i++) {
    const roll = r()
    if (roll < 0.25) { const p = path(); remember(p); ops.push({ op: "write", path: p, content: pick(CONTENTS) }) }
    else if (roll < 0.37) ops.push({ op: "read", path: path() })
    else if (roll < 0.5) {
      const old = r() < 0.6 ? pick(["x", "hello", "line2", "$&", "日本", "\n", "", "a", "@@", "$'"]) : pick(CONTENTS)
      ops.push({ op: "edit", path: path(), old, new: pick(["1", "$&$&", "$'", "$`", "", "new\ntext", "日本"]) })
    }
    else if (roll < 0.6) ops.push({ op: "list", path: r() < 0.3 ? pick(["", "/", ".", "a", "a/.."]) : path() })
    else if (roll < 0.72) {
      const files: Array<readonly [string, string]> = Array.from({ length: n(4) }, () => { const p = path(); return [p, pick(CONTENTS)] as const })
      for (const [p] of files) remember(p)
      ops.push({ op: "upload", files })
    }
    else if (roll < 0.9) {
      const p = safeKey()
      remember(p)
      // (a file written by each redirection, a read-only entry (`chmod a-w`, `u+w` undoing it) that later writes,
      // commands and uploads meet)
      const c = pick(["printf", "printf", "printf", "mkdir", "rm", "cat", "cat", "chmod"] as const)
      ops.push({ op: "exec", cmd: c === "printf" ? { c, p, text: pick(["", "x", "hi there", "two\nlines", "é"]), form: pick(FORMS) }
        : c === "chmod" ? { c, p, w: r() < 0.3 } : { c, p } })
    }
    else if (roll < 0.96) { together++; ops.push({ op: "together", path: `tg${together}.txt`, tokens: 2 + n(4), other: `tgo${together}` }) }
    else ops.push({ op: "killed", p: `killed${i}` })
  }
  return { ops }
}
const bytes4 = Arbitrary.array(elementOf(Array.from({ length: 256 }, (_, i) => i)), { minLength: 4, maxLength: 4 })
const cases: Arbitrary.Arbitrary<Case> = Arbitrary.map(bytes4, (bs) => generate(((bs[0]! << 24) | (bs[1]! << 16) | (bs[2]! << 8) | bs[3]!) >>> 0))
const showOp = (o: Op): string => o.op === "write" ? `write ${JSON.stringify(o.path)} ${JSON.stringify(o.content)}` : o.op === "read" || o.op === "list" ? `${o.op} ${JSON.stringify(o.path)}`
  : o.op === "edit" ? `edit ${JSON.stringify(o.path)} ${JSON.stringify(o.old)}→${JSON.stringify(o.new)}` : o.op === "upload" ? `upload {${o.files.map(([p, c]) => `${JSON.stringify(p)}: ${JSON.stringify(c)}`).join(", ")}}`
  : o.op === "exec" ? `exec ${command(o.cmd)}` : o.op === "together" ? `together ${o.path} (${o.tokens} edits) + write ${o.other}` : `killed ${o.p}`
const showCase = (c: Case) => `${c.ops.map(showOp).join("; ")}\n    as JSON: ${JSON.stringify(c)}`
const shrinkCase = (c: Case): ReadonlyArray<Case> => {
  const out: Array<Case> = c.ops.map((_, i) => ({ ops: [...c.ops.slice(0, i), ...c.ops.slice(i + 1)] })).filter((x) => x.ops.length > 0)
  c.ops.forEach((o, i) => { if (o.op === "upload" && o.files.length > 1) o.files.forEach((_, j) => out.push({ ops: c.ops.map((x, m) => m === i ? { op: "upload", files: o.files.filter((_, q) => q !== j) } : x) })) })
  return out
}

// ---------------------------------------------------------------- running a case

const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`
const REDIRECT: Record<Form, (target: string) => string> = {
  ">": (t) => `> ${t}`, ">>": (t) => `>> ${t}`, "2>": (t) => `2> ${t}`, ">|": (t) => `>| ${t}`, "both": (t) => `> ${t} 2>&1`,
  "C>": (t) => `> ${t}`, "C>|": (t) => `>| ${t}`, "C>>": (t) => `>> ${t}`
}
const command = (c: Cmd): string => {
  const at = quote(`./${c.p}`)
  switch (c.c) {
    case "printf": { const form = c.form ?? ">"; return `${form.startsWith("C") ? "set -C; " : ""}printf %s ${quote(c.text)} ${REDIRECT[form](c.spell === undefined ? at : quote(c.spell))}` }
    case "mkdir": return `mkdir -p ${at}`
    case "mkdir1": return `mkdir ${at}`
    case "rm": return `rm -f ${at}`
    case "rm!": return `rm ${at}`
    case "rm-rf": return `rm -rf ${at}`
    case "cat": return `cat ${at}`
    case "cat<": return `cat < ${c.spell === undefined ? at : quote(c.spell)}`
    case "chmod": return `chmod ${c.w ? "u+w" : "a-w"} ${at}`
    case "cp": return `cp ./s ${at}`
    case "mv": return `mv ./s ${at}`
    case "tee": return `printf %s ${quote(c.text)} | tee ${at}`
    case "touch": return `touch ${at}`
  }
}
type AdapterName = "memory" | "local" | "files" | "remote"
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const root = tempDir(join(scratch, "shem-ws-props-"))   // (deleted when the process exits: test/temp)
const envOf = (a: AdapterName): Layer.Layer<never> => (a === "files"
  ? ShemProvider.host(Workspace.files)
  : ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(a === "memory" ? WorkspaceMemory.layer : a === "local" ? WorkspaceLocal.layer(join(root, "local"))
    : Layer.unwrap(Effect.map(Effect.provide(WorkspaceRemote.handler, WorkspaceLocal.layer(join(root, "remote"))),
      (handle) => WorkspaceRemote.layer("http://box.test", { fetch: (input, init) => handle(new Request(input as string, init)) }))) as never))
).pipe(Layer.provideMerge(ShemProvider.memory)) as unknown as Layer.Layer<never>
const ADAPTERS: ReadonlyArray<AdapterName> = ["memory", "local", "files", "remote"]
const outcomeOf = (e: Exit.Exit<unknown, unknown>): Outcome => {
  if (Exit.isSuccess(e)) return `ok ${JSON.stringify(e.value ?? null)}`
  const err = Exit.findErrorOption(e)
  if (err._tag === "Some") return `error ${JSON.stringify(err.value)}`
  // (a refusal is a defect in the adapter, which reaches the workspace's caller as an interruption: the two are one here)
  return REFUSED
}
interface Run { readonly outcomes: ReadonlyArray<Outcome>; readonly tree: Tree | string }
let wsCount = 0
type WsClient = Record<string, (a: unknown) => Effect.Effect<any, unknown>>
const onAdapter = (c: Case, a: AdapterName): Effect.Effect<Run, never, never> => Effect.provide(Effect.gen(function* () {
  const ws = (yield* Actor.create(Workspace.Workspace)({ name: `p${++wsCount}-${a}` })) as unknown as WsClient
  const timed = <X>(e: Effect.Effect<X, unknown>) => Effect.exit(Effect.timeout(e, "5 seconds"))
  const outcomes: Array<Outcome> = []
  for (const o of c.ops) {
    switch (o.op) {
      case "write": outcomes.push(outcomeOf(yield* timed(ws.write!({ path: o.path, content: o.content })))); break
      case "read": outcomes.push(outcomeOf(yield* timed(ws.read!({ path: o.path })))); break
      case "edit": outcomes.push(outcomeOf(yield* timed(ws.edit!({ path: o.path, old: o.old, new: o.new })))); break
      case "list": outcomes.push(outcomeOf(yield* timed(ws.list!({ path: o.path })))); break
      case "upload": outcomes.push(outcomeOf(yield* timed(ws.upload!({ files: Object.fromEntries(o.files) })))); break
      case "exec": {
        const x = yield* timed(ws.exec!({ command: command(o.cmd) }))
        if (Exit.isFailure(x)) { outcomes.push(`exec ${outcomeOf(x)}`); break }
        const v = x.value as { stdout: string; code: number }
        outcomes.push(v.code === 127 && a === "files" ? "exec 127" : v.code === 0 ? `exec 0 ${v.stdout}` : FAILED)
        break
      }
      case "together": {
        const tokens = Array.from({ length: o.tokens }, (_, i) => `@${i}@`)
        const w = yield* timed(ws.write!({ path: o.path, content: tokens.join(" ") }))
        if (Exit.isFailure(w)) { outcomes.push(`setup ${outcomeOf(w)}`); break }
        const all = yield* timed(Effect.all([...tokens.map((t, i) => ws.edit!({ path: o.path, old: t, new: `#${i}#` })), ws.write!({ path: o.other, content: "other" })], { concurrency: "unbounded" }))
        outcomes.push(Exit.isSuccess(all) ? "ok" : `together ${outcomeOf(all)}`)
        break
      }
      case "killed": {
        if (a === "files") { outcomes.push("exec 127"); break }
        const x = yield* Effect.exit(Effect.timeout(ws.exec!({ command: `sleep 0.3; printf x > ${quote(`./${o.p}`)}` }), "60 millis"))
        yield* Effect.sleep("450 millis")
        outcomes.push(Exit.isFailure(x) ? "interrupted" : `finished ${outcomeOf(x)}`)
        break
      }
    }
  }
  // the whole tree: listed from the root, every file read
  const tree: Tree = { files: new Map(), dirs: new Set() }
  const walk = (dir: string, depth: number): Effect.Effect<string | undefined, never, never> => Effect.gen(function* () {
    if (depth > 6) return undefined
    const l = yield* timed(ws.list!({ path: dir === "" ? "/" : dir }))
    if (Exit.isFailure(l)) return `listing ${JSON.stringify(dir)}: ${outcomeOf(l)}`
    for (const name of l.value as ReadonlyArray<string>) {
      const k = dir === "" ? name : `${dir}/${name}`
      const f = yield* timed(ws.read!({ path: k }))
      if (Exit.isSuccess(f)) { tree.files.set(k, f.value as string); continue }
      // (not a file: a directory, whose listing may be empty)
      tree.dirs.add(k)
      const w = yield* walk(k, depth + 1)
      if (w !== undefined) return w
    }
    return undefined
  })
  const trouble = yield* walk("", 0)
  // (every entry writable again, so the scratch folder can be deleted)
  if (a !== "files" && c.ops.some((o) => o.op === "exec" && o.cmd.c === "chmod")) yield* timed(ws.exec!({ command: "chmod -R u+w ." }))
  return { outcomes, tree: trouble ?? tree }
}), envs.get(a)!) as unknown as Effect.Effect<Run, never, never>
const envs = new Map<AdapterName, any>()

// ---------------------------------------------------------------- the checks

const stats = { cases: 0, ops: 0, refused: 0, uploadsRefused: 0, execs: 0, together: 0, killed: 0, awkward: 0 }
const quiet = <X, E, R>(body: Effect.Effect<X, E, R>): Effect.Effect<X, E, R> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
const memo = new Map<string, Promise<Run>>()
const runOf = (c: Case, a: AdapterName): Effect.Effect<Run> => Effect.suspend(() => {
  const key = `${a}:${JSON.stringify(c)}`
  let t = memo.get(key)
  if (!t) { t = Effect.runPromise(quiet(onAdapter(c, a))); memo.set(key, t); if (memo.size > 400) memo.delete(memo.keys().next().value!) }
  if (process.env.SHEM_PROPERTY_DEBUG) t.then((x) => console.error(`# ${a}: ${showCase(c)}\n# ${show(x)}`))
  return Effect.promise(() => t!)
})
/** The model's outcomes and tree; an operation naming a path some adapters cannot hold follows what the adapter
 *  answered (`got`): refused, it changes nothing; otherwise it is held exactly (refuse-or-exact). */
const expected = (c: Case, flavor: Flavor, got?: ReadonlyArray<Outcome>): { readonly outcomes: ReadonlyArray<Outcome>; readonly tree: Tree } => {
  const t = emptyTree()
  return { outcomes: c.ops.map((o, i) => apply(t, o, flavor, namesUnholdable(o) && got?.[i] === REFUSED)), tree: t }
}
const showTree = (t: Tree) => show({ files: Object.fromEntries([...t.files].sort()), dirs: [...t.dirs].sort() })
const sameTree = (a: Tree, b: Tree) => showTree(a) === showTree(b)
// (No known causes. ADV103-3 and ADV103-4 are fixed: a partial upload, directories left by a refused write and a file
// under a file all fail. So is "just-bash", WorkspaceMemory's commands disagreeing with sh: a redirection into a
// missing directory succeeded; its filesystem now walks paths and obeys modes as the kernel does, internal/strict-fs.)
const KNOWN: ReadonlyArray<Known> = []
const tally = (c: Case) => {
  stats.cases++
  const t = emptyTree()
  for (const o of c.ops) {
    stats.ops++
    const r = apply(t, o, "fs")
    if (r === REFUSED) { stats.refused++; if (o.op === "upload") stats.uploadsRefused++ }
    if (o.op === "exec") stats.execs++
    if (o.op === "together") stats.together++
    if (o.op === "killed") stats.killed++
    if (JSON.stringify(o).match(/\\n|\\t|\\u0000|LLLL|\.\.|é|日本/)) stats.awkward++
  }
}
const check = (c: Case) => Effect.gen(function* () {
  tally(c)
  for (const a of ADAPTERS) {
    const r = yield* runOf(c, a)
    const want = expected(c, a === "files" ? "files" : "fs", r.outcomes)
    for (let i = 0; i < c.ops.length; i++) {
      const got = r.outcomes[i]!, w = want.outcomes[i]!
      if (got !== w) return fail(`${a}: operation ${i + 1} (${showOp(c.ops[i]!)}) answered ${show(got)}, the model says ${show(w)}`)
    }
    if (typeof r.tree === "string") return fail(`${a}: the tree could not be read: ${r.tree}`)
    if (!sameTree(r.tree, want.tree)) return fail(`${a}: the tree after the case is ${showTree(r.tree)}, the model's ${showTree(want.tree)}`)
  }
  return undefined as Failure | undefined
})

// ---------------------------------------------------------------- the suite

const RUNS = runs(30)
const options = { runs: RUNS, maxShrinks: 0, display: showCase, shrink: shrinkCase, limit: "900 seconds", known: KNOWN }
const started = Date.now()

// ---------------------------------------------------------------- (d) commands over every target shape

/*
 * (d) Each way a command reaches a file, over each state its target can be in, on every adapter against the model
 * (a, b's check): every redirection form (and `cat <`) × every target × every spelling of its path, the full product;
 * and every other command that makes, removes, copies, moves or opens a file × every target. Not random: the
 * random cases above met a redirection into a missing directory now and then, and none of the rest (WorkspaceMemory's
 * just-bash succeeded in each, where sh fails). Not generated: `cmd < dir` with a `cmd` that does not read its input,
 * which sh lets succeed and WorkspaceMemory cannot (the guide's limits); `cat < dir` (sh's fails too) is.
 */
const D_TARGETS = ["missing", "existing file", "read-only file", "directory", "read-only directory", "in a missing directory",
  "in a nested missing directory", "under a file", "new in a read-only directory", "existing in a read-only directory"] as const
type DTarget = typeof D_TARGETS[number]
const D_SPELLINGS = ["plain", "trailing slash", "dot after", "dotdot through missing", "dotdot through file", "dotdot through directory"] as const
type DSpelling = typeof D_SPELLINGS[number]
const D_VIA = [...FORMS, "cat <"] as const
const D_COMMANDS = ["mkdir -p", "mkdir", "rm -f", "rm", "rm -rf", "cp", "mv", "tee", "touch"] as const
type DCommand = typeof D_COMMANDS[number]
/** The operations that make a target's state, and its key. */
const dTarget = (target: DTarget): { readonly setup: ReadonlyArray<Op>; readonly key: string } => {
  const write = (path: string): Op => ({ op: "write", path, content: "old" })
  const sh = (cmd: Cmd): Op => ({ op: "exec", cmd })
  switch (target) {
    case "missing": return { setup: [], key: "t" }
    case "existing file": return { setup: [write("t")], key: "t" }
    case "read-only file": return { setup: [write("t"), sh({ c: "chmod", p: "t", w: false })], key: "t" }
    case "directory": return { setup: [sh({ c: "mkdir", p: "t" })], key: "t" }
    case "read-only directory": return { setup: [write("t/in"), sh({ c: "chmod", p: "t", w: false })], key: "t" }
    case "in a missing directory": return { setup: [], key: "m/t" }
    case "in a nested missing directory": return { setup: [], key: "m/n/t" }
    case "under a file": return { setup: [write("f")], key: "f/t" }
    case "new in a read-only directory": return { setup: [sh({ c: "mkdir", p: "r" }), sh({ c: "chmod", p: "r", w: false })], key: "r/t" }
    case "existing in a read-only directory": return { setup: [write("r/t"), sh({ c: "chmod", p: "r", w: false })], key: "r/t" }
  }
}
const dSpell = (spelling: DSpelling, key: string): { readonly setup: ReadonlyArray<Op>; readonly spell: string } => {
  switch (spelling) {
    case "plain": return { setup: [], spell: `./${key}` }
    case "trailing slash": return { setup: [], spell: `./${key}/` }
    case "dot after": return { setup: [], spell: `./${key}/.` }
    case "dotdot through missing": return { setup: [], spell: `./nx/../${key}` }
    case "dotdot through file": return { setup: [{ op: "write", path: "xf", content: "x" }], spell: `./xf/../${key}` }
    case "dotdot through directory": return { setup: [{ op: "exec", cmd: { c: "mkdir", p: "xd" } }], spell: `./xd/../${key}` }
  }
}
const dRedirectCase = (row: Row): Case => {
  const t = dTarget(row["target"] as DTarget), s = dSpell(row["spelling"] as DSpelling, t.key)
  const via = row["via"] as typeof D_VIA[number]
  const cmd: Cmd = via === "cat <" ? { c: "cat<", p: t.key, spell: s.spell } : { c: "printf", p: t.key, text: "new", form: via, spell: s.spell }
  return { ops: [...t.setup, ...s.setup, { op: "exec", cmd }] }
}
const dCommandCase = (row: Row): Case => {
  const t = dTarget(row["target"] as DTarget), p = t.key
  const c = row["command"] as DCommand
  const cmd: Cmd = c === "mkdir -p" ? { c: "mkdir", p } : c === "mkdir" ? { c: "mkdir1", p } : c === "rm -f" ? { c: "rm", p } : c === "rm" ? { c: "rm!", p }
    : c === "rm -rf" ? { c: "rm-rf", p } : c === "cp" ? { c: "cp", p } : c === "mv" ? { c: "mv", p } : c === "tee" ? { c: "tee", p, text: "new" } : { c: "touch", p }
  return { ops: [...(c === "cp" || c === "mv" ? [{ op: "write", path: "s", content: "src" } as Op] : []), ...t.setup, { op: "exec", cmd }] }
}
const commandsSuite = Effect.gen(function* () {
  const rdims = [dimension("via", D_VIA), dimension("target", D_TARGETS), dimension("spelling", D_SPELLINGS)]
  const rcov = new Coverage("(d) redirections", rdims)
  yield* shapePass("(d) every redirection (>, >>, 2>, >|, > f 2>&1, under set -C >, >| and >>, and cat <) into every target state, by every spelling of its path, on every adapter: the outcome, stdout and tree are the model's (sh's)",
    rcov, combinations(rdims, 1000), dRedirectCase, check, showCase)
  rcov.report()
  const cdims = [dimension("command", D_COMMANDS), dimension("target", D_TARGETS)]
  const ccov = new Coverage("(d) commands", cdims)
  yield* shapePass("(d) mkdir, mkdir -p, rm, rm -f, rm -rf, cp, mv, tee and touch on every target state, on every adapter: the outcome, stdout and tree are the model's (sh's)",
    ccov, combinations(cdims, 1000), dCommandCase, check, showCase)
  ccov.report()
})
// ---------------------------------------------------------------- (c) rollback over every starting shape (decision 289)

/*
 * (c) A failed write or upload leaves the tree as it was; a successful one leaves the model's (passes 103 to 105
 * kept finding rollback bugs in shapes the random cases above never made: a dangling link, a write-only file, a path
 * near the limit). Its cases are not random: for each adapter, every starting shape it can hold × write or upload ×
 * every fault it can be given × the step of the upload the fault is at (first, middle, last), the full product;
 * randomness only picks a representative (a content, a name's length). The starting shapes: a regular file, an empty
 * file, a directory, an empty directory, a link to a file, a link to a directory, a dangling link, a link loop, a
 * read-only file, a write-only file, a read-only directory, a deep path, a long name, a multibyte name, a path
 * near the platform's limit and a file with a second hard link. The faults: a name the filesystem refuses (300 bytes), EACCES (a directory it may not
 * add to), EFBIG (a child process under `ulimit -f`, standing for ENOSPC: the write fails part way), WorkspaceMemory's
 * ENOSPC (just-bash's 1 GiB), and for `Workspace.files` a file under a file. After a failed operation the tree must be
 * identical to before (every entry's type, mode, content, link target, and a file's inode); after a successful one it
 * must equal the model (each written path's real target, links followed, holds its text; an existing file keeps its
 * mode; nothing else changes). Coverage is reported per shape; a declared shape never generated fails the file.
 * WorkspaceMemory and `Workspace.files` hold no links and no modes (just-bash fakes both: third-party), so their
 * shapes are the others; their trees are read through the adapter.
 */
const START_SHAPES = ["regular file", "empty file", "directory", "empty directory", "symlink to file", "symlink to directory", "dangling symlink",
  "symlink loop", "read-only file", "write-only file", "read-only directory", "deep path", "long name", "multibyte name", "near-limit total path", "hard-linked file"] as const
type StartShape = typeof START_SHAPES[number]
const RB_FAULTS = ["none", "refused name", "EACCES", "EFBIG", "ENOSPC", "file under a file"] as const
type RbFault = typeof RB_FAULTS[number]
type RbAdapter = "local" | "remote" | "memory" | "files"
const PLAIN_SHAPES: ReadonlyArray<StartShape> = ["regular file", "empty file", "directory", "empty directory", "deep path", "long name", "multibyte name", "near-limit total path"]
const RB: Record<RbAdapter, { readonly shapes: ReadonlyArray<StartShape>; readonly faults: ReadonlyArray<RbFault> }> = {
  local: { shapes: START_SHAPES, faults: ["none", "refused name", "EACCES", "EFBIG"] },
  remote: { shapes: START_SHAPES, faults: ["none", "refused name", "EACCES", "EFBIG"] },
  memory: { shapes: PLAIN_SHAPES, faults: ["none", "ENOSPC"] },
  files: { shapes: ["regular file", "empty file", "deep path", "long name", "multibyte name", "near-limit total path"], faults: ["none", "file under a file"] }
}
interface RbCase { readonly adapter: RbAdapter; readonly shape: StartShape; readonly op: "write" | "upload"; readonly fault: RbFault; readonly step: "first" | "middle" | "last" }
/** One entry of a tree, as compared. */
interface Ent { readonly type: "f" | "d" | "l"; readonly mode?: number; readonly ino?: number; readonly content?: string; readonly target?: string }
type Snap = Map<string, Ent>
const BIG = 200_000
const FSIZE_KB = 64

/** A directory's whole tree: type, mode, inode and content (a file not readable read through a moment's u+r), link targets. */
const snapFs = (dir: string): Snap => {
  const m: Snap = new Map()
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const k = rel === "" ? name : `${rel}/${name}`, full = join(dir, k)
      const s = lstatSync(full)
      if (s.isSymbolicLink()) m.set(k, { type: "l", target: readlinkSync(full) })
      else if (s.isDirectory()) { m.set(k, { type: "d", mode: s.mode & 0o7777 }); walk(k) }
      else {
        const mode = s.mode & 0o7777
        if (!(mode & 0o400)) chmodSync(full, mode | 0o400)
        const content = readFileSync(full, "utf8")
        if (!(mode & 0o400)) chmodSync(full, mode)
        m.set(k, { type: "f", mode, ino: s.ino, content: content.length > 64 ? `${content.slice(0, 16)}...(${content.length})` : content })
      }
    }
  }
  walk("")
  return m
}
/** Where a path really leads in a tree (links followed, `..` resolved), or undefined (a loop, or out of the tree). */
const realKey = (t: Snap, path: string): string | undefined => {
  let parts = path.split("/").filter((p) => p !== "" && p !== ".")
  const out: Array<string> = []
  for (let hops = 0; parts.length > 0;) {
    const seg = parts.shift()!
    if (seg === "..") { if (out.pop() === undefined) return undefined; continue }
    const e = t.get([...out, seg].join("/"))
    if (e?.type === "l") {
      if (++hops > 40 || e.target!.startsWith("/")) return undefined
      parts = [...e.target!.split("/").filter((p) => p !== "" && p !== "."), ...parts]
      continue
    }
    out.push(seg)
  }
  return out.join("/")
}
/** The model after these writes succeed: each real target holds its text (its directories made), the rest unchanged. */
const modelAfter = (before: Snap, writes: ReadonlyArray<readonly [string, string]>): { readonly tree: Snap; readonly written: Set<string> } => {
  const t: Snap = new Map(before)
  const written = new Set<string>()
  for (const [p, content] of writes) {
    const k = realKey(t, p)
    if (k === undefined) continue
    const ps = k.split("/")
    for (let i = 1; i < ps.length; i++) { const d = ps.slice(0, i).join("/"); if (!t.has(d)) { t.set(d, { type: "d" }); written.add(d) } }
    const old = t.get(k)
    t.set(k, { type: "f", ...(old?.mode !== undefined ? { mode: old.mode } : {}), content: content.length > 64 ? `${content.slice(0, 16)}...(${content.length})` : content })
    written.add(k)
  }
  return { tree: t, written }
}
const showEnt = (e: Ent | undefined) => e === undefined ? "missing" : `${e.type}${e.mode !== undefined ? ` ${e.mode.toString(8)}` : ""}${e.ino !== undefined ? ` ino ${e.ino}` : ""}${e.content !== undefined ? ` ${JSON.stringify(e.content)}` : ""}${e.target !== undefined ? ` -> ${e.target}` : ""}`
/** The first difference between two trees (`loose`: written entries compare by type and content only, new ones' modes ignored). */
const treeDiff = (got: Snap, want: Snap, written?: Set<string>): string | undefined => {
  for (const k of [...new Set([...got.keys(), ...want.keys()])].sort()) {
    const g = got.get(k), w = want.get(k)
    if (g === undefined || w === undefined) return `${JSON.stringify(k)}: ${showEnt(g)}, expected ${showEnt(w)}`
    const loose = written?.has(k) ?? false
    const same = g.type === w.type && g.content === w.content && g.target === w.target && (w.mode === undefined || g.mode === w.mode) && (loose || w.ino === undefined || g.ino === w.ino)
    if (!same) return `${JSON.stringify(k)}: ${showEnt(g)}, expected ${showEnt(w)}`
  }
  return undefined
}

/** The starting tree for a shape, planted in `dir` (fs adapters) or as a list of files and directories (the others):
 *  the path an operation writes, and its text; `keep.txt` always, `rofault/` (read-only) for EACCES. */
interface Plan { readonly target: string; readonly files: ReadonlyArray<readonly [string, string]>; readonly dirs: ReadonlyArray<string> }
const planOf = (shape: StartShape, r: () => number, rootLen: number): Plan & { readonly fs: (dir: string) => void } => {
  const content = pick(r, ["old", "", "x\ny", "日本語"].filter((c) => c !== "" || shape === "empty file"))
  const base: Array<readonly [string, string]> = [["keep.txt", "keep"]]
  const simple = (target: string, files: ReadonlyArray<readonly [string, string]>, dirs: ReadonlyArray<string> = [], extra: (dir: string) => void = () => {}) => ({
    target, files: [...base, ...files], dirs,
    fs: (dir: string) => { for (const d of dirs) mkdirSync(join(dir, d), { recursive: true }); for (const [p, c] of [...base, ...files]) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c) } extra(dir) }
  })
  switch (shape) {
    case "regular file": return simple("t", [["t", content || "old"]])
    case "empty file": return simple("t", [["t", ""]])
    case "directory": return simple("t/new.txt", [["t/inner.txt", content]], ["t"])
    case "empty directory": return simple("t/new.txt", [], ["t"])
    case "symlink to file": return simple("lt", [["t", content]], [], (d) => symlinkSync("t", join(d, "lt")))
    case "symlink to directory": return simple("ld/new.txt", [["d/inner.txt", content]], ["d"], (d) => symlinkSync("d", join(d, "ld")))
    case "dangling symlink": return simple("dl", [], [], (d) => symlinkSync(pick(r, ["nowhere/x.txt", "gone.txt"]), join(d, "dl")))
    case "symlink loop": return simple("l1", [], [], (d) => { symlinkSync("l2", join(d, "l1")); symlinkSync("l1", join(d, "l2")) })
    case "read-only file": return simple("t", [["t", content]], [], (d) => chmodSync(join(d, "t"), 0o444))
    case "write-only file": return simple("t", [["t", content || "old"]], [], (d) => chmodSync(join(d, "t"), 0o200))
    case "read-only directory": return simple("rd/f", [["rd/f", content || "old"]], ["rd"], (d) => chmodSync(join(d, "rd"), 0o555))
    case "deep path": { const deep = Array.from({ length: 6 + Math.floor(r() * 4) }, (_, i) => `l${i}`).join("/"); return simple(`${deep}/x/y/new.txt`, [[`${deep}/t`, content]]) }
    case "long name": { const n = pick(r, [200, 240, 255]); return simple("N".repeat(n), [["N".repeat(n), content || "old"]]) }
    case "multibyte name": { const n = pick(r, ["日本語.txt", "é-ü-ß", "🙂🙂", "ẞ́x"]); return simple(n, [[n, content || "old"]]) }
    case "hard-linked file": return simple("t", [["t", content || "old"]], [], (d) => linkSync(join(d, "t"), join(d, "t2")))
    case "near-limit total path": {
      // (the workspace's directory plus this path: 990 to 1020 bytes, past where a temporary file's name fits on macOS;
      // `rootLen` is the directory's real path's length: the kernel counts a path's length after its symbolic links are
      // followed, and under /tmp, a link to /private/tmp, a path of 1,017 bytes is 1,025 and cannot even be planted
      // (ENAMETOOLONG; the file stopped there, under code/test-all.mjs's /tmp folders, 2026-12-15))
      const total = pick(r, [990, 1005, 1020]) - rootLen - 2
      const segs: Array<string> = []
      let left = total - 2
      while (left > 0) { const n = Math.min(200, left); segs.push("P".repeat(n)); left -= n + 1 }
      const p = `${segs.join("/")}/t`
      return simple(p, [[p, content || "old"]])
    }
  }
}
/** The operation: its writes (path, text), the entry the fault is in, and its form. */
interface Opn { readonly op: "write" | "upload"; readonly entries: ReadonlyArray<readonly [string, string]> }
const opOf = (c: RbCase, plan: Plan, memoryBig: string): Opn => {
  const L = "L".repeat(300)
  const faulty = (): ReadonlyArray<readonly [string, string]> => {
    const near = dirname(plan.target) === "." ? "zz" : `${dirname(plan.target)}/zz`
    switch (c.fault) {
      case "none": return [["f-none.txt", "plain"]]
      case "refused name": return [[`${near}/${L}`, "x"]]
      case "EACCES": return [["rofault/new.txt", "x"]]
      case "EFBIG": return [["big.bin", "B".repeat(BIG)]]
      case "ENOSPC": return [["fill1", memoryBig], ["fill2", memoryBig], ["fill3", memoryBig], ["full.bin", memoryBig]]
      case "file under a file": return [["keep.txt/under", "x"]]
    }
  }
  if (c.op === "write") {
    // a write's fault is in the write itself: the target written big (EFBIG), or the faulty path
    if (c.fault === "none") return { op: "write", entries: [[plan.target, "new"]] }
    if (c.fault === "EFBIG") return { op: "write", entries: [[plan.target, "B".repeat(BIG)]] }
    return { op: "write", entries: [faulty()[0]!] }
  }
  const own: Array<readonly [string, string]> = [[plan.target, "new"], ["keep.txt", "keep2"], ["fresh/dir/new.txt", "fresh"]]
  const at = c.step === "first" ? 0 : c.step === "middle" ? 1 : own.length
  return { op: "upload", entries: [...own.slice(0, at), ...faulty(), ...own.slice(at)] }
}
const rbScratch = join(root, "rollback")
mkdirSync(rbScratch, { recursive: true })
const rbRoot = (a: "local" | "remote") => join(rbScratch, a)
/** The read-only directories the cases make (their starting shapes' and the EACCES fault's) made writable again. */
const writable = (d: string): void => {
  try { if (!lstatSync(d).isDirectory()) return; chmodSync(d, 0o755) } catch { return }
  for (const n of readdirSync(d)) writable(join(d, n))
}
/** The Sandbox functions over an adapter (local, remote over local, memory), as Layers. */
const rbLayer = (a: "local" | "remote" | "memory", at: string): Layer.Layer<never> => (a === "memory" ? WorkspaceMemory.layer : a === "local" ? WorkspaceLocal.layer(at)
  : Layer.unwrap(Effect.map(Effect.provide(WorkspaceRemote.handler, WorkspaceLocal.layer(at)),
    (handle) => WorkspaceRemote.layer("http://box.test", { fetch: (input, init) => handle(new Request(input as string, init)) })))) as unknown as Layer.Layer<never>
type Fns = { readonly upload: (a: unknown) => Effect.Effect<unknown, unknown>; readonly write: (a: unknown) => Effect.Effect<unknown, unknown>; readonly read: (a: unknown) => Effect.Effect<unknown, unknown>; readonly list: (a: unknown) => Effect.Effect<unknown, unknown>; readonly exec: (a: unknown) => Effect.Effect<unknown, unknown> }
// (the Sandbox functions' calls, each run in the context this is got in, where they are: decision 340)
const fnsOf = Effect.gen(function* () {
  const ctx = yield* Effect.context<never>()
  return Object.fromEntries((["upload", "write", "read", "list", "exec"] as const).map((op) => [op, (a: unknown) =>
    Effect.provide((Fn.client(Workspace.Sandbox[op] as never) as unknown as (a: unknown) => Effect.Effect<unknown, unknown, any>)(a), ctx)])) as unknown as Fns
})
const runOp = (fns: Fns, workspace: string, o: Opn): Effect.Effect<boolean> => Effect.map(Effect.exit(Effect.timeout(o.op === "write"
  ? fns.write({ workspace, path: o.entries[0]![0], content: o.entries[0]![1] })
  : fns.upload({ workspace, files: Object.fromEntries(o.entries) }), "20 seconds")), Exit.isSuccess)
/** The child process of an EFBIG case: the operation under `ulimit -f`, on a fresh Layer of its adapter. */
const rollbackChild = process.env.SHEM_WS_FAULT_CHILD
const runRollbackChild = (job: string) => {
  const { adapter, at, workspace, o } = JSON.parse(job) as { adapter: "local" | "remote"; at: string; workspace: string; o: Opn }
  // (stdout is this child's answer: the defect the write past the limit is (logged, its call interrupted, decision
  // 636) is logged nowhere, its Layer built without loggers)
  Effect.runPromise(Effect.provide(Effect.gen(function* () { process.stdout.write(JSON.stringify({ ok: yield* runOp(yield* fnsOf, workspace, o) })) }), rbLayer(adapter, at).pipe(Layer.provide(Logger.layer([])))) as Effect.Effect<void>)
    .then(() => process.exit(0), (e) => { console.error(e); process.exit(2) })
}
const inChild = (adapter: "local" | "remote", at: string, workspace: string, o: Opn): boolean | string => {
  const self = fileURLToPath(import.meta.url)
  const r = spawnSync("sh", ["-c", `ulimit -f ${FSIZE_KB}; exec "${process.execPath}" "${self}"`], { env: { ...process.env, SHEM_WS_FAULT_CHILD: JSON.stringify({ adapter, at, workspace, o }) }, encoding: "utf8" })
  try { return (JSON.parse(r.stdout) as { ok: boolean }).ok } catch { return `the child failed: ${r.status} ${r.stderr.slice(0, 300)}` }
}
/** A tree read through the Sandbox functions (memory): files and directories, no modes or links. */
const snapVia = (fns: Fns, workspace: string): Effect.Effect<Snap> => Effect.gen(function* () {
  const m: Snap = new Map()
  const walk = (dir: string): Effect.Effect<void> => Effect.gen(function* () {
    const names = (yield* Effect.orDie(fns.list({ workspace, path: dir === "" ? "/" : dir }))) as ReadonlyArray<string>
    for (const name of names) {
      const k = dir === "" ? name : `${dir}/${name}`
      const f = yield* Effect.exit(fns.read({ workspace, path: k }))
      if (Exit.isSuccess(f)) { const c = f.value as string; m.set(k, { type: "f", content: c.length > 64 ? `${c.slice(0, 16)}...(${c.length})` : c }) }
      else { m.set(k, { type: "d" }); yield* walk(k) }
    }
  })
  yield* walk("")
  return m
})
let rbCount = 0
const rbStats = { cases: 0, failed: 0, succeeded: 0 }
/** One case: the tree after the operation against the one before (failed) or the model (succeeded). */
const rollbackCase = (c: RbCase, fns: Fns, r: () => number): Effect.Effect<string | undefined> => Effect.gen(function* () {
  rbStats.cases++
  const workspace = `rb${++rbCount}-${c.adapter}`
  if (c.adapter === "files") {
    // Workspace.files: the actor's state, read back through it
    const plan = planOf(c.shape, r, 0), o = opOf(c, plan, "")
    return yield* Effect.provide(Effect.gen(function* () {
      const ws = (yield* Actor.create(Workspace.Workspace)({ name: workspace })) as unknown as WsClient
      yield* Effect.orDie(ws.upload!({ files: Object.fromEntries(plan.files) }))
      const snapWs = (): Effect.Effect<Snap> => snapVia({ list: (a: any) => ws.list!({ path: a.path }), read: (a: any) => ws.read!({ path: a.path }) } as unknown as Fns, workspace)
      const before = yield* snapWs()
      const ok = Exit.isSuccess(yield* Effect.exit(o.op === "write" ? ws.write!({ path: o.entries[0]![0], content: o.entries[0]![1] }) : ws.upload!({ files: Object.fromEntries(o.entries) })))
      const after = yield* snapWs()
      if (ok) rbStats.succeeded++; else rbStats.failed++
      const m = modelAfter(before, o.entries)
      return ok ? treeDiff(after, m.tree, m.written) : treeDiff(after, before)
    }), envs.get("files")!) as Effect.Effect<string | undefined>
  }
  if (c.adapter === "memory") {
    const plan = planOf(c.shape, r, 0)
    const o = opOf(c, plan, c.fault === "ENOSPC" ? "M".repeat(300_000_000) : "")
    if (plan.dirs.length > 0) yield* Effect.orDie(fns.exec({ workspace, command: `mkdir -p ${plan.dirs.map((d) => quote(`./${d}`)).join(" ")}` }))
    yield* Effect.orDie(fns.upload({ workspace, files: Object.fromEntries(plan.files) }))
    const before = yield* snapVia(fns, workspace)
    const ok = yield* runOp(fns, workspace, o)
    const after = yield* snapVia(fns, workspace)
    if (ok) rbStats.succeeded++; else rbStats.failed++
    const m = modelAfter(before, o.entries)
    return ok ? treeDiff(after, m.tree, m.written) : treeDiff(after, before)
  }
  const at = rbRoot(c.adapter)
  const dir = join(at, derive(workspace))
  mkdirSync(dir, { recursive: true })
  const plan = planOf(c.shape, r, realpathSync(dir).length)
  plan.fs(dir)
  if (c.fault === "EACCES") { mkdirSync(join(dir, "rofault")); chmodSync(join(dir, "rofault"), 0o555) }
  const o = opOf(c, plan, "")
  const before = snapFs(dir)
  const ok = c.fault === "EFBIG" ? inChild(c.adapter, at, workspace, o) : yield* runOp(fns, workspace, o)
  if (typeof ok === "string") return ok
  const after = snapFs(dir)
  if (ok) rbStats.succeeded++; else rbStats.failed++
  const m = modelAfter(before, o.entries)
  const why = ok ? treeDiff(after, m.tree, m.written) : treeDiff(after, before)
  return why === undefined ? undefined : `${ok ? "succeeded, but the tree is not the model's" : "failed, and the tree is not as it was"}: ${why}`
})
/** Known causes, by case (none: ADV106-4 and ADV106-5, which (c) found, are fixed, and every failure fails the file). */
const RB_KNOWN: ReadonlyArray<{ readonly bucket: string; readonly note: string; readonly matches: (c: RbCase, why: string) => boolean }> = []
// (in a finalizer: a case that fails, or dies, still leaves every directory writable, so the scratch folder can be
// deleted; it once stopped part way under load and left 0555 directories its runner could not delete, 2026-12-15)
const rollbackSuite = Effect.ensuring(Effect.gen(function* () {
  const started = Date.now()
  const r = rng(seedOf(`${process.env.SHEM_PROPERTY_SEED ?? "shem"}:rollback`))
  const failures = new Map<string, Array<string>>()
  const coverages: Array<Coverage> = []
  for (const adapter of ["local", "remote", "memory", "files"] as const) {
    const a = RB[adapter]
    const dims = [dimension("start", a.shapes), dimension("op", ["write", "upload"] as const), dimension("fault", a.faults), dimension("step", ["first", "middle", "last"] as const)]
    const coverage = new Coverage(`rollback on ${adapter}`, dims)
    coverages.push(coverage)
    // (a write has no steps: its rows are those of the first step; an upload's, every step)
    const rows = combinations(dims, 1000).filter((row) => row["op"] === "upload" || row["step"] === "first")
    const run = (body: (fns: Fns) => Effect.Effect<void>) => adapter === "files" ? body(undefined as never)
      : Effect.scoped(Effect.gen(function* () { const ctx = yield* Layer.build(rbLayer(adapter, adapter === "memory" ? "" : rbRoot(adapter))); yield* body(yield* Effect.provide(fnsOf, ctx)) }))
    yield* run((fns) => Effect.gen(function* () {
      for (const row of rows) {
        coverage.saw(row.op === "write" ? { start: row["start"]!, op: "write", fault: row["fault"]! } : row)
        const c: RbCase = { adapter, shape: row["start"] as StartShape, op: row["op"] as "write" | "upload", fault: row["fault"] as RbFault, step: row["step"] as RbCase["step"] }
        const why = yield* quiet(rollbackCase(c, fns, r))
        if (why === undefined) continue
        const b = RB_KNOWN.find((k) => k.matches(c, why))?.bucket ?? ""
        failures.set(b, [...(failures.get(b) ?? []), `${adapter}, ${c.shape}, ${c.op}${c.op === "upload" ? ` (fault at the ${c.step} step)` : ""}, fault ${c.fault}: ${why}`])
      }
    }))
  }
  const name = "(c) rollback: on WorkspaceLocal, WorkspaceRemote, WorkspaceMemory and Workspace.files, from every starting shape, a write or upload failing at each step leaves the tree as it was; one that succeeds leaves the model's"
  // (a known cause's line is marked TODO, as common.ts's `property` marks it: its failing regression is adversarial106's)
  const line = (label: string, fs: ReadonlyArray<string> | undefined, note?: string) => {
    if (fs === undefined || fs.length === 0) { console.log(`ok - ${label}${note ? " # TODO known, not met in these runs (once fixed, remove the mark)" : ""}`); return }
    if (!note) markFailed()
    console.log(`not ok - ${label}${note ? ` # TODO known: ${note}` : ""}\n  ${fs.length} case(s) fail; the first ${Math.min(4, fs.length)}:\n  ${fs.slice(0, 4).join("\n  ")}`)
  }
  line(name, failures.get(""))
  for (const k of RB_KNOWN) line(`${name} [${k.bucket}]`, failures.get(k.bucket), k.note)
  for (const cv of coverages) cv.report()
  console.log(`# rollback: ${rbStats.cases} cases (${rbStats.failed} failed operations, ${rbStats.succeeded} succeeded); ran in ${Date.now() - started} ms`)
}), Effect.sync(() => writable(rbScratch)))

// ---------------------------------------------------------------- running both

const one = process.env.SHEM_WORKSPACE_CASE
const program = Effect.gen(function* () {
  for (const a of ADAPTERS) envs.set(a, yield* Layer.build(envOf(a)))
  if (one !== undefined) {
    const c = JSON.parse(one) as Case
    console.log(showCase(c))
    console.log(`# the model: ${show(expected(c, "fs"))}`)
    for (const a of ADAPTERS) console.log(`# ${a}: ${show(yield* runOf(c, a))}`)
    console.log(`check: ${show(yield* check(c))}`)
    return
  }
  // (`SHEM_WORKSPACE_ONLY=rollback`: (c) alone; `=commands`: (d) alone)
  const only = process.env.SHEM_WORKSPACE_ONLY
  if (only === undefined) yield* property("(a, b) WorkspaceMemory, WorkspaceLocal, Workspace.files and WorkspaceRemote: each operation's outcome, and the tree after, are the model's", cases, check, options)
  if (only === undefined || only === "commands") yield* commandsSuite
  if (only !== "rollback") console.log(`# ${stats.cases} cases, ${stats.ops} operations (${stats.refused} refused, ${stats.uploadsRefused} of them uploads; ${stats.execs} commands, ${stats.together} concurrent groups, ${stats.killed} interrupted commands; ${stats.awkward} with awkward paths); ran in ${Date.now() - started} ms`)
  if (only === undefined || only === "rollback") yield* rollbackSuite
})
if (rollbackChild !== undefined) runRollbackChild(rollbackChild)
else finish(Effect.scoped(program) as Effect.Effect<void>)
