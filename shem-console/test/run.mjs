// The console package's test runner (ticket 335, decision 930): `node test/run.mjs [--properties] [--planted]`.
// It takes the package's test lock (code/shem/test/lock.mjs), waiting while another run holds it, then runs the
// build and each tier of test/tiers.mjs in order, and stops at the first that fails, naming it. On SIGINT or SIGTERM
// it stops the tier running (its process and every descendant, by PID, never by name), releases the lock and exits.
//
// --planted: each tier on its planted file only, no build (test/integration/test-run.test.ts).
// --repeat <tier> <n> [--logs <dir>]: a repeat batch, one tier n times after the build (below).
// --tiers <names>: only the named tiers, a comma-separated list (ticket 510); with --changed, those of them it reaches.
// --changed <base>: only the tiers and test files the branch's own change reaches, from its merge base with <base>
// (tickets 437 and 471, test/changed.mjs), chosen again once the lock is held if the tree moved (decision 1240).
// The browser tiers' factor (ticket 591, test/calibrate.mjs): once the lock is held, before the build, one line per
// browser the run's tiers walk in, its factor and why; each browser tier runs with its `$SHEM_CONSOLE_FACTOR`.
// $SHEM_CONSOLE_LOCK_DIR: the folder whose lock to take (default: one for the whole machine, test/lock-dir.mjs, so
// runs from every worktree queue; ticket 446), so a test's runs lock apart.
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { acquire, holder } from "../../shem/test/lock.mjs"
import { calibrate, envOf } from "./calibrate.mjs"
import { changedSince, choose, chooseUnderLock, describeChoice, relatedInputs } from "./changed.mjs"
import { lockDir as lockDirOf } from "./lock-dir.mjs"
import { dequeue, enqueue, headOf } from "./lock-queue.mjs"
import { relatedFiles } from "./related.mjs"
import { BUILD, PROPERTIES, selectTiers, TEST } from "./tiers.mjs"

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const properties = process.argv.includes("--properties"), planted = process.argv.includes("--planted")
// (--tiers <names>, ticket 510: only the named tiers of the run, in their order, a comma-separated list; CI splits
//  npm run properties into jobs by it. A name that is no tier of the run exits 2 before the lock.)
const tiersAt = process.argv.indexOf("--tiers")
let all = properties ? PROPERTIES : TEST
if (tiersAt >= 0) {
  const spec = process.argv[tiersAt + 1]
  try {
    if (spec === undefined || spec.startsWith("--")) throw new Error(`--tiers <names>: name the tiers, of ${all.map((t) => `"${t.name}"`).join(", ")}`)
    all = selectTiers(all, spec)
  } catch (e) { console.error(`[run] ${e.message}`); process.exit(2) }
}
const lockDir = lockDirOf(PACKAGE)
const say = (line) => console.log(`[run] ${line}`)

/** Every descendant of `pid`, by the process table's parent links. */
const descendants = (pid) => {
  const r = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
  const children = new Map()
  for (const line of r.stdout.split("\n")) {
    const [p, pp] = line.trim().split(/\s+/).map(Number)
    if (Number.isInteger(p) && Number.isInteger(pp)) children.set(pp, [...(children.get(pp) ?? []), p])
  }
  const out = [], walk = (p) => { for (const c of children.get(p) ?? []) { out.push(c); walk(c) } }
  walk(pid)
  return out
}

// (the lock: wait while another run holds it, saying who once; first come, first served, ticket 449: the run joins
//  the lock's queue and asks only when it is the queue's head, so a chain that asks again goes to the back)
let release
const lock = () => {
  let waited = false
  const queued = enqueue(lockDir)
  process.on("exit", () => dequeue(lockDir, queued))
  for (;;) {
    if (headOf(lockDir) === queued) {
      try { release = acquire(lockDir, "test", `${properties ? "properties" : "test"} of shem-console`); dequeue(lockDir, queued); return } catch (e) {
        if (!/is locked/.test(e.message)) { console.error(`[run] ${e.message}`); process.exit(1) }
      }
    }
    if (!waited) { const h = holder(lockDir); say(`waiting for the test lock: pid ${h?.pid ?? "?"} holds it (${h?.what ?? h?.phase ?? "?"}), queued first come, first served`); waited = true }
    spawnSync("sleep", ["1"])
  }
}

