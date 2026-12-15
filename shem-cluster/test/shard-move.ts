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
 * the three to hold the shards as assigned again (the move), then for every call. Checked: each answer as above, by
 * its deadline; the control: some actor's shard moved to r2 while its call ran (its run on r2, or heard interrupted).
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { openSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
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

const runOf = (e: string) => e.split(":").slice(0, 2).join(":")

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite, runner: { port: base } }) as never, scope)
  const ctx = yield* Layer.buildWithScope((stream as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(Layer.succeedContext(hosted as never))) as never, scope)
  yield* shardsShared(sqlite, [0, 1].map((i) => `localhost:${base + i}`))
  const heard: Array<Heard> = []
  const fibers: Array<Fiber.Fiber<void>> = []
  const listen = (what: string, needles: ReadonlyArray<string>, call: Ch.Channel<string, unknown, string, unknown, unknown, unknown, any>) => {
    const h: Heard = { what, elements: [] }
    heard.push(h)
    watch(h, needles, sqlite, children)
    fibers.push(Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(Effect.timeout(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { h.elements.push(e) })), "150 seconds")),
      (x) => Effect.sync(() => { h.end = Exit.isSuccess(x) ? `result ${String(x.value)}` : Exit.hasInterrupts(x) ? "interrupted" : `failed ${String(x.cause).split("\n")[0]}` })), ctx as never) as Effect.Effect<void>))
  }
  for (let i = 0; i < 8; i++) listen(`Fn.client(Stream) c${i}`, [`"call":"c${i}"`], Fn.client(Stream)({ call: `c${i}` }) as never)
  for (let i = 0; i < 24; i++) listen(`Fwd a${i}.relay`, [`arg:{"k":"a${i}"}`], Actor.client(Fwd)({ k: `a${i}` }).relay({ call: `a${i}` }) as never)
  for (let i = 0; i < 300 && heard.some((h) => h.elements.length === 0 && h.end === undefined); i++) yield* Effect.sleep(50)
  assert.ok(!heard.some((h) => h.elements.length === 0 && h.end === undefined), `the control: some calls had no element 15 s after they began (${heard.filter((h) => h.elements.length === 0 && h.end === undefined).map((h) => h.what).join(", ")})`)
  const joined = Date.now()
  start(2, "r2")
  yield* shardsShared(sqlite, [0, 1, 2].map((i) => `localhost:${base + i}`))
  const moved = Date.now() - joined
  const open = heard.filter((h) => h.end === undefined).length
  for (const f of fibers) yield* Fiber.await(f)
  yield* Scope.close(scope, Exit.void)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
  const wrong: Array<string> = []
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended ${DEADLINE / 1000} s after it began (it ended ${h.end}): see its DEADLINE report above`)
  for (const h of heard) {
    const runs = [...new Set(h.elements.map(runOf))]
    if (runs.length > 1) { wrong.push(`${h.what} spliced runs ${runs.join(" and ")}: ${h.elements.join(" ")}`); continue }
    const want = h.elements.map((_, i) => `${runs[0]}:${i + 1}`)
    if (h.elements.join(" ") !== want.join(" ")) wrong.push(`${h.what} heard ${h.elements.join(" ")}, not one run's elements in order, each once`)
    if (h.end?.startsWith("result ")) {
      if (h.end !== `result ${runs[0]}` || h.elements.length !== COUNT) wrong.push(`${h.what} ended ${h.end} after ${h.elements.join(" ")}`)
    } else if (h.end !== "interrupted") wrong.push(`${h.what} ended ${h.end}`)
  }
  assert.deepEqual(wrong, [], wrong.join("\n"))
  // (the control: the move happened while calls ran, and some actor's call was moved: run on r2, or interrupted)
  assert.ok(open > 0, `the control: every call had ended by the time the shards had moved (${moved} ms after r2 started)`)
  const movedCalls = heard.filter((h) => h.what.startsWith("Fwd") && (h.end === "interrupted" || h.elements.some((e) => e.startsWith("r2:"))))
  assert.ok(movedCalls.length > 0, "the control: no actor's call moved to r2")
  return `the shards moved ${moved} ms after r2 started, ${open} call(s) still running; ${movedCalls.length} actor call(s) moved (${movedCalls.filter((h) => h.end === "interrupted").length} heard interrupted)`
}) as unknown as Effect.Effect<string, unknown, never>

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "180 seconds")))
const name = "shard move: a runner joining while streaming calls run moves shards mid-call, and each call is still heard as one run (each element once, then its end) or as interruption, never two runs spliced"
if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
else {
  failed = true
  console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 40).join("\n  ")}`)
  for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").slice(-15).join("\n")}`) } catch { /* none */ } }
}
process.exit(failed ? 1 : 0)
