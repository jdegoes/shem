/**
 * A function call run again after a restart is heard as one run (the rule of ticket 27, kept on every provider under
 * decision 391). On the local providers (memory store, SQLite), an actor's function call still pending when the
 * process ends is re-sent as the actor resumes, and runs again from the start; a run again need not yield the same
 * elements (an LLM's stream does not). Its caller hears exactly one run's elements and that run's end, or, when a later
 * run begins after it heard an element, interruption, once. (Before, the answers were not numbered by run, and the
 * caller heard two runs spliced: `run1:1 run1:2 run2:1 run2:2 run2:3 run2:4 -> run2`.)
 *
 * An actor forwards a 4-element stream of a function; the function's runs are numbered by the test, each element
 * `run<n>:<i>`, and each run yields as many elements as the scenario lets it before it waits for ever (cut off by the
 * process's end). Each process is a provider over one store, built once; a receipt re-attaches in the last.
 *
 * Once the caller has heard its outcome, while the last process is still up, nothing of the call is left: every run
 * has ended (a run whose caller heard interruption is interrupted, not left running unheard: before, it went on, a
 * receiving function waiting for input for ever, a model's stream running with nobody listening, until the provider
 * stopped), and the system keeps nothing about it (no function port, pending request, element count or kept element).
 */
import { Context, Effect, Exit, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Invocation, Method, ShemProvider } from "../src/shem/index.js"
import { SYSTEM } from "../src/shem/internal/launch.js"
import type { LocalSystem } from "../src/shem/internal/local.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("rerun-one-run")

let failed = false
const check = (name: string, body: () => Promise<void>) => body().then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

/** How many elements each run yields before it waits for ever (by run, from 1; 4 or more: all of them). */
let allow: ReadonlyArray<number> = []
/** How many elements each run has in all (by run, from 1; none: 4). A run again need not yield the same. */
let lengths: ReadonlyArray<number> = []
/** How many elements each run has yielded (by run, from 1). */
let yielded: Array<number> = []
let runs = 0
/** The runs that have ended (returned, failed or been interrupted). */
let ended = new Set<number>()
const Stream = Fn.define("rerun1stream", { argument: { call: Schema.String }, emits: Schema.String, result: Schema.String })
const stream = Fn.implement(Stream)(() => Ch.suspend(() => {
  const run = ++runs
  yielded[run] = 0
  const length = lengths[run - 1] ?? 4
  return Ch.ensuring(Ch.fromAsyncIterable((async function* () {
    for (let i = 1; i <= length; i++) {
      if (i > (allow[run - 1] ?? 4)) await new Promise<never>(() => {})
      yielded[run] = i
      yield `run${run}:${i}`
    }
    return `run${run}`
  })(), (e) => e as never), Effect.sync(() => { ended.add(run) }))
}))
const Fwd = Actor.define("rerun1fwd", { make: { k: Schema.String }, methods: { relay: { argument: { call: Schema.String }, emits: Schema.String, result: Schema.String } } })
const fwd = Actor.implement(Fwd)({
  methods: {
    relay: Method.implement(Fwd.methods.relay)({
      calls: { s: Call.one(Stream) },
      on: {
        start: ({ argument, request }) => [request.s(argument)],
        emitted: { s: ({ element, emit }) => [emit(element)] },
        response: { s: ({ response, succeed, interrupt, caller }) => [Exit.isSuccess(response) ? succeed(response.value) : interrupt(caller)] }
      }
    })
  }
})
const boot = (store: Layer.Layer<ShemProvider.Store>) =>
  ShemProvider.host(fwd).pipe(Layer.provide(stream), Layer.provideMerge(ShemProvider.persistent), Layer.provide(store), Layer.provide(Logger.layer([])))

/** Wait (up to 5 seconds) until `ready`, then a little longer, so what was yielded has been delivered and saved. */
const until = (ready: () => boolean) => Effect.gen(function* () {
  for (let i = 0; i < 500 && !ready(); i++) yield* Effect.sleep(10)
  if (!ready()) return yield* Effect.die(new Error(`timed out waiting: runs ${runs}, yielded ${JSON.stringify(yielded)}`))
  yield* Effect.sleep(50)
})

/** What the system still keeps about calls once the caller has heard its outcome: a run not ended (waited for up to
 *  2 seconds: an interrupted run's finalizer runs as its interruption is delivered), a function port, a pending
 *  request, an element count, or elements kept for a callee or a caller. Empty: nothing. */
