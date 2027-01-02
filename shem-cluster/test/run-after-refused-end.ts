/**
 * Ticket 505: a call one per key whose end its function's table refused to record, its caller's record (`CallHead`)
 * having heard that end (`Unconfirmed`), is stopped if it runs again when its `Run` is delivered again. The table refusing
 * the `Ended` write leaves the key marked running at the call's entity, so the `Run` delivered again (its runner dead
 * before it was answered) claims the key as its own and runs again (`new`). Its answers go to a record that holds the
 * end. Before ticket 505 the record dropped every answer once it held the end (or once it was collected), so the run
 * went on unheard; a record that heard its end now stops a run that answers it, as a later run is stopped.
 *
 * A real cluster, as RAE2's (`run-after-end-keyed.ts`), with every write of the function's table that records an end
 * refused in each process (`refuse-ended.ts`; `T27_REFUSE_ENDED=1` in the runners): each call's caller hears
 * `Unconfirmed`. `r1` kills itself right after the commit that saves the end of a run toward its caller
 * (`T27_KILL_AFTER_END=1`). Checked (RAE3):
 *
 * - every call is answered by its deadline;
 * - the control: `r1` died right after saving a run's end toward a caller's record, that end `Unconfirmed` (the table
 *   refused to record it), and a call whose end it saved was claimed again or ran again, once its shard moved;
 * - a run again of that call is stopped within the settle gate: "a run again after its caller's record heard its end
 *   was not stopped".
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
import { Fn, Idempotency } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { COUNT, fwd, Stream, stream } from "./ticket27-app.js"
import { DEADLINE, type Heard, watch } from "./ticket27-diagnose.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { refuseEnded } from "./refuse-ended.js"
import { forwardedSafety } from "./forwarded-safety.js"
import { cut, endOrHeld } from "./held-again.js"
import { endOf, extendWhileSparse, K_ALL, K_CALL, K_SETTLE, K_SHARE, probe, report, unanswered, until, within } from "./gates.js"

const CALLS = 24
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-run-after-end-"))
const sqlite = join(dir, "t27.db")
const gauge = probe(sqlite)
const heard: Array<Heard> = []
/** How each claim of a key was answered in this process (`fnKeyed`): `<how> <entity>`. */
const keyedHere: Array<string> = []
const testing = ((globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] ??= {}) as { fnKeyed?: (entity: string, how: string) => void }
testing.fnKeyed = (entity, how) => { keyedHere.push(`${how} ${entity}`) }
// (every write of the table recording an end refused, here and in the runners)
const refusal = refuseEnded()
// (each run recorded, a run again held until stopped: `ticket27-app.ts`; read at each run, so this process's too)
process.env.T27_RUNS_DB = join(dir, "runs.db")
const base = await portBlock(20)
const children: Array<{ name: string; proc: ChildProcess; log: string }> = []
process.on("exit", () => { for (const c of children) if (c.proc.exitCode === null && c.proc.signalCode === null) c.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const here = dirname(fileURLToPath(import.meta.url))
for (const [i, name] of ["r1", "r2"].entries()) {
  const log = join(dir, `${name}.log`)
  const env = { ...process.env, T27_NAME: name, T27_LOG_KEYED: "1", T27_REFUSE_ENDED: "1", ...(name === "r1" ? { T27_KILL_AFTER_END: "1" } : {}) }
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
/** How each claim of `entity`'s key was answered on a runner still alive, here or in `r2`'s log (`fnKeyed`). */
const claimsOf = (entity: string): Array<string> => {
  let logged: Array<string> = []
  try { logged = readFileSync(children[1]!.log, "utf8").split("\n").filter((l) => l.startsWith("keyed ")).map((l) => l.slice("keyed ".length)) } catch { /* none yet */ }
  return [...keyedHere, ...logged].filter((l) => l.endsWith(` ${entity}`)).map((l) => l.slice(0, l.length - entity.length - 1))
}

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite, runner: { port: base } }) as never, scope)
  // (its callers' context: the function's client over the host)
  const ctx = yield* Layer.buildWithScope((stream as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(Layer.succeedContext(hosted as never))) as never, scope)
  yield* shardsShared(sqlite, [0, 1, 2].map((i) => `localhost:${base + i}`), () => gauge.gate(90_000, K_SHARE))   // (the three runners share the shards)
  const fibers: Array<Fiber.Fiber<void>> = []
  // (the calls: `issue(a)` makes 24, `<a><i>`, each with its own key, so each is a call one per key with a caller's
  // record: a call with no key runs in this process)
  const issue = (a: string) => {
    for (let i = 0; i < CALLS; i++) {
      const h: Heard = { what: `Fn.client(Stream) ${a}${i}`, elements: [] }
      heard.push(h)
      watch(h, [`"call":"${a}${i}"`], sqlite, children, () => gauge.gate(DEADLINE, K_CALL))
      const call = Idempotency.withIdempotencyKey(Fn.client(Stream)({ call: `${a}${i}` }) as never, `key-${a}${i}`) as unknown as Ch.Channel<string, unknown, string, unknown, unknown, unknown, any>
      fibers.push(Effect.runFork(Effect.provide(Effect.flatMap(endOrHeld(Effect.exit(within(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { h.elements.push(e) })), () => gauge.gate(120_000, K_CALL))), h, `${a}${i}`, runs, endOf),
        (end) => Effect.sync(() => { h.end = end })), ctx as never) as Effect.Effect<void>))
    }
  }
  issue("e")
  // (the control: `r1` died right after saving a run's end)
  const signal = yield* within(Effect.promise(() => died), () => gauge.gate(60_000, K_CALL))
  assert.equal(signal, "SIGKILL", `the control: r1 did not die after saving a run's end (${signal}); calls: ${heard.map((h) => h.elements[0]).join(", ")}`)
  const logged = readFileSync(victim.log, "utf8")
  // (the end saved toward a caller's record: `ShemCall/<handle>/Complete/<entity>#r<n>#<i>`, its entity the call's)
  const killed = /killed after saving a run's end: ShemCall\/[^/]+\/Complete\/([^#]+)#r\d+#/.exec(logged)
  assert.ok(killed !== null, `the control: r1 died, but not after saving a run's end toward a caller's record: ${logged.slice(-400)}`)
  const entity = killed[1]!
  for (const f of fibers) yield* Fiber.await(f)
  // (its calls: those whose caller heard a run on r1 end unconfirmed, the ends r1 saved in the commit before it died,
  // one or more; r1's other calls were cut off before their ends)
  const ofR1 = heard.filter((h) => h.elements.some((e) => e.startsWith("r1:")) && /Unconfirmed/.test(h.end ?? ""))
  assert.ok(ofR1.length > 0, "the control: no call heard a run on r1 end unconfirmed")
  const calls = ofR1.map((h) => h.what.split(" ").at(-1)!)
  const call = calls.join(", ")
  // (a run again of these calls; runs again of calls r1 was running when it died are another matter, ticket 477's)
  const ranAgain = () => runs().filter((r) => calls.includes(r.call) && r.again === 1)
  // (the control: the call is claimed again, or runs again, once its shard has moved off r1; a claim is told once it is
  // answered and over, a run again, which holds until stopped, once it is recorded)
  const again = yield* until(() => claimsOf(entity).length > 0 || ranAgain().length > 0, () => gauge.gate(90_000, K_SHARE))
  // (a run again of it, once seen, stopped within the settle gate)
  const settled = yield* until(() => ranAgain().every((r) => r.state === "stopped"), () => gauge.gate(30_000, K_SETTLE))
  const again1 = ranAgain()
  const claims = claimsOf(entity)
  // (too sparse for a verdict: more of the same calls, no kill, while it is and under its cap, ticket 313; after the
  // settle check, whose reading is kept)
  yield* extendWhileSparse(gauge, (n) => Effect.gen(function* () { const from = fibers.length; issue(`x${n}-`); for (const f of fibers.slice(from)) yield* Fiber.await(f) }))
  yield* Scope.close(scope, Exit.void)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
  // (calls whose only run is a run again the app held, cut there: ticket 552, `held-again.ts`)
  console.log(`# cut at a run again the app held (ticket 552): ${cut.join(", ") || "none"}`)
  console.log(`# runs: ${runs().map((r) => `${r.run}${r.again ? " (again)" : ""} ${r.state}`).join(", ")}`)
  console.log(`# ${entity} (${call})'s claims after r1 died: ${claims.join(", ") || "none"}`)
  assert.ok(again.done, `the control: ${entity} (${call}) was not claimed again, nor ran again, ${Math.round(again.ms / 1000)} s after r1 died after saving its run's end`)
  console.log(`# table writes recording an end refused in this process: ${refusal.refused()}; ${call}'s runs again: ${again1.map((r) => `${r.run} ${r.state}`).join(", ") || "none"}`)
  const wrong: Array<string> = []
  const left = again1.filter((r) => r.state !== "stopped")
  if (left.length > 0) wrong.push(`a run again after its caller's record heard its end was not stopped ${Math.round(settled.ms / 1000)} s after a run again was seen: ${call}, ${left.map((r) => `${r.run} ${r.state}`).join(", ")} (${entity}'s claims: ${claims.join(", ") || "none"})`)
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended within its deadline (${Math.round(gauge.gate(DEADLINE, K_CALL) / 1000)} s) after it began (it ended ${h.end}): see its DEADLINE report above`)
  for (const h of heard) if (unanswered(h.end) && !/Unconfirmed/.test(h.end ?? "")) wrong.push(`${h.what} was not answered: ${h.end ?? "no end"}`)
  assert.deepEqual(wrong, [], wrong.join("\n"))
  return `${call} claimed again (${claims.join(", ") || "none"}), ${again1.length} run(s) again, each stopped`
}) as unknown as Effect.Effect<string, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, () => gauge.gate(240_000, K_ALL))))
const name = "RAE3 a call one per key whose table refused its end, its caller's record having heard it, is stopped if it runs again"
// (safety over the actor's forwarded calls by the contract, whatever the run did; then its liveness, against gates from
// its storage's latency)
// (an end its table refused to record is heard `Unconfirmed`, by contract: judged as an interruption, the elements before
// it still each once and in order)
const judged = heard.map((h) => /Unconfirmed/.test(h.end ?? "") ? { ...h, end: "interrupted" } : h)
if (report(name, forwardedSafety(sqlite, judged, COUNT), exit, gauge)) failed = true
for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").filter((l) => l !== "").slice(-8).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ } }
process.exit(failed ? 1 : 0)
