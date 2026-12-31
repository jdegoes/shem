/**
 * Ticket 13 (decision 409) on Effect Cluster: a rolling deploy, old and new code side by side. A runner process of v1
 * (`deploys-runner.ts`) and one of the compatible version (`deploys-app.ts`: a field added to the state, its answers
 * scaled by 100), in this process, share one SQLite file and its shards. Twelve actors, spread over both, each take a
 * state, an invocation of `hold` and one of `watch` kept by receipts, and a `watch` streamed to this process (a call
 * from Effect code, opened by its caller: the call decision 400 left without a record across such a switch), each with
 * an element from the code that hosts it then. While both run, both codes answer (the control). Then the v1 runner is
 * killed (SIGKILL), its shards move to the new one, and every actor must be on the new code with its state, its open
 * invocations ended by the new code and its streams going on under it: each stream, receipt or call, hears its element
 * from before the switch and the one after, in order, and its end. Before its first push the check waits until the actor
 * serves both `watch` invocations (`watching`, within STREAM_OPEN_BOUND), and the push answers how many it emitted on:
 * a streamed call hears only what is emitted after its invocation opens, and calls reach an actor in no set order, so
 * a 300 ms sleep let the push come first under load (ticket 116); either control fails by name, "the stream was not
 * open before the push", never as a lost element later. Mutant `SHEM_ROLLING_MUTANT=push-before-open` (the stream
 * started 1500 ms late, the push after the old sleep) is caught by the push's count.
 *
 * A failure prints the runners and their shards as the file said them from the start (`placementTimeline`): the
 * control once found every actor on this process's runner under load though `shardsShared` had held (ticket 465).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { openSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Cause, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Invocation } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Counter, counter, describe, scaleOf, type Version } from "./deploys-app.js"
import { portBlock } from "./ports.js"
import { placementTimeline, shardsHeld, shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"

const ACTORS = 12
/** How long the check waits for an actor to serve both `watch` invocations before its push: a call's invocation reaches
 *  the actor through its own call entity and two stored messages (src/shem-cluster.ts's `openCall` and `opening`),
 *  each polled every 500 ms and its write waiting up to 5 s for another process's lock, so several seconds under load;
 *  30 s is a bound, past which the check fails by name. */
