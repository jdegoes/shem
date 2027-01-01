// Ticket 335, integration: the tier runner (test/run.mjs) on the real tiers' commands, each on its planted file
// (`--planted`). A planted failure in each tier in turn stops the run at that tier and names it, no later tier
// started; a run holds the test lock and a second run waits for it; and a run stopped mid-tier leaves no process it
// started (its PIDs and descendants checked). Each run locks a folder of its own ($SHEM_CONSOLE_LOCK_DIR), apart from
// the package's lock that the run of this file holds.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { descendants, PACKAGE } from "../fixture/shem-dev.ts"
// @ts-expect-error (a plain .mjs module, no types)
import { TEST } from "../tiers.mjs"

const NAMES = (TEST as Array<{ name: string }>).map((t) => t.name)
let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "shem-console-run-")) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const env = (more: Record<string, string>) => {
  const { SHEM_TEST_LOCKS: _, SHEM_CONSOLE_PLANT: _p, SHEM_CONSOLE_PLANT_HANG: _h, ...rest } = process.env
  return { ...rest, SHEM_CONSOLE_LOCK_DIR: dir, ...more }
}
const runner = (more: Record<string, string> = {}) =>
  spawn(process.execPath, [join(PACKAGE, "test", "run.mjs"), "--planted"], { cwd: PACKAGE, env: env(more) })
const collect = (child: ChildProcess) => {
  let out = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { out += b })
  const exited = new Promise<number | null>((go) => child.on("exit", (code) => go(code)))
  return { out: () => out, exited }
}
const lines = (out: string) => out.split("\n").filter((l) => l.startsWith("[run] "))