// (--changed <base>, tickets 437 and 471: only the tiers and files the branch's own change reaches, test/changed.mjs's
//  choice, said before the run waits for the lock; none: it says so and exits 0, with no build and no lock. The
//  change is `git diff --name-only $(git merge-base <base> HEAD)`, the working tree with it, and the untracked files,
//  or, planted, `$SHEM_CONSOLE_CHANGED`'s paths from the repository's root. Decision 1240: once the run holds the
//  lock it compares HEAD and the tree's state with the choice's, and, moved, says so and chooses again, so the tiers
//  run what the tree they run on reaches)
const changedAt = process.argv.indexOf("--changed")
let choice
if (changedAt >= 0) {
  const base = process.argv[changedAt + 1]
  if (base === undefined || base.startsWith("--")) { console.error("[run] --changed <base>: name the commit to compare with"); process.exit(2) }
  const git = (args) => {
    const r = spawnSync("git", args, { cwd: PACKAGE, encoding: "utf8", maxBuffer: 1 << 30 })
    if (r.status !== 0) { console.error(`[run] git ${args.join(" ")}: ${r.stderr.trim()}`); process.exit(2) }
    return r.stdout.split("\n").filter((l) => l !== "")
  }
  const plantedChange = process.env.SHEM_CONSOLE_CHANGED
  /** HEAD, and a digest of the working tree's change from it and of the untracked files' names and contents. */
  const treeState = () => {
    if (plantedChange !== undefined) return { head: "planted", tree: plantedChange }
    const top = git(["rev-parse", "--show-toplevel"])[0]
    const untracked = git(["ls-files", "--others", "--exclude-standard", "--full-name", ":/"])
    const digest = createHash("sha256")
    for (const line of git(["diff", "HEAD", "--binary"])) digest.update(`${line}\n`)
    for (const f of untracked) digest.update(`${f}\n`)
    if (untracked.length > 0) for (const h of git(["hash-object", "--", ...untracked.map((f) => join(top, f))])) digest.update(`${h}\n`)
    return { head: git(["rev-parse", "HEAD"])[0], tree: digest.digest("hex") }
  }
  const pick = async () => {
    const { mergeBase, files: changed } = plantedChange !== undefined
      ? { mergeBase: undefined, files: plantedChange.split(/[\n,]/).map((p) => p.trim()).filter((p) => p !== "") }
      : changedSince(git, base)
    // (the projects' files as the tiers' config gives them: the full budgets add the timing walks)
    if (properties) process.env.SHEM_CONSOLE_FULL = "1"
    const related = await relatedFiles(PACKAGE, relatedInputs(changed).filter((f) => existsSync(join(PACKAGE, f))))
    if (properties) delete process.env.SHEM_CONSOLE_FULL
    const chosen = choose({ changed, related, tiers: all })
    say(`changed since ${base}${mergeBase === undefined ? "" : ` (merge base ${mergeBase.slice(0, 9)})`}: ${changed.length} file${changed.length === 1 ? "" : "s"}`)
    for (const line of describeChoice(chosen)) say(line)
    return chosen
  }
  choice = await chooseUnderLock({ state: treeState, pick, lock, say })
  if (choice.mode === "none") { say("no tier to run"); release?.(); process.exit(0) }
} else lock()

let running, stopping = false
const stop = (signal) => {
  if (stopping) return
  stopping = true
  say(`${signal}: stopping${running === undefined ? "" : ` the ${running.name} tier`}`)
  if (running !== undefined) {
    const tree = [running.child.pid, ...descendants(running.child.pid)]
    for (const pid of tree.reverse()) try { process.kill(pid, "SIGTERM") } catch { /* (gone) */ }
    setTimeout(() => { for (const pid of tree) try { process.kill(pid, "SIGKILL") } catch { /* (gone) */ } }, 3000).unref()
  }
  setTimeout(() => { release(); process.exit(signal === "SIGINT" ? 130 : 143) }, running === undefined ? 0 : 3200)
}
process.on("SIGINT", () => stop("SIGINT"))
process.on("SIGTERM", () => stop("SIGTERM"))

