// Ticket 402: a throwaway `shem dev` dies with its owner, however the owner ends. Each case runs a real vitest on
// test/integration/planted-leak.test.ts, whose test starts a `shem dev` through the fixture and writes what the fixture
// recorded of it (its PID, its versions' PIDs and its folder). The case then ends that owner: a failed test, the run
// interrupted (SIGINT) or stopped (SIGTERM), its worker killed (SIGKILL), with a `shem console --web` over the dev
// too, or the runner and worker killed outright. Afterwards none of the recorded processes runs and the folder (its
// ports file, and dev's own temporary folder, which the fixture puts inside it) is gone. A process is checked by its
// recorded PID and start time (a PID the system reused is not it); nothing is matched by name. A last case stops the
// dev so it cannot watch its owner, kills the owner, and checks that the next start's sweep finds and stops it.
import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { descendants, PACKAGE, type Proc, type Recorded as DevRecorded, running, spawnTethered, sweepOrphans } from "../fixture/shem-dev.ts"

interface Recorded extends DevRecorded {
  readonly worker: number
  readonly web?: { readonly console: Proc; readonly backend: ReadonlyArray<Proc> }
}

let scratch: string
beforeAll(() => { scratch = mkdtempSync(join(tmpdir(), "shem-console-leak-")) })
// (the planted owners record their servers in a folder of this file's, ticket 438: a server of theirs is swept only by
// this file's sweep, never by another file's start running beside it, which would stop it before the case judges it)
const records = () => join(scratch, "records")
afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })

const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const commandOf = (pid: number): string => {
  try { return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim() } catch { return "" }
}
const procsOf = (r: Recorded): ReadonlyArray<Proc> => [r.dev, ...r.versions, ...(r.web === undefined ? [] : [r.web.console, ...r.web.backend])]
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const kill = (pids: ReadonlyArray<number>, signal: NodeJS.Signals) => { for (const p of pids) { try { process.kill(p, signal) } catch { /* gone */ } } }

/** A vitest run of the planted owner, in `kase`. */
const owner = (kase: string, record: string) => {
  const { SHEM_TEST_LOCKS: _l, SHEM_CONSOLE_PLANT: _p, SHEM_CONSOLE_PLANT_HANG: _h, ...rest } = process.env
  const child = spawn(process.execPath, [join(PACKAGE, "node_modules", "vitest", "vitest.mjs"), "run", "--project", "integration", "test/integration/planted-leak.test.ts"], {
    cwd: PACKAGE, env: { ...rest, SHEM_CONSOLE_LEAK_CASE: kase, SHEM_CONSOLE_LEAK_RECORD: record, SHEM_CONSOLE_FIXTURE_RECORDS: records() }, stdio: ["ignore", "pipe", "pipe"]
  })
  let out = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { out += b })
  const exited = new Promise<void>((go) => child.on("exit", () => go()))
  return { child, out: () => out, exited }
}

const recordOf = async (record: string, run: { child: ChildProcess; out: () => string }): Promise<Recorded> => {
  for (const until = Date.now() + 120_000; ; await sleep(100)) {
    if (existsSync(record) && readFileSync(record, "utf8") !== "") return JSON.parse(readFileSync(record, "utf8")) as Recorded
    if (run.child.exitCode !== null || run.child.signalCode !== null || Date.now() > until) throw new Error(`the owner recorded nothing:\n${run.out()}`)
  }
}

/** Waits until none of what was recorded is left: no recorded process, no folder. Then stops what is (a red run
 *  leaves nothing behind either), and names it. */
const nothingLeft = async (r: Recorded, why: () => string) => {
  const procs = procsOf(r)
  const left = () => [...procs.filter(running).map((p) => `process ${p.pid} (${commandOf(p.pid)})`), ...(existsSync(r.dir) ? [`folder ${r.dir}`] : [])]
  for (const until = Date.now() + 20_000; left().length > 0 && Date.now() < until;) await sleep(100)
  const found = left()
  if (found.length > 0) {
    for (const p of procs) if (running(p)) kill([...descendants(p.pid), p.pid], "SIGKILL")
    rmSync(r.dir, { recursive: true, force: true })
  }
  assert.deepStrictEqual(found, [], why())
}