const STREAM_OPEN_BOUND = 30_000
/** `SHEM_ROLLING_MUTANT=push-before-open`: ticket 116's reproduction, which the control must catch by name. */
const MUTANT = process.env.SHEM_ROLLING_MUTANT
const dir = tempDir(join(tmpdir(), "shem-cluster-rolling-"))
const sqlite = join(dir, "rolling.db")
const base = await portBlock(20)
const here = dirname(fileURLToPath(import.meta.url))
const log = join(dir, "r1.log")
const child: ChildProcess = spawn(process.execPath, [join(here, "deploys-runner.js"), sqlite, String(base + 1)],
  { env: { ...process.env, DPL_VERSION: "v1" }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
process.on("exit", () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL") })
type Receipt = { readonly actor: { readonly actor: string; readonly key: string }; readonly method: string; readonly handle: string }
const within = <A, E, R>(e: Effect.Effect<A, E, R>, what: string, s = 60) =>
  Effect.timeoutOrElse(e, { duration: `${s} seconds`, orElse: () => Effect.die(new Error(`${what}: no answer in ${s} s`)) })
const attached = (receipt: Receipt) => Effect.gen(function* () {
  const call = yield* Invocation.attach(Counter)(receipt as never) as Effect.Effect<unknown, never, any>
  const elements: Array<unknown> = []
  const exit = yield* Effect.exit(Effect.isEffect(call) ? call as Effect.Effect<unknown, unknown> : Ch.runForEach(call as never, (e: unknown) => Effect.sync(() => { elements.push(e) })) as Effect.Effect<unknown, unknown>)
  return { elements, end: describe(exit) }
})

// (when the old runner went, when the new one held every shard, and when each stream ended, in ms after the kill:
// printed when the check fails, so a lost element or an interrupted stream comes with its times)
const timing: { kill?: number; moved?: number; streams: Array<string> } = { streams: [] }
// (the runners and their shards as the file says, from the start: printed when the check fails, ticket 465)
const placement = placementTimeline(sqlite)
const sinceKill = () => timing.kill === undefined ? "before the kill" : `kill + ${Date.now() - timing.kill} ms`

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [counter("compatible")] as never, sqlite, runner: { port: base } }) as never, scope)
  const inCtx = <A, E>(e: Effect.Effect<A, E, any>) => Effect.provide(e, ctx as never) as Effect.Effect<A, E>
  yield* shardsShared(sqlite, [`localhost:${base}`, `localhost:${base + 1}`])
  type Before = { readonly key: string; readonly n: number; readonly was: Version; readonly hold: Receipt; readonly watch: Receipt; readonly stream: Fiber.Fiber<{ elements: Array<unknown>; end: string }> }
  const before: Array<Before> = []
  for (let i = 0; i < ACTORS; i++) {
    const key = `k${i}`
    const b = yield* inCtx(Effect.gen(function* () {
      const c = Actor.client(Counter)({ id: key })
      const was = (yield* within(c.version(), `${key}.version`)) as Version
      assert.equal(yield* within(c.add({ by: i + 1 }), `${key}.add`), i + 1)
      const hold = (yield* c.hold.submit()) as Receipt
      const watch = (yield* c.watch.submit()) as Receipt
      // (the streamed call, from this process: its elements as they come)
      const heard: Array<unknown> = []
      const streamed = Effect.map(Effect.exit(Ch.runForEach(c.watch() as never, (e: unknown) => Effect.sync(() => { heard.push(e) })) as Effect.Effect<unknown, unknown>), (x) => { const end = describe(x); timing.streams.push(`${key} ended ${end} with ${JSON.stringify(heard)} at ${sinceKill()}`); return { elements: heard, end } })
      // (the mutant `push-before-open`, ticket 116's reproduction: the stream started 1500 ms late and the push sent
      // after the 300 ms sleep this check once had, so the push comes before the stream's invocation opens)
      const stream = yield* Effect.forkDetach(MUTANT === "push-before-open" ? Effect.andThen(Effect.sleep(1500), streamed) : streamed)
      // (both invocations of watch open before the push, so it emits on each: a streamed call hears only what is
      // emitted on its invocation after it opens, and calls reach the actor in no set order, the guide's Order, so
      // the actor is asked until it serves both, within STREAM_OPEN_BOUND, never a sleep)
      if (MUTANT === "push-before-open") yield* Effect.sleep(300)
      else {
        const t0 = Date.now()
        let n = yield* within(c.watching(), `${key}.watching`)
        while (n < 2 && Date.now() - t0 < STREAM_OPEN_BOUND) { yield* Effect.sleep(100); n = yield* within(c.watching(), `${key}.watching`) }
        if (n < 2) return yield* Effect.die(new Error(`${key}: the stream was not open before the push: the actor serves ${n} watch invocations after ${Date.now() - t0} ms`))
      }
      // (and the push says how many it emitted on: the control, so a push before the stream opened fails by name, not
      // later as a lost element)
      const reached = yield* within(c.push({ x: 1 }), `${key}.push`)
      if (reached !== 2) return yield* Effect.die(new Error(`${key}: the stream was not open before the push: it emitted on ${reached} watch invocations, not 2`))
      return { key, n: i + 1, was, hold, watch, stream }
    }))
    before.push(b)
  }
  const codes = new Set(before.map((b) => b.was))
  assert.deepEqual([...codes].sort(), ["compatible", "v1"], `the control: both codes answered while both ran (${JSON.stringify(before.map((b) => b.was))})`)
  console.log(`# before the switch: ${before.map((b) => `${b.key} ${b.was}`).join(", ")}`)
  // the old runner goes; its shards move to the new code
  timing.kill = Date.now()
  child.kill("SIGKILL")
  for (let i = 0; i < 1200 && (shardsHeld(sqlite).get(`localhost:${base}`) ?? 0) < 300; i++) yield* Effect.sleep(100)
  timing.moved = Date.now() - timing.kill
  assert.equal(shardsHeld(sqlite).get(`localhost:${base}`), 300, `the control: the new runner holds every shard (${JSON.stringify([...shardsHeld(sqlite)])})`)
  const wrong: Array<string> = []
  for (const b of before) {
    yield* inCtx(Effect.gen(function* () {
      const c = Actor.client(Counter)({ id: b.key })
      const now = yield* within(c.version(), `${b.key}.version after`)
      if (now !== "compatible") wrong.push(`${b.key} answers ${now} after the switch`)
      const n = yield* within(c.get(), `${b.key}.get`)
      if (n !== b.n) wrong.push(`${b.key}'s state is ${n}, not ${b.n}`)
      yield* c.release({ x: 1 })
      const hold = yield* within(attached(b.hold), `${b.key}.hold`)
      if (hold.end !== `ok ${(b.n + 1) * 100}`) wrong.push(`${b.key}'s open hold ended ${hold.end}, not by the new code (ok ${(b.n + 1) * 100})`)
      yield* c.push({ x: 2 })
      yield* c.stop()
      const want = JSON.stringify({ elements: [scaleOf(b.was), 200], end: "ok 100" })
      const watch = yield* within(attached(b.watch), `${b.key}.watch`)
      if (JSON.stringify(watch) !== want) wrong.push(`${b.key}'s watch receipt heard ${JSON.stringify(watch)}, not ${want}`)
      const stream = yield* within(Fiber.join(b.stream), `${b.key}'s streamed watch`)
      if (JSON.stringify(stream) !== want) wrong.push(`${b.key}'s streamed watch (from ${b.was}) heard ${JSON.stringify(stream)}, not ${want}`)
    }))
  }
  yield* Scope.close(scope, Exit.void)
  assert.deepEqual(wrong, [], wrong.join("\n"))
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, "the whole check", 300)))
const name = "rolling deploy: runners of old and new code side by side share actors; after the old one goes, every actor runs the new code, its state, open invocations and streams intact"
if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
else {
  console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 30).join("\n  ")}`)
  console.log(`# times: the old runner killed at ${timing.kill === undefined ? "(not yet)" : new Date(timing.kill).toISOString()}; the new runner held every shard ${timing.moved === undefined ? "(not yet)" : `at kill + ${timing.moved} ms`}${timing.streams.map((l) => `\n#   ${l}`).join("")}`)
  console.log(`# the runners and their shards, as the file said:${placement.stop().map((l) => `\n#   ${l}`).join("")}`)
  try { console.log(`# r1's log:\n${readFileSync(log, "utf8").split("\n").slice(-15).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ }
}
process.exit(Exit.isSuccess(exit) ? 0 : 1)