const lingering = (ctx: Context.Context<never>) => Effect.gen(function* () {
  const live = () => Array.from({ length: runs }, (_, i) => i + 1).filter((r) => !ended.has(r))
  for (let i = 0; i < 200 && live().length > 0; i++) yield* Effect.sleep(10)
  const sys = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, LocalSystem>)[SYSTEM]!
  const maps = sys as unknown as Record<string, Map<string, unknown>>
  const left: Array<string> = live().map((r) => `run ${r} still running`)
  for (const name of ["functionPorts", "got", "sent", "gotIn", "emitted"]) if ((maps[name]?.size ?? 0) > 0) left.push(`${name} holds ${maps[name]!.size}`)
  for (const [k, h] of (sys as unknown as { hosts: Map<string, { pendingCalls(): ReadonlyArray<unknown> }> }).hosts) if (h.pendingCalls().length > 0) left.push(`${k} waits on ${h.pendingCalls().length} request(s)`)
  return left.join(", ")
})

/** Submit, then end the process at each stop (`stops[i]`: how many elements run `i + 1` has yielded when process
 *  `i + 1` ends); a last process re-attaches the receipt. What it heard, and its outcome. */
const scenario = (makeStore: Layer.Layer<ShemProvider.Store>, allowed: ReadonlyArray<number>, stops: ReadonlyArray<number>, lengthsOf: ReadonlyArray<number> = []) =>
  Effect.scoped(Effect.gen(function* () {
    allow = allowed
    lengths = lengthsOf
    yielded = []
    runs = 0
    ended = new Set()
    const store = Layer.succeedContext(yield* Layer.build(makeStore))
    let receipt: unknown
    for (const [i, stop] of stops.entries()) {
      yield* Effect.scoped(Effect.gen(function* () {
        const ctx = yield* Layer.build(boot(store))
        if (i === 0) receipt = yield* Effect.provide(Actor.client(Fwd)({ k: "a" }).relay.submit({ call: "x" }), ctx)
        yield* until(() => runs === i + 1 && (yielded[i + 1] ?? 0) >= stop)
      }))
    }
    const heard: Array<string> = []
    const exit = yield* Effect.scoped(Effect.gen(function* () {
      const ctx = yield* Layer.build(boot(store))
      const call = yield* Effect.provide(Invocation.attach(Fwd)(receipt as never), ctx)
      const exit = yield* Effect.exit(Effect.provide(Effect.timeout(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { heard.push(e) })) as Effect.Effect<string>, "5 seconds"), ctx))
      return [exit, yield* lingering(ctx)] as const
    }))
    const outcome = Exit.isSuccess(exit[0]) ? `result ${exit[0].value}` : Exit.hasInterrupts(exit[0]) ? "interrupted" : `failed ${String(exit[0].cause).split("\n")[0]}`
    return `${heard.join(" ")} -> ${outcome}${exit[1] === "" ? "" : `; left: ${exit[1]}`}`
  }))

const stores: ReadonlyArray<readonly [string, () => Layer.Layer<ShemProvider.Store>]> = [
  ["memory store", () => ShemProvider.memoryStore],
  ["SQLite", () => ShemProvider.sqliteStore(":memory:")]
]
/** Each store's run of a scenario: every one that heard otherwise is reported. */
const expect = async (allowed: ReadonlyArray<number>, stops: ReadonlyArray<number>, want: string, lengthsOf: ReadonlyArray<number> = []) => {
  const wrong: Array<string> = []
  for (const [where, store] of stores) {
    const got = await Effect.runPromise(scenario(store(), allowed, stops, lengthsOf) as Effect.Effect<string>)
    if (got !== want) wrong.push(`${where}: heard ${got}`)
  }
  if (wrong.length > 0) throw new Error(`${wrong.join("; ")}; want ${want}`)
}

await check("RERUN-1 a restart after the caller heard elements: it hears that run's elements, then interruption, not a second run's", async () => {
  await expect([2], [2], "run1:1 run1:2 -> interrupted")
})
await check("RERUN-2 a restart before the caller heard an element: it hears one run whole, its elements and its end", async () => {
  await expect([0], [0], "run2:1 run2:2 run2:3 run2:4 -> result run2")
})
await check("RERUN-3 two restarts, the second after it heard the second run's elements: the run counter goes on (a third run is a later run), interruption", async () => {
  await expect([0, 2], [0, 2], "run2:1 run2:2 -> interrupted")
})
await check("RERUN-4 three restarts, none heard until the last: one run whole", async () => {
  await expect([0, 0, 0], [0, 0, 0], "run4:1 run4:2 run4:3 run4:4 -> result run4")
})

await check("RERUN-5 a later run that waits after its elements, its caller interrupted by its first: the run is interrupted at once, and nothing of the call is left (it went on unheard until the provider stopped)", async () => {
  await expect([2, 2], [2], "run1:1 run1:2 -> interrupted")
})
await check("RERUN-6 a later run that yields nothing and ends, its end heard as interruption: nothing of the call is left", async () => {
  await expect([1], [1], "run1:1 -> interrupted", [4, 0])
})

if (failed) process.exit(1)
process.exit(0)
