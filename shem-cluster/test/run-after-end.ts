/**
 * Ticket 477: a function call's run that runs again after its caller heard the first run's end. A runner that dies
 * right after the end of a call's run is saved (the end is in the message storage, its caller hears it), before the
 * call's `Run` is answered, leaves the `Run` to be delivered again: the call runs again on the runner that takes its
 * shard. Its caller, an actor's request, has ended, and drops the later run's answers as a request it no longer waits
 * on, so before the fix nothing stopped the later run: it ran on unheard, holding its `~fnrun/` count, until its
 * runner stopped (seen as ticket31's "runs again in this process not stopped", run alone or in the suite).
 *
 * A real cluster, as ticket 27's: two runner processes (`ticket27-runner.ts`) and one in this process, on one SQLite
 * file. `r1` kills itself (SIGKILL) right after the commit that saves the end of a run of the function
 * (`T27_KILL_AFTER_END=1`). Many calls of an actor's method that forwards the function's stream start at once from this
 * process. Each run is recorded (`T27_RUNS_DB`, `ticket27-app.ts`), and a run again never ends on its own: it holds
 * after its elements until it is stopped. Checked (RAE1):
 *
 * - every call is answered, one run or interruption, by its deadline;
 * - the control: `r1` died right after saving a run's end, the caller of that run heard its result, and the call ran
 *   again (waited for on the gate of a shard's move, since the `Run` is delivered again only once its shard moves);
 * - every run again, on the runners still alive, is stopped, and the store keeps no count of runs (`~fnrun/`), within
 *   the settle gate: "a run again after its caller heard the end was not stopped".
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { openSync, readFileSync, rmSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { COUNT, Fwd, fwd, stream } from "./ticket27-app.js"
import { DEADLINE, type Heard, watch } from "./ticket27-diagnose.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { forwardedSafety } from "./forwarded-safety.js"
import { cut, endOrHeld } from "./held-again.js"
import { endOf, extendWhileSparse, K_ALL, K_CALL, K_SETTLE, K_SHARE, probe, report, unanswered, until, within } from "./gates.js"

const CALLS = 24
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-run-after-end-"))
const sqlite = join(dir, "t27.db")
const gauge = probe(sqlite)
const heard: Array<Heard> = []
// (each run recorded, a run again held until stopped: `ticket27-app.ts`; read at each run, so this process's too)
process.env.T27_RUNS_DB = join(dir, "runs.db")
const base = await portBlock(20)
const children: Array<{ name: string; proc: ChildProcess; log: string }> = []
process.on("exit", () => { for (const c of children) if (c.proc.exitCode === null && c.proc.signalCode === null) c.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const here = dirname(fileURLToPath(import.meta.url))
for (const [i, name] of ["r1", "r2"].entries()) {
  const log = join(dir, `${name}.log`)
  const env = { ...process.env, T27_NAME: name, ...(name === "r1" ? { T27_KILL_AFTER_END: "1" } : {}) }
  const proc = spawn(process.execPath, [join(here, "ticket27-runner.js"), sqlite, String(base + 1 + i)], { env, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  children.push({ name, proc, log })
}
const victim = children[0]!
const died = new Promise<string | null>((resolve) => victim.proc.once("exit", (_code, signal) => resolve(signal)))

/** The runs recorded so far (`ticket27-app.ts`). */
type Run = { readonly run: string; readonly call: string; readonly runner: string; readonly again: number; readonly state: string }
const runs = (): Array<Run> => {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(process.env.T27_RUNS_DB!, { readOnly: true })
    db.exec("pragma busy_timeout = 5000")
    return db.prepare("select run, call, runner, again, state from t27_runs").all() as Array<Run>
  } catch { return [] } finally { db?.close() }
}
/** The store's keys that start with `prefix`. */
const keys = (prefix: string): Array<string> => {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(sqlite, { readOnly: true })
    db.exec("pragma busy_timeout = 5000")
    return (db.prepare("select id from shem_actors where id like ?").all(`${prefix}%`) as Array<{ id: string }>).map((r) => r.id)
  } catch { return [] } finally { db?.close() }
}

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite, runner: { port: base } }) as never, scope)
  yield* shardsShared(sqlite, [0, 1, 2].map((i) => `localhost:${base + i}`), () => gauge.gate(90_000, K_SHARE))   // (the three runners share the shards)
  const fibers: Array<Fiber.Fiber<void>> = []
  // (the calls: `issue(a)` makes 24, keyed `<a><i>`)
  const issue = (a: string) => {
    for (let i = 0; i < CALLS; i++) {
      const h: Heard = { what: `Fwd ${a}${i}.relay`, elements: [] }
      heard.push(h)
      watch(h, [`arg:{"k":"${a}${i}"}`], sqlite, children, () => gauge.gate(DEADLINE, K_CALL))
      const call = Actor.client(Fwd)({ k: `${a}${i}` }).relay({ call: `${a}${i}` }) as unknown as Ch.Channel<string, unknown, string, unknown, unknown, unknown, any>
      fibers.push(Effect.runFork(Effect.provide(Effect.flatMap(endOrHeld(Effect.exit(within(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { h.elements.push(e) })), () => gauge.gate(120_000, K_CALL))), h, `${a}${i}`, runs, endOf),
        (end) => Effect.sync(() => { h.end = end })), hosted as never) as Effect.Effect<void>))
    }
  }
  issue("e")
  // (the control: `r1` died right after saving a run's end)
  const signal = yield* within(Effect.promise(() => died), () => gauge.gate(60_000, K_CALL))
  assert.equal(signal, "SIGKILL", `the control: r1 did not die after saving a run's end (${signal}); calls: ${heard.map((h) => h.elements[0]).join(", ")}`)
  const logged = readFileSync(victim.log, "utf8")
  assert.ok(logged.includes("killed after saving a run's end"), `the control: r1 died, but not after saving a run's end: ${logged.slice(-400)}`)
  for (const f of fibers) yield* Fiber.await(f)
  // (the control: the call runs again, once its shard has moved off r1)
  const again = yield* until(() => runs().some((r) => r.again === 1), () => gauge.gate(90_000, K_SHARE))
  const alive = () => runs().filter((r) => r.runner !== victim.name)
  const unstopped = () => alive().filter((r) => r.again === 1 && r.state !== "stopped")
  const settled = yield* until(() => unstopped().length === 0 && keys("~fnrun/").length === 0, () => gauge.gate(30_000, K_SETTLE))
  const all = runs()
  const left = unstopped()
  const kept = keys("~fnrun/")
  // (too sparse for a verdict: more of the same calls, no kill, while it is and under its cap, ticket 313; after the
  // settle check, whose reading is kept)
  yield* extendWhileSparse(gauge, (n) => Effect.gen(function* () { const from = fibers.length; issue(`x${n}-`); for (const f of fibers.slice(from)) yield* Fiber.await(f) }))
  yield* Scope.close(scope, Exit.void)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
  // (calls whose only run is a run again the app held, cut there: ticket 552, `held-again.ts`)
  console.log(`# cut at a run again the app held (ticket 552): ${cut.join(", ") || "none"}`)
  console.log(`# runs: ${all.map((r) => `${r.run}${r.again ? " (again)" : ""} ${r.state}`).join(", ")}`)
  assert.ok(again.done, `the control: no call ran again ${Math.round(again.ms / 1000)} s after r1 died after saving a run's end`)
  const ranOnR1 = heard.filter((h) => h.end?.startsWith("result r1:"))
  assert.ok(ranOnR1.length > 0, "the control: no caller heard the result of a run on r1")
  const wrong: Array<string> = []
  if (left.length > 0) wrong.push(`a run again after its caller heard the end was not stopped ${Math.round(settled.ms / 1000)} s after a run again was seen: ${left.map((r) => `${r.run} ${r.state}`).join(", ")}`)
  if (kept.length > 0) wrong.push(`${Math.round(settled.ms / 1000)} s on, the store keeps ${kept.length} count(s) of runs: ${kept.slice(0, 10).join(", ")}`)
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended within its deadline (${Math.round(gauge.gate(DEADLINE, K_CALL) / 1000)} s) after it began (it ended ${h.end}): see its DEADLINE report above`)
  for (const h of heard) if (unanswered(h.end)) wrong.push(`${h.what} was not answered: ${h.end ?? "no end"}`)
  assert.deepEqual(wrong, [], wrong.join("\n"))
  return `${all.filter((r) => r.again === 1).length} run(s) again, each stopped`
}) as unknown as Effect.Effect<string, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, () => gauge.gate(240_000, K_ALL))))
const name = "RAE1 a function call's run that runs again after its caller heard the first run's end is stopped, and its count of runs goes"
// (safety over the actor's forwarded calls by the contract, whatever the run did; then its liveness, against gates from
// its storage's latency)
if (report(name, forwardedSafety(sqlite, heard, COUNT), exit, gauge)) failed = true
for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").filter((l) => l !== "").slice(-8).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ } }
process.exit(failed ? 1 : 0)
