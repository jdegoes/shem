/**
 * Shards moving mid-call: a runner joins while streaming calls run, Effect Cluster moves shards to it (their old
 * owners stop their entities and release them, and it takes them), and every caller still hears one run's elements,
 * each once, in order, then that run's end, or interruption (the call going on): no element twice, none lost inside a
 * run, no two runs spliced. Ticket 27's checks (`ticket27.ts`) for a move instead of a kill: no runner dies.
 *
 * Ticket 27's application (`ticket27-app.ts`) with its runs slowed (`T27_GAP` 2500 ms, so a run's six elements take
 * 15 s and the move falls inside them): one runner process (`ticket27-runner.ts`, r1) and one in this process, on one
 * SQLite file. Calls of the function from Effect code and of an actor's method that forwards it start once the two
 * share the shards as assigned; once each has an element, a second runner process (r2) starts, and the test waits for
 * the three to hold the shards as assigned again (the move), then for every call. The control: some actor's shard
 * moved to r2 while its call ran (its run on r2, or heard interrupted).
 *
 * Two verdicts (`report`, gates.ts), as ticket27-end's: safety over everything heard, whatever the run did
 * (`runsSafety`); and liveness, each step cut off at a gate from the storage's measured latency (`probe`): the
 * sharing (`K_SHARE`), each call's first element (`K_FIRST`, its 12-step path), each call (`K_CALL`) and the whole
 * run (`K_ALL`). A saturated or too sparse storage says so, no verdict on liveness. Before ticket 457 the first
 * elements were waited for a fixed 15 s with no probe, and on a loaded disk every actor call missed it (an actor's
 * first element is 8 commits and 4 claims, a function call's fewer), so the log could not tell a slow disk from a
 * liveness bug. Prints `ok - <name>: safety (...)` and `ok - <name>: liveness ...`, or `not ok`; any failure exits
 * non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { openSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Deferred, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { endOf, K_ALL, K_CALL, K_FIRST, K_SHARE, probe, report, runsSafety, unanswered, within } from "./gates.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"

process.env.T27_GAP = "2500"
const { COUNT, Fwd, fwd, Stream, stream } = await import("./ticket27-app.js")
const { DEADLINE, watch } = await import("./ticket27-diagnose.js")
type Heard = import("./ticket27-diagnose.js").Heard

let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-shard-move-"))
const sqlite = join(dir, "move.db")
const gauge = probe(sqlite)
const heard: Array<Heard> = []
const base = await portBlock(20)
const children: Array<{ name: string; proc: ChildProcess; log: string }> = []
process.on("exit", () => { for (const c of children) if (c.proc.exitCode === null && c.proc.signalCode === null) c.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const here = dirname(fileURLToPath(import.meta.url))
const start = (i: number, name: string) => {
  const log = join(dir, `${name}.log`)
  const proc = spawn(process.execPath, [join(here, "ticket27-runner.js"), sqlite, String(base + i)], { env: { ...process.env, T27_NAME: name }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  children.push({ name, proc, log })
}
start(1, "r1")

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite, runner: { port: base } }) as never, scope)
  const ctx = yield* Layer.buildWithScope((stream as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(Layer.succeedContext(hosted as never))) as never, scope)
  yield* shardsShared(sqlite, [0, 1].map((i) => `localhost:${base + i}`), () => gauge.gate(90_000, K_SHARE))
  const fibers: Array<Fiber.Fiber<void>> = []
  // (a latch, not a poll: done once every call has an element or has ended)
  const everyFirst = yield* Deferred.make<void>()
  const waiting = () => heard.filter((h) => h.elements.length === 0 && h.end === undefined)
  const look = () => { if (waiting().length === 0) Deferred.doneUnsafe(everyFirst, Exit.void) }
  const listen = (what: string, needles: ReadonlyArray<string>, call: Ch.Channel<string, unknown, string, unknown, unknown, unknown, any>) => {
    const h: Heard = { what, elements: [] }
    heard.push(h)
    watch(h, needles, sqlite, children, () => gauge.gate(DEADLINE, K_CALL))
    fibers.push(Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(within(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { h.elements.push(e); look() })), () => gauge.gate(150_000, K_CALL))),
      (x) => Effect.sync(() => { h.end = endOf(x); look() })), ctx as never) as Effect.Effect<void>))
  }
  for (let i = 0; i < 8; i++) listen(`Fn.client(Stream) c${i}`, [`"call":"c${i}"`], Fn.client(Stream)({ call: `c${i}` }) as never)
  for (let i = 0; i < 24; i++) listen(`Fwd a${i}.relay`, [`arg:{"k":"a${i}"}`], Actor.client(Fwd)({ k: `a${i}` }).relay({ call: `a${i}` }) as never)
  // (each call's first element, at its gate: base 15 s, the run's first gap in it, and its path's commits and claims)
  const firsts = yield* Effect.exit(within(Deferred.await(everyFirst), () => gauge.gate(15_000, K_FIRST)))
  // (a miss is the gate's own failure, so `report` judges it as every gate's: no verdict on a sparse probe)
  if (!Exit.isSuccess(firsts)) { console.log(`# no element within the first element's gate (${Math.round(gauge.gate(15_000, K_FIRST))} ms): ${waiting().map((h) => h.what).join(", ")}`); return yield* firsts }
  const joined = Date.now()
  start(2, "r2")
  yield* shardsShared(sqlite, [0, 1, 2].map((i) => `localhost:${base + i}`), () => gauge.gate(90_000, K_SHARE))
  const moved = Date.now() - joined
  const open = heard.filter((h) => h.end === undefined).length
  for (const f of fibers) yield* Fiber.await(f)
  yield* Scope.close(scope, Exit.void)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
  // (liveness: every call answered within its gate; safety, over what was heard, is `runsSafety`, after the run)
  const wrong: Array<string> = []
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended within its deadline (${Math.round(gauge.gate(DEADLINE, K_CALL) / 1000)} s) after it began (it ended ${h.end}): see its DEADLINE report above`)
  for (const h of heard) if (unanswered(h.end)) wrong.push(`${h.what} was not answered: ${h.end ?? "no end"}`)
  assert.deepEqual(wrong, [], wrong.join("\n"))
  // (the control: the move happened while calls ran, and some actor's call was moved: run on r2, or interrupted)
  assert.ok(open > 0, `the control: every call had ended by the time the shards had moved (${moved} ms after r2 started)`)
  const movedCalls = heard.filter((h) => h.what.startsWith("Fwd") && (h.end === "interrupted" || h.elements.some((e) => e.startsWith("r2:"))))
  assert.ok(movedCalls.length > 0, "the control: no actor's call moved to r2")
  console.log(`# the shards moved ${moved} ms after r2 started, ${open} call(s) still running; ${movedCalls.length} actor call(s) moved (${movedCalls.filter((h) => h.end === "interrupted").length} heard interrupted)`)
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, () => gauge.gate(180_000, K_ALL))))
const name = "shard move: a runner joining while streaming calls run moves shards mid-call, and each call is still heard as one run (each element once, then its end) or as interruption, never two runs spliced"
// (safety over everything heard, whatever the run did; then its liveness, against gates from its storage's latency)
if (report(name, runsSafety(heard, COUNT), exit, gauge)) failed = true
if (!Exit.isSuccess(exit)) for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").filter((l) => l !== "").slice(-15).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ } }
process.exit(failed ? 1 : 0)
