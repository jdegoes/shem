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
 */
import { Effect, Exit, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Invocation, Method, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void>) => body().then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

/** How many elements each run yields before it waits for ever (by run, from 1; 4 or more: all of them). */
let allow: ReadonlyArray<number> = []
/** How many elements each run has yielded (by run, from 1). */
let yielded: Array<number> = []
let runs = 0
const Stream = Fn.define("rerun1stream", { argument: { call: Schema.String }, emits: Schema.String, result: Schema.String })
const stream = Fn.implement(Stream)(() => Ch.suspend(() => {
  const run = ++runs
  yielded[run] = 0
  return Ch.fromAsyncIterable((async function* () {
    for (let i = 1; i <= 4; i++) {
      if (i > (allow[run - 1] ?? 4)) await new Promise<never>(() => {})
      yielded[run] = i
      yield `run${run}:${i}`
    }
    return `run${run}`
  })(), (e) => e as never)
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

/** Submit, then end the process at each stop (`stops[i]`: how many elements run `i + 1` has yielded when process
 *  `i + 1` ends); a last process re-attaches the receipt. What it heard, and its outcome. */
const scenario = (makeStore: Layer.Layer<ShemProvider.Store>, allowed: ReadonlyArray<number>, stops: ReadonlyArray<number>) =>
  Effect.scoped(Effect.gen(function* () {
    allow = allowed
    yielded = []
    runs = 0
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
      return yield* Effect.exit(Effect.provide(Effect.timeout(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { heard.push(e) })) as Effect.Effect<string>, "5 seconds"), ctx))
    }))
    const outcome = Exit.isSuccess(exit) ? `result ${exit.value}` : Exit.hasInterrupts(exit) ? "interrupted" : `failed ${String(exit.cause).split("\n")[0]}`
    return `${heard.join(" ")} -> ${outcome}`
  }))

const stores: ReadonlyArray<readonly [string, () => Layer.Layer<ShemProvider.Store>]> = [
  ["memory store", () => ShemProvider.memoryStore],
  ["SQLite", () => ShemProvider.sqliteStore(":memory:")]
]
/** Each store's run of a scenario: every one that heard otherwise is reported. */
const expect = async (allowed: ReadonlyArray<number>, stops: ReadonlyArray<number>, want: string) => {
  const wrong: Array<string> = []
  for (const [where, store] of stores) {
    const got = await Effect.runPromise(scenario(store(), allowed, stops) as Effect.Effect<string>)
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

if (failed) process.exit(1)
process.exit(0)
