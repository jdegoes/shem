// How often a turn runs its handler (ticket 522): once. The engine asks for a turn's reaction to decide, to evolve the
// state (while deciding, and again applying the turn's log) and for its outputs (while deciding, and again reading the
// log); handlers are pure (decision 373), so one run serves them all. Each check counts the runs of every handler of
// an actor on the memory provider, turn by turn, and checks the answers and states are what they were: a one-turn
// method, a method machine's start and its response to a timer, an actor's own event handler (a timer's response),
// and a handler that ends in a defect, run once and its turn still a defect. Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Call, Method, ShemProvider, Timer } from "../src/shem/index.js"
import { guardUnfinished } from "./unfinished.js"

guardUnfinished("handler-runs")
const ok = (name: string) => console.log(`ok - ${name}`)
const runs = new Map<string, number>()
const ran = (name: string) => { runs.set(name, (runs.get(name) ?? 0) + 1) }
const counted = () => { const out = Object.fromEntries(runs); runs.clear(); return out }

const Tally = Actor.define("hrtally", { methods: {
  add: { argument: { by: Schema.Number }, result: Schema.Number },
  later: { argument: { by: Schema.Number }, result: Schema.Number },
  arm: { result: Schema.Number },
  bad: {},
  total: { result: Schema.Number }
} })
const tally = Actor.implement(Tally)({
  state: Schema.Number,
  calls: { nap: Call.one(Timer.Sleep) },
  on: {
    start: () => ({ state: 0 }),
    // (the nap's response ends the `arm` invocation it waits on: parked until then)
    response: { nap: ({ state, serving, succeedFor }) => { ran("nap"); return { state: state + 100, do: Object.values(serving.arm).map((h) => succeedFor(h, state + 100)) } } }
  },
  methods: {
    add: ({ state, argument, succeed }) => { ran("add"); return { state: state + argument.by, do: [succeed(state + argument.by)] } },
    later: Method.implement(Tally.methods.later)({
      state: Schema.Number,
      calls: { t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => { ran("later.start"); return { state: argument.by, do: [request.t({ millis: 1 })] } },
        response: { t: ({ state, succeed }) => { ran("later.t"); return [succeed(state * 2)] } }
      }
    }),
    arm: ({ request, park }) => { ran("arm"); return [request.nap({ millis: 1 }), park()] },
    bad: () => { ran("bad"); throw new Error("a handler that throws") },
    total: ({ state, succeed }) => [succeed(state)]
  }
})

const main = async () => {
  const scope = Effect.runSync(Scope.make())
  const ctx = await Effect.runPromise(Layer.buildWithScope(ShemProvider.host(tally).pipe(Layer.provideMerge(ShemProvider.memory)), scope))
  const run = <A, E>(e: Effect.Effect<A, E, any>) => Effect.runPromise(Effect.provide(e, ctx) as Effect.Effect<A, E>)
  const c = Actor.client(Tally)()
  const total = () => run(c.total())

  assert.equal(await run(c.add({ by: 1 })), 1)
  assert.equal(await run(c.add({ by: 2 })), 3)
  assert.deepEqual(counted(), { add: 2 })
  assert.equal(await total(), 3)
  ok("HR1 a one-turn method's handler runs once a turn (two turns: two runs), with the answers and state it always gave")

  assert.equal(await run(c.later({ by: 5 })), 10)
  assert.deepEqual(counted(), { "later.start": 1, "later.t": 1 })
  ok("HR2 a method machine's start and its response each run once for their turn, and it answers as before")

  // (the nap's response is a turn of its own, which ends the parked `arm`)
  assert.equal(await run(c.arm()), 103)
  assert.equal(await total(), 103)
  assert.deepEqual(counted(), { arm: 1, nap: 1 })
  ok("HR3 an actor's own event handler (a timer's response) runs once for its turn, as the method that armed it did")

  const exit = await Effect.runPromise(Effect.exit(Effect.provide(c.bad(), ctx) as Effect.Effect<unknown, unknown>))
  assert.ok(Exit.isFailure(exit), "the turn that throws is not a success")
  assert.deepEqual(counted(), { bad: 1 })
  assert.equal(await total(), 103, "its state unchanged")
  ok("HR4 a handler that throws runs once, and its turn is still a defect that changes nothing")
  await Effect.runPromise(Scope.close(scope, Exit.void))
}
await main()
process.exit(0)
