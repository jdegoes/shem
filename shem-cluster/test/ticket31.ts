/**
 * Ticket 31: a receiver of a function call's answers (an actor that called it) that hears a later run, the run it was
 * hearing lost, wrote two things: its run mark went (`~run/`), and its turn was saved with the interruption it heard
 * instead. They were written mark first: a runner killed between the two left the mark gone and the interruption
 * unsaved, so the later run's element, delivered again, passed as the first of a run, and the caller heard two runs
 * spliced. Since the fourth audit the run heard is kept in the turn's own snapshot (the host's request), so there is
 * one write; and the later run is stopped, the stop sent from the turn's outbox. The window left is between that save
 * and the stop's hand-over: a runner killed there must still leave the caller one run or interruption, and the runner
 * that holds the actor next must send the stop.
 *
 * Ticket 27's cluster (`ticket27.ts`): two runner processes (`ticket27-runner.ts`) and one in this process, on one
 * SQLite file; many calls of an actor's method that forwards a function's stream; once each has an element, the child
 * running the most of the function's runs is killed, and its runs run again. Both children kill themselves right
 * after saving a turn that heard a later run (`T27_KILL_AFTER_LOST=1`), so the one left dies there, its stop unsent,
 * and this process holds every actor and call next. Each run is recorded in the SQLite file (`T27_RUNS_DB`, its table
 * `t27_runs`), and a run again never ends on its own: it holds after its elements until it is stopped. Checked:
 *
 * - every call is heard as one run (each element once, in order, then that run's result) or interruption, by its
 *   deadline;
 * - the control: the child left died right after saving a turn that heard a later run, and some call ran again;
 * - every run in this process (where everything runs once both children are dead) ended or was stopped, and every run
 *   again here was stopped, none left running or holding: a later run, its stop lost with the child, is stopped by
 *   this process, which holds the actor next (a run again on a child died with it, and any run of it after that is in
 *   this process);
 * - once every call has ended, the store keeps no function call's input (`~in/`), tombstone (`~fnend/`) or count of
 *   runs (`~fnrun/`).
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
import { endOf, extendWhileSparse, K_ALL, K_CALL, K_FIRST, K_SETTLE, K_SHARE, probe, report, runsSafety, unanswered, until, within } from "./gates.js"

let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket31-"))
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
  const proc = spawn(process.execPath, [join(here, "ticket27-runner.js"), sqlite, String(base + 1 + i)], { env: { ...process.env, T27_NAME: name, T27_KILL_AFTER_LOST: "1" }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  children.push({ name, proc, log })
}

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
  // (Effect code here calls the function through the cluster: its implementation, built over the runner's provider)
  const ctx = yield* Layer.buildWithScope((stream as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(Layer.succeedContext(hosted as never))) as never, scope)
  yield* shardsShared(sqlite, [0, 1, 2].map((i) => `localhost:${base + i}`), () => gauge.gate(90_000, K_SHARE))   // (the three runners share the shards)
  const fibers: Array<Fiber.Fiber<void>> = []
  const listen = (what: string, needles: ReadonlyArray<string>, call: Ch.Channel<string, unknown, string, unknown, unknown, unknown, any>) => {
    const h: Heard = { what, elements: [] }
    heard.push(h)
    watch(h, needles, sqlite, children, () => gauge.gate(DEADLINE, K_CALL))
    fibers.push(Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(within(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { h.elements.push(e) })), () => gauge.gate(120_000, K_CALL))),
      (x) => Effect.sync(() => { h.end = endOf(x) })), ctx as never) as Effect.Effect<void>))
  }
  // (the calls: \`issue(a)\` makes 24, keyed \`<a><i>\`)
  const issue = (a: string) => { for (let i = 0; i < 24; i++) listen(`Fwd ${a}${i}.relay`, [`arg:{"k":"${a}${i}"}`], Actor.client(Fwd)({ k: `${a}${i}` }).relay({ call: `${a}${i}` }) as never) }
  issue("a")
  // (once every call has an element, the child runner running most of them dies)
  const first = yield* until(() => !heard.some((h) => h.elements.length === 0 && h.end === undefined), () => gauge.gate(10_000, K_FIRST))
  assert.ok(first.done, `the control: some calls had no element ${Math.round(first.ms)} ms after they began (${heard.filter((h) => h.elements.length === 0 && h.end === undefined).map((h) => h.what).join(", ")})`)
  const running = (name: string) => heard.filter((h) => h.elements[0]?.startsWith(`${name}:`)).length
  const victim = running("r1") >= running("r2") ? children[0]! : children[1]!
  const cut = heard.filter((h) => h.elements[0]?.startsWith(`${victim.name}:`)).map((h) => h.what)
  assert.ok(cut.length > 0, `the control: no call ran on a child runner (${heard.map((h) => h.elements[0]).join(", ")})`)
  victim.proc.kill("SIGKILL")
  for (const f of fibers) yield* Fiber.await(f)
  // (too sparse for a verdict: more of the same calls, no kill, while it is and under its cap, ticket 313; before the
  // settle check, so their runs settle too)
  yield* extendWhileSparse(gauge, (n) => Effect.gen(function* () { const from = fibers.length; issue(`x${n}-`); for (const f of fibers.slice(from)) yield* Fiber.await(f) }))
  // (every run here ended or stopped, and the calls' entities settled: checked before this runner stops, which would
  // interrupt a run left holding)
  const local = () => runs().filter((r) => r.runner === "r0")
  const unfinished = () => local().filter((r) => r.state !== "ended" && r.state !== "stopped")
  const settling = () => [...keys("~in/"), ...keys("~fnend/"), ...keys("~fnrun/")]
  const settled = yield* until(() => unfinished().length === 0 && settling().length === 0, () => gauge.gate(30_000, K_SETTLE))
  const all = runs()
  const left = unfinished()
  const unstopped = local().filter((r) => r.again === 1 && r.state !== "stopped")
  const kept = settling()
  yield* Scope.close(scope, Exit.void)
  console.log(`# killed ${victim.name} with ${cut.length} call(s) running there: ${cut.join(", ")}`)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
  console.log(`# runs: ${all.map((r) => `${r.run}${r.again ? " (again)" : ""} ${r.state}`).join(", ")}`)
  // (liveness: every call answered within its gate)
  const wrong: Array<string> = []
  if (left.length > 0) wrong.push(`runs in this process neither ended nor stopped ${Math.round(settled.ms / 1000)} s after every call ended: ${left.map((r) => `${r.run} ${r.state}`).join(", ")}`)
  if (unstopped.length > 0) wrong.push(`runs again in this process not stopped: ${unstopped.map((r) => `${r.run} ${r.state}`).join(", ")}`)
  if (kept.length > 0) wrong.push(`${Math.round(settled.ms / 1000)} s after every call ended, the store keeps ${kept.length} key(s) of function calls: ${kept.slice(0, 10).join(", ")}`)
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended within its deadline (${Math.round(gauge.gate(DEADLINE, K_CALL) / 1000)} s) after it began (it ended ${h.end}): see its DEADLINE report above`)
  // (safety, over what was heard, is checked after the run, whatever it did: `runsSafety`; here, its liveness)
  for (const h of heard) if (unanswered(h.end)) wrong.push(`${h.what} was not answered: ${h.end ?? "no end"}`)
  assert.deepEqual(wrong, [], wrong.join("\n"))
  // (the control: the runner left died right after saving a turn that heard a later run)
  const other = children.find((c) => c !== victim)!
  assert.ok(readFileSync(other.log, "utf8").includes("killed after saving a turn that stops a later run"), `the control: ${other.name} never died after saving a turn that heard a later run`)
  assert.ok(all.some((r) => r.again === 1), "the control: no call ran again")
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, () => gauge.gate(180_000, K_ALL))))
const name = "ticket 31: a receiver's runner killed right after saving the interruption it heard (a later run), before the run's stop is sent, still hears one run or interruption, never two runs spliced"
// (safety over everything heard, whatever the run did; then its liveness, against gates from its storage's latency)
// (the actor's forwarded calls by the contract: `forwardedSafety`)
if (report(name, [...runsSafety(heard.filter((h) => !h.what.startsWith("Fwd ")), COUNT), ...forwardedSafety(sqlite, heard.filter((h) => h.what.startsWith("Fwd ")), COUNT)], exit, gauge)) failed = true
if (failed) {
  for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").slice(-15).join("\n")}`) } catch { /* none */ } }
}
process.exit(failed ? 1 : 0)