// (ticket 591: each browser's factor, calibrated once a run, before the build, and said; a benchmark that fails stops
//  the run, as a tier would)
const factors = new Map()
const calibrateFor = async (tiers) => {
  for (const browser of new Set(tiers.map((t) => t.browser).filter((b) => b !== undefined))) {
    if (factors.has(browser)) continue
    try {
      const { factor, line } = await calibrate(browser)
      factors.set(browser, factor)
      say(line)
    } catch (e) { say(`the ${browser} benchmark failed: ${e.message}`); release(); process.exit(1) }
  }
}

const run = (tier, command) => new Promise((done) => {
  const started = Date.now()
  const factor = tier.browser === undefined ? {} : envOf(factors.get(tier.browser) ?? 1)
  const child = spawn("/bin/sh", ["-c", command], { cwd: PACKAGE, stdio: "inherit", env: { ...process.env, ...factor, PATH: `${join(PACKAGE, "node_modules", ".bin")}:${process.env.PATH}` } })
  running = { name: tier.name, child }
  say(`${tier.name}: started (pid ${child.pid})`)
  child.on("exit", (code, signal) => {
    running = undefined
    done({ code: code ?? (signal === null ? 1 : signal), seconds: Math.round((Date.now() - started) / 1000) })
  })
})

// (--repeat <tier> <n> [--logs <dir>]: a repeat batch under the lock, ticket 221: the build, then that tier n times
//  in a row, every run to the end whatever the last did, each run's output kept in <dir>/run-<i>.log; it says how
//  many passed and which logs failed, and exits 0 only when all did)
const repeatAt = process.argv.indexOf("--repeat")
if (repeatAt >= 0) {
  const name = process.argv[repeatAt + 1], n = Number(process.argv[repeatAt + 2])
  const tier = [...TEST, ...PROPERTIES].find((t) => t.name === name)
  if (tier === undefined || !Number.isInteger(n) || n < 1) { console.error(`[run] --repeat <tier> <n>: no tier "${name}", or ${process.argv[repeatAt + 2]} is no count`); release(); process.exit(2) }
  const logsAt = process.argv.indexOf("--logs")
  const logs = logsAt >= 0 ? resolve(process.argv[logsAt + 1]) : mkdtempSync(join(tmpdir(), "shem-console-repeat-"))
  mkdirSync(logs, { recursive: true })
  await calibrateFor([tier])
  const built = await run(BUILD, BUILD.command)
  if (stopping) await new Promise(() => {})
  if (built.code !== 0) { say(`the build failed (${built.code})`); release(); process.exit(1) }
  say(`build: passed in ${built.seconds} s`)
  const failed = []
  for (let i = 1; i <= n; i++) {
    const log = join(logs, `run-${i}.log`)
    const { code, seconds } = await run(tier, `${tier.command} > '${log}' 2>&1`)
    if (stopping) await new Promise(() => {})
    say(`${tier.name} ${i} of ${n}: ${code === 0 ? "passed" : `failed (${code})`} in ${seconds} s, ${log}`)
    if (code !== 0) failed.push(log)
  }
  say(`repeat: ${n - failed.length} of ${n} passed${failed.length === 0 ? "" : `; failed: ${failed.join(", ")}`}`)
  release()
  process.exit(failed.length === 0 ? 0 : 1)
}

// (with --changed, the tiers chosen, each on its files; planted, each chosen tier on its planted file)
const tiers = choice === undefined ? all : choice.run.map((r) => ({ ...all.find((t) => t.name === r.name), chosen: r.command }))
await calibrateFor(tiers)
for (const tier of [...(planted ? [] : [BUILD]), ...tiers]) {
  const { code, seconds } = await run(tier, planted && tier.planted !== undefined ? `${tier.command} ${tier.planted}` : tier.chosen ?? tier.command)
  // (stopped by a signal: the handler releases the lock and exits, once the tier's processes are gone)
  if (stopping) await new Promise(() => {})
  if (code !== 0) {
    say(`stopped at the ${tier.name} tier: it failed (${code}) after ${seconds} s`)
    release()
    process.exit(1)
  }
  say(`${tier.name}: passed in ${seconds} s`)
}
say(`${choice === undefined || choice.mode === "everything" ? "every tier" : "every tier chosen"} passed: ${tiers.map((t) => t.name).join(", ")}`)
release()