/** The run's own processes (the runner and its workers), stopped once the case is judged. */
const stopRun = (run: { child: ChildProcess }) => { if (run.child.pid !== undefined) kill([...descendants(run.child.pid), run.child.pid], "SIGKILL") }

describe("a fixture's shem dev dies with its owner (ticket 402)", () => {
  const cases: ReadonlyArray<{ name: string; kase: string; end: (run: { child: ChildProcess }, r: Recorded) => void }> = [
    { name: "a failed test", kase: "fail", end: () => {} },
    { name: "a killed worker (SIGKILL)", kase: "hang", end: (_, r) => kill([r.worker], "SIGKILL") },
    { name: "a killed worker with a shem console --web over its dev", kase: "console", end: (_, r) => kill([r.worker], "SIGKILL") },
    { name: "an interrupted run (SIGINT to the runner)", kase: "hang", end: (run) => kill([run.child.pid!], "SIGINT") },
    { name: "a run stopped by a signal (SIGTERM to the runner)", kase: "hang", end: (run) => kill([run.child.pid!], "SIGTERM") },
    { name: "an owner killed outright (SIGKILL to the runner and its worker)", kase: "hang", end: (run, r) => kill([run.child.pid!, r.worker], "SIGKILL") }
  ]
  for (const c of cases)
    it(`${c.name} leaves no shem dev, no version and no ports file`, async () => {
      const record = join(scratch, `${c.kase}-${Math.random().toString(36).slice(2)}.json`)
      const run = owner(c.kase, record)
      try {
        const r = await recordOf(record, run)
        // (a failed test's dev is stopped by its finally before this reads the record)
        if (c.kase !== "fail") assert.isTrue(running(r.dev), "the recorded dev ran")
        assert.isAbove(r.versions.length, 0, "a version ran under it")
        if (r.web !== undefined) assert.isAbove(r.web.backend.length, 0, "the console's backend ran under it")
        assert.isTrue(r.ports !== "" && r.ports.startsWith(r.dir), "the ports file is in the recorded folder")
        c.end(run, r)
        await nothingLeft(r, run.out)
      } finally { stopRun(run) }
    }, 180_000)

  it("a folder its server writes again as it stops, after its owner removed it, is gone once the server exits (#412)", async () => {
    // (the owner's exit stops its server and removes its folder at once; the server, still stopping, makes it again)
    const dir = mkdtempSync(join(tmpdir(), "shem-console-dev-"))
    const server = spawnTethered([join(PACKAGE, "test", "fixture", "late-writer.mjs")], { cwd: PACKAGE, dir })
    try {
      await new Promise<void>((go, fail) => {
        server.child.stdout!.on("data", (b) => { if (String(b).includes("ready")) go() })
        server.child.once("exit", (code) => fail(new Error(`the late writer exited ${code} before it was ready`)))
      })
      const exited = new Promise<void>((go) => server.child.once("exit", () => go()))
      kill([server.child.pid!], "SIGTERM")
      rmSync(dir, { recursive: true, force: true })
      await exited
      assert.isFalse(existsSync(dir), `the folder outlived its server: ${existsSync(dir) ? JSON.stringify(readdirSync(dir, { recursive: true })) : ""}`)
    } finally { await server.stop(); rmSync(dir, { recursive: true, force: true }) }
  }, 60_000)

  it("a dev that could not watch its owner is stopped by the next start's sweep", async () => {
    const record = join(scratch, `sweep-${Math.random().toString(36).slice(2)}.json`)
    const run = owner("hang", record)
    try {
      const r = await recordOf(record, run)
      // (stopped, its watch cannot run: as a dev from before the watch, or one that hangs)
      kill([r.dev.pid], "SIGSTOP")
      kill([run.child.pid!, r.worker], "SIGKILL")
      for (const until = Date.now() + 10_000; alive(r.worker) && Date.now() < until;) await sleep(50)
      assert.isTrue(running(r.dev), "the stopped dev outlived its owner")
      const swept = sweepOrphans(records())
      assert.include(swept, r.dev.pid, "the sweep names the dev it stopped")
      await nothingLeft(r, run.out)
    } finally { stopRun(run) }
  }, 180_000)
})