describe("the tier runner", () => {
  for (const tier of NAMES)
    it(`a planted failure in the ${tier} tier stops the run there and names it`, async () => {
      const run = collect(runner({ SHEM_CONSOLE_PLANT: tier }))
      assert.strictEqual(await run.exited, 1, run.out())
      const said = lines(run.out())
      assert.match(said.at(-1)!, new RegExp(`^\\[run\\] stopped at the ${tier} tier: it failed`), run.out())
      const before = NAMES.slice(0, NAMES.indexOf(tier)), after = NAMES.slice(NAMES.indexOf(tier) + 1)
      for (const t of before) assert.isTrue(said.some((l) => l.startsWith(`[run] ${t}: passed in`)), `${t} ran and passed`)
      for (const t of after) assert.isFalse(said.some((l) => l.startsWith(`[run] ${t}:`)), `${t} never started`)
      assert.isFalse(existsSync(join(dir, ".test-lock")), "the lock is released")
    }, 180_000)

  it("with nothing planted, every tier passes", async () => {
    const run = collect(runner())
    assert.strictEqual(await run.exited, 0, run.out())
    assert.include(lines(run.out()), `[run] every tier passed: ${NAMES.join(", ")}`)
  }, 180_000)

  it("a run holds the test lock, and a second run waits for it", async () => {
    const pids = join(dir, "pids-wait")
    writeFileSync(pids, "")
    // (the first run hangs in its unit tier until stopped, holding the lock meanwhile)
    const first = collect(runner({ SHEM_CONSOLE_PLANT_HANG: "unit", SHEM_CONSOLE_PLANT_PIDS: pids }))
    for (const end = Date.now() + 60_000; readFileSync(pids, "utf8") === ""; await new Promise((go) => setTimeout(go, 100)))
      if (Date.now() > end) assert.fail(`the first run never hung:\n${first.out()}`)
    const lock = JSON.parse(readFileSync(join(dir, ".test-lock"), "utf8")) as { pid: number }
    const second = collect(runner())
    for (const end = Date.now() + 30_000; !second.out().includes("waiting for the test lock"); await new Promise((go) => setTimeout(go, 100)))
      if (Date.now() > end) assert.fail(`the second run did not wait:\n${second.out()}`)
    assert.include(second.out(), `pid ${lock.pid} holds it`)
    await new Promise((go) => setTimeout(go, 1500))
    assert.isFalse(lines(second.out()).some((l) => /: started/.test(l)), "the second run starts no tier while the first holds the lock")
    process.kill(lock.pid, "SIGTERM")
    await first.exited
    assert.strictEqual(await second.exited, 0, second.out())
    assert.include(lines(second.out()), `[run] every tier passed: ${NAMES.join(", ")}`)
  }, 180_000)

  for (const tier of ["integration", "tui"])
    it(`a run stopped mid-tier (${tier}) leaves no process it started`, async () => {
      const pids = join(dir, `pids-${tier}`)
      writeFileSync(pids, "")
      const child = runner({ SHEM_CONSOLE_PLANT_HANG: tier, SHEM_CONSOLE_PLANT_PIDS: pids })
      const run = collect(child)
      for (const end = Date.now() + 90_000; readFileSync(pids, "utf8") === ""; await new Promise((go) => setTimeout(go, 100)))
        if (Date.now() > end) assert.fail(`never hung in ${tier}:\n${run.out()}`)
      const tree = [child.pid!, ...descendants(child.pid!)]
      const planted = readFileSync(pids, "utf8").trim().split(/\s+/).map(Number)
      for (const p of planted) assert.include(tree, p, "the planted test and its child are the run's own")
      child.kill("SIGTERM")
      assert.strictEqual(await run.exited, 143, run.out())
      assert.match(run.out(), new RegExp(`SIGTERM: stopping the ${tier} tier`))
      await new Promise((go) => setTimeout(go, 500))
      assert.deepStrictEqual(tree.filter(alive), [], "every PID it started is gone")
      assert.isFalse(existsSync(join(dir, ".test-lock")), "the lock is released")
    }, 180_000)

  // (ticket 437: --changed on a planted change, `$SHEM_CONSOLE_CHANGED`, each chosen tier on its planted file)
  const changedRun = (changed: string) =>
    collect(spawn(process.execPath, [join(PACKAGE, "test", "run.mjs"), "--planted", "--changed", "HEAD"], { cwd: PACKAGE, env: env({ SHEM_CONSOLE_CHANGED: changed }) }))

  it("--changed on a change only the TUI's side reaches (src/tui) runs the tui tier and skips web", async () => {
    const run = changedRun("code/shem-console/src/tui/layout.ts")
    assert.strictEqual(await run.exited, 0, run.out())
    const said = lines(run.out())
    assert.include(said, "[run] changed: 1 file of the console changed: src/tui/layout.ts", run.out())
    assert.isTrue(said.some((l) => l.startsWith("[run] tui: passed in")), run.out())
    assert.isTrue(said.some((l) => l.startsWith("[run] changed: skips web:")), run.out())
    assert.isFalse(said.some((l) => l.startsWith("[run] web:")), "the web tier never started")
    assert.isFalse(existsSync(join(dir, ".test-lock")), "the lock is released")
  }, 180_000)

  it("--changed on a docs-only change runs no tier, says so, and exits 0", async () => {
    const run = changedRun("README.md,code/shem-tickets/0437-console-run-only-the-tests-a-change-reaches.md,DECISIONS.md")
    assert.strictEqual(await run.exited, 0, run.out())
    const said = lines(run.out())
    assert.include(said, "[run] no tier to run", run.out())
    assert.isTrue(said.some((l) => /no tier runs/.test(l)), run.out())
    assert.isFalse(said.some((l) => /: started/.test(l)), "no tier and no build started")
  }, 180_000)

  it("--tiers with a name that is no tier of the run exits 2 naming the tiers, before the lock and the build (ticket 510)", () => {
    const r = spawnSync(process.execPath, [join(PACKAGE, "test", "run.mjs"), "--properties", "--tiers", "web on Firefox,web on Safari"],
      { cwd: PACKAGE, env: env({}), encoding: "utf8", timeout: 60_000 })
    assert.strictEqual(r.status, 2, r.stdout + r.stderr)
    assert.match(r.stderr, /\[run\] --tiers: no tier "web on Safari"; the tiers are "unit \(full budgets\)"/)
    assert.notMatch(r.stdout, /started|waiting for the test lock/, "no lock taken, no tier started")
    assert.isFalse(existsSync(join(dir, ".test-lock")))
  })

  it("--tiers runs only the named tiers, in the run's order (ticket 510)", async () => {
    const run = collect(spawn(process.execPath, [join(PACKAGE, "test", "run.mjs"), "--planted", "--tiers", "tui,unit"], { cwd: PACKAGE, env: env({}) }))
    assert.strictEqual(await run.exited, 0, run.out())
    const started = lines(run.out()).filter((l) => / started/.test(l)).map((l) => /\[run\] (.+): started/.exec(l)![1])
    assert.deepStrictEqual(started, ["unit", "tui"])
  }, 180_000)

  it("stops nothing it did not start: a process beside it lives on", () => {
    const beside = spawnSync("/bin/sh", ["-c", "sleep 30 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" })
    const pid = Number(beside.stdout.trim())
    try {
      const r = spawnSync(process.execPath, [join(PACKAGE, "test", "run.mjs"), "--planted"], { cwd: PACKAGE, env: env({ SHEM_CONSOLE_PLANT: "unit" }), encoding: "utf8", timeout: 120_000 })
      assert.strictEqual(r.status, 1)
      assert.isTrue(alive(pid), "a process the run did not start is left alone")
    } finally { try { process.kill(pid, "SIGKILL") } catch { /* (gone) */ } }
  }, 180_000)
})
