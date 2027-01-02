/**
 * Ticket 552: a call one per key whose first run died with its runner before its caller heard any of it is answered
 * by its run again, the `Run` delivered again once its shard moved: that run is its caller's only one, and nothing
 * stops it. `ticket27-app.ts` holds every run again after its elements (ticket 31's and RAE1 to RAE3's way of seeing a
 * later run not stopped), so such a call never ends, and a check judging every call's liveness missed (RAE3 in 505's
 * suite). The checks now cut such a call where the app holds its run (`held-again.ts`): judged `interrupted`, once its
 * caller heard every element of that run and nothing else.
 *
 * A real cluster, as RAE2's (`run-after-end-keyed.ts`): two runner processes (`ticket27-runner.ts`) and one in this
 * process, on one SQLite file. The shape is forced by order, not by timing: `r1` dies (SIGKILL) as its first run starts,
 * recorded but before it gives any element (`T27_KILL_AT_START=1`), so that call's caller hears nothing of it. Many
 * calls, each with its own key, start at once from this process. Checked (HA1):
 *
 * - the control: `r1` died as a run started, and that call ran again once its shard moved, its caller hearing only
 *   the run again;
 * - every call is answered, one run or interruption, by its deadline, a call cut at a run again the app held judged an
 *   interruption: before the fix, that call's caller heard the run's elements and then nothing ("was not answered");
 * - only that call is cut.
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
import { forwardedSafety } from "./forwarded-safety.js"
import { cut, endOrHeld, type RecordedRun } from "./held-again.js"
import { endOf, extendWhileSparse, K_ALL, K_CALL, K_SHARE, probe, report, unanswered, until, within } from "./gates.js"

const CALLS = 24
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-run-again-unheard-"))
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
  const env = { ...process.env, T27_NAME: name, ...(name === "r1" ? { T27_KILL_AT_START: "1" } : {}) }
  const proc = spawn(process.execPath, [join(here, "ticket27-runner.js"), sqlite, String(base + 1 + i)], { env, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  children.push({ name, proc, log })
}
const victim = children[0]!
const died = new Promise<string | null>((resolve) => victim.proc.once("exit", (_code, signal) => resolve(signal)))

/** The runs recorded so far (`ticket27-app.ts`). */
const runs = (): Array<RecordedRun & { readonly runner: string }> => {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(process.env.T27_RUNS_DB!, { readOnly: true })
    db.exec("pragma busy_timeout = 5000")
    return db.prepare("select run, call, runner, again, state from t27_runs").all() as unknown as Array<RecordedRun & { readonly runner: string }>
  } catch { return [] } finally { db?.close() }
}

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite, runner: { port: base } }) as never, scope)
  // (its callers' context: the function's client over the host)
  const ctx = yield* Layer.buildWithScope((stream as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(Layer.succeedContext(hosted as never))) as never, scope)
  yield* shardsShared(sqlite, [0, 1, 2].map((i) => `localhost:${base + i}`), () => gauge.gate(90_000, K_SHARE))   // (the three runners share the shards)
  const fibers: Array<Fiber.Fiber<void>> = []
  // (the calls: `issue(a)` makes 24, `<a><i>`, each with its own key, so each is a call one per key)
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
  // (the control: `r1` died as a run started on it)
  const signal = yield* within(Effect.promise(() => died), () => gauge.gate(60_000, K_CALL))
  assert.equal(signal, "SIGKILL", `the control: r1 did not die as a run started (${signal})`)
  const logged = readFileSync(victim.log, "utf8")
  const killed = /killed as a run started: (\S+) of (\S+)/.exec(logged)
  assert.ok(killed !== null, `the control: r1 died, but not as a run started: ${logged.slice(-400)}`)
  const call = killed[2]!
  // (the control: that call ran again, once its shard moved off r1)
  const again = yield* until(() => runs().some((r) => r.call === call && r.again === 1), () => gauge.gate(90_000, K_SHARE))
  for (const f of fibers) yield* Fiber.await(f)
  // (too sparse for a verdict: more calls, no kill, while it is and under its cap, ticket 313)
  yield* extendWhileSparse(gauge, (n) => Effect.gen(function* () { const from = fibers.length; issue(`x${n}-`); for (const f of fibers.slice(from)) yield* Fiber.await(f) }))
  yield* Scope.close(scope, Exit.void)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
  console.log(`# runs: ${runs().map((r) => `${r.run}${r.again ? " (again)" : ""} ${r.state}`).join(", ")}`)
  console.log(`# cut at a run again the app held (ticket 552): ${cut.join(", ") || "none"}`)
  assert.ok(again.done, `the control: ${call}, whose run r1 died starting, did not run again ${Math.round(again.ms / 1000)} s after`)
  const h = heard.find((x) => x.what.endsWith(` ${call}`))!
  assert.ok(h.elements.length > 0 && h.elements.every((e) => !e.startsWith("r1:")), `the control: ${call}'s caller did not hear only its run again: ${h.elements.join(" ") || "nothing"}`)
  const wrong: Array<string> = []
  // (only that call is cut: every other call's run is its first, and ends)
  const others = cut.filter((c) => !c.startsWith(`${h.what} `))
  if (others.length > 0) wrong.push(`calls cut though their run was no run again of a call whose first run died unheard: ${others.join(", ")}`)
  for (const x of heard) if (x.late) wrong.push(`${x.what} had not ended within its deadline (${Math.round(gauge.gate(DEADLINE, K_CALL) / 1000)} s) after it began (it ended ${x.end}): see its DEADLINE report above`)
  for (const x of heard) if (unanswered(x.end)) wrong.push(`${x.what} was not answered: ${x.end ?? "no end"}`)
  assert.deepEqual(wrong, [], wrong.join("\n"))
  return `${call}'s run died with r1 before its caller heard it; its run again answered it (${h.elements.length} elements, ${h.end})`
}) as unknown as Effect.Effect<string, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, () => gauge.gate(240_000, K_ALL))))
const name = "HA1 a call whose first run died with its runner before its caller heard it is answered by its run again, and a check judges it by that run"
// (safety over the calls by the contract, whatever the run did; then its liveness, against gates from its storage's
// latency)
if (report(name, forwardedSafety(sqlite, heard, COUNT), exit, gauge)) failed = true
for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").filter((l) => l !== "").slice(-8).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ } }
process.exit(failed ? 1 : 0)
