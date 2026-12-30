// The console package's test runner (ticket 335, decision 930): `node test/run.mjs [--properties] [--planted]`.
// It takes the package's test lock (code/shem/test/lock.mjs), waiting while another run holds it, then runs the
// build and each tier of test/tiers.mjs in order, and stops at the first that fails, naming it. On SIGINT or SIGTERM
// it stops the tier running (its process and every descendant, by PID, never by name), releases the lock and exits.
//
// --planted: each tier on its planted file only, no build (test/integration/test-run.test.ts).
// $SHEM_CONSOLE_LOCK_DIR: the folder whose lock to take (default: this package), so a test's runs lock apart.
import { spawn, spawnSync } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { acquire, holder } from "../../shem/test/lock.mjs"
import { BUILD, PROPERTIES, TEST } from "./tiers.mjs"

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const properties = process.argv.includes("--properties"), planted = process.argv.includes("--planted")
const lockDir = process.env.SHEM_CONSOLE_LOCK_DIR ?? PACKAGE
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

// (the lock: wait while another run holds it, saying who once)
let release, waited = false
for (;;) {
  try { release = acquire(lockDir, "test", `${properties ? "properties" : "test"} of shem-console`); break } catch (e) {
    if (!/is locked/.test(e.message)) { console.error(`[run] ${e.message}`); process.exit(1) }
    if (!waited) { const h = holder(lockDir); say(`waiting for the test lock: pid ${h?.pid ?? "?"} holds it (${h?.what ?? h?.phase ?? "?"})`); waited = true }
    spawnSync("sleep", ["1"])
  }
}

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

const run = (tier, command) => new Promise((done) => {
  const started = Date.now()
  const child = spawn("/bin/sh", ["-c", command], { cwd: PACKAGE, stdio: "inherit", env: { ...process.env, PATH: `${join(PACKAGE, "node_modules", ".bin")}:${process.env.PATH}` } })
  running = { name: tier.name, child }
  say(`${tier.name}: started (pid ${child.pid})`)
  child.on("exit", (code, signal) => {
    running = undefined
    done({ code: code ?? (signal === null ? 1 : signal), seconds: Math.round((Date.now() - started) / 1000) })
  })
})

const tiers = properties ? PROPERTIES : TEST
for (const tier of [...(planted ? [] : [BUILD]), ...tiers]) {
  const { code, seconds } = await run(tier, planted && tier.planted !== undefined ? `${tier.command} ${tier.planted}` : tier.command)
  // (stopped by a signal: the handler releases the lock and exits, once the tier's processes are gone)
  if (stopping) await new Promise(() => {})
  if (code !== 0) {
    say(`stopped at the ${tier.name} tier: it failed (${code}) after ${seconds} s`)
    release()
    process.exit(1)
  }
  say(`${tier.name}: passed in ${seconds} s`)
}
say(`every tier passed: ${tiers.map((t) => t.name).join(", ")}`)
release()
