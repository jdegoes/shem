// The exit-output gate (ticket 303): no code under code/ judges a child process's output once the child has
// exited. Node emits a child's `exit` when the process ends, and its `close` only once its stdout and stderr have been
// read to their end: output still in the pipe at `exit` is lost to a parent that judges it then. Cluster's
// test/output-gate.ts lost the hang guard's line, printed last, so its mutant batch's control was a harness error (run
// s143j, 2026-12-28, ticket 143).
//
// The rule, read from the sources: in a file that reads a child's output (a `data` listener on its stdout or stderr,
// a `pipe` of either, a readline over either, or a `for await` over either), every `exit` listener on anything but
// `process` (`.on("exit"`, `.once("exit"`, `once(<child>, "exit")`) is refused, unless ALLOWED names it, by a fragment
// of its line found in its file as often as it says (once, unless `count`), with the reason no output is judged there (it only waits for the process to be
// gone, or its output goes to a file, or the child it waits for is not the one whose output is read). An ALLOWED
// fragment not found once is refused too: the code changed under it.
//
//   node test/exit-output-gate.mjs             the check over code/'s packages
//   node test/exit-output-gate.mjs --mutants   also each mutant, in a copy of the sources in memory, refused:
//                                              - `exit-judged`: core's test/output-gate.ts reads its child's
//                                                output to its `exit` again, as before ticket 303;
//                                              - `allowed-stale`: an ALLOWED site's line changed, its fragment gone.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const CODE = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const PACKAGES = ["shem", "shem-cluster", "shem-cloudflare", "shem-golem"]
const SKIP = new Set(["node_modules", "dist", ".mut", ".golem", "golem-temp", "target"])

/** Each site allowed, by its file (from code/) and a fragment of its line, with why no output is judged at its exit. */
export const ALLOWED = {
  "shem/test/sqlite-store-shared.ts": [{ fragment: 'if (p.exitCode !== null) resume(Effect.void); else p.once("exit"', reason: "waits only for a lock holder to be gone; its output is read for `held` alone, never judged" }],
  "shem/src/shem/cli/versions.ts": [{ fragment: 'const exited = new Promise<number>((done) => child.on("exit"', reason: "`stop` and `crash` wait on it for the version to be gone; its failure before serving, which says its output, is judged on close" }],
  "shem/test/cli-init.ts": [{ fragment: 'server.once("exit", done)', reason: "judges serve's exit code; its stderr is only said with a failure" }],
  "shem-cloudflare/test/cli-init.mjs": [{ fragment: 'server.once("exit", done)', reason: "judges serve's exit code; its stderr is only said with a failure" }],
  "shem-cluster/test/gates-hang.ts": [{ fragment: 'runner.once("exit"', reason: "the runner's write is judged by its end alone; the output read is the holder's" }],
  "shem-cluster/test/group-commit.ts": [{ fragment: 'p.once("exit", () => resume(Effect.void)); p.kill', reason: "waits only for the process to be gone (after its kill, or its own end): no output of it is judged here" }, { fragment: 'other.once("exit"', reason: "waits only for the process to be gone (after its kill, or its own end): no output of it is judged here" }],
  "shem-cluster/test/lock-ops.ts": [{ fragment: 'p.once("exit", () => resume(Effect.void)); p.kill', reason: "waits only for the process to be gone (after its kill, or its own end): no output of it is judged here" }, { fragment: 'other.once("exit"', reason: "waits only for the process to be gone (after its kill, or its own end): no output of it is judged here" }],
  "shem-cluster/test/properties-group-commit.ts": [{ fragment: 'p.once("exit", () => resume(Effect.void)); p.stdin', reason: "waits only for the process to be gone (after its kill, or its own end): no output of it is judged here" }],
  "shem-cluster/test/sqlite-one-writer.ts": [{ fragment: 'p.once("exit", () => resume(Effect.void)); p.kill', reason: "waits only for the process to be gone (after its kill, or its own end): no output of it is judged here", count: 2 }],
  "shem-cluster/test/store-busy.ts": [{ fragment: 'p.once("exit", () => resume(Effect.void)); p.kill', reason: "waits only for the process to be gone (after its kill, or its own end): no output of it is judged here" }, { fragment: 'other.once("exit"', reason: "waits only for the process to be gone (after its kill, or its own end): no output of it is judged here" }],
  "shem-golem/local.mjs": [{ fragment: 'server.once("exit", () => kill("SIGKILL"))', reason: "kills what the server left in its group at its end, so that its close comes; no output is judged there" }],
  "shem-golem/scripts/deploy-check.mjs": [{ fragment: 'c.once("exit", () => { killGroup(c.pid)', reason: "kills what a deploy left in its group at its end, so that its close comes; no output is judged there" }],
  "shem-golem/scripts/golem-server.mjs": [
    { fragment: 'const exited = (p) => new Promise((done) =>', reason: "waits only for the process to be gone (after its kill, or its own end): no output of it is judged here" },
    { fragment: 'if (!opts.watch) return void child.once("exit"', reason: "without --watch the command's output is inherited, never read" },
    { fragment: 'server.once("exit", (code, sig) => {', reason: "the server's output goes to its log file, read from the file" },
    { fragment: 'await new Promise((r) => old.once("exit", r))', reason: "waits only for the process to be gone (after its kill, or its own end): no output of it is judged here" }
  ]
}

const READS = [/\.(stdout|stderr)[!?]*\.(on|once)\(\s*"data"/, /\.(stdout|stderr)[!?]*\.pipe\(/, /createInterface\(\s*\{\s*input:\s*[\w.!?]+\.(stdout|stderr)/, /for await \(const \w+ of [\w.!?]+\.(stdout|stderr)/]
const EXIT = /(?:\b([\w$.!?\]\[]+?)\.(?:on|once|addListener)\(\s*"exit"|\bonce\(\s*([\w$.!?]+),\s*"exit"\))/g

/** The sources the gate reads: every .ts, .mjs and .js file of the packages but generated folders. */
const sources = () => {
  const got = new Map()
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name) || name.startsWith(".")) continue
      const p = join(dir, name), s = statSync(p)
      if (s.isDirectory()) walk(p)
      else if (/\.(ts|mjs|js)$/.test(name) && !name.endsWith(".d.ts")) got.set(relative(CODE, p), readFileSync(p, "utf8"))
    }
  }
  for (const p of PACKAGES) walk(join(CODE, p))
  return got
}

/** The gate's findings over the sources (path to text), each a line saying what is refused and where. */
export const findings = (files, allowed = ALLOWED) => {
  const out = []
  for (const [path, text] of files) {
    const marks = allowed[path] ?? []
    for (const m of marks) if (text.split(m.fragment).length !== (m.count ?? 1) + 1) out.push(`${path}: ALLOWED's fragment ${JSON.stringify(m.fragment)} is not found ${m.count ?? 1} time(s): the code changed under it`)
    if (!READS.some((r) => r.test(text))) continue
    text.split("\n").forEach((line, i) => {
      for (const x of line.matchAll(EXIT)) {
        const who = (x[1] ?? x[2] ?? "").replace(/[!?]/g, "")
        if (who === "process" || who.endsWith(".process")) continue
        if (marks.some((m) => line.includes(m.fragment))) continue
        out.push(`${path}:${i + 1}: an exit listener on ${who} in a file that reads a child's output: judge what it printed on "close", or say in ALLOWED why no output is judged here: ${line.trim().slice(0, 140)}`)
      }
    })
  }
  return out
}

let failed = false
const files = sources()
const found = findings(files)
if (found.length === 0) console.log(`ok - exit-output gate: no child's output judged at its exit, in ${files.size} files (${Object.values(ALLOWED).flat().length} exits allowed, each with its reason)`)
else { failed = true; for (const f of found) console.log(`not ok - exit-output gate: ${f}`) }

if (process.argv.includes("--mutants") && !failed) {
  const og = "shem/test/output-gate.ts"
  const mutate = (path, from, to) => {
    const t = files.get(path)
    if (t === undefined || t.split(from).length !== 2) { console.log(`not ok - exit-output gate: a mutant's edit is not found once in ${path} (the code changed): ${from}`); failed = true; return undefined }
    return new Map([...files, [path, t.replace(from, to)]])
  }
  const firstAllowed = Object.entries(ALLOWED).find(([, ms]) => ms.length > 0)
  const mutants = [
    { name: "exit-judged", files: mutate(og, 'child.once("close", (code) =>', 'child.once("exit", (code) =>'), expect: `${og}:` },
    ...(firstAllowed === undefined ? [] : [{ name: "allowed-stale", files: mutate(firstAllowed[0], firstAllowed[1][0].fragment, firstAllowed[1][0].fragment.replace(" ", "  ")), expect: "is not found " }])
  ]
  for (const m of mutants) {
    if (m.files === undefined) continue
    const got = findings(m.files)
    const hit = got.find((f) => f.includes(m.expect))
    if (hit !== undefined) console.log(`ok - exit-output gate: mutant ${m.name} caught: ${hit.slice(0, 160)}`)
    else { failed = true; console.log(`not ok - exit-output gate: mutant ${m.name} not caught (${got.length} findings)`) }
  }
}
process.exit(failed ? 1 : 0)
