// Policies: timers as a core capability, timeouts (stop waiting: the
// invocation ends interrupted), retries on Effect Schedules with derived
// idempotency keys, budgets as a capability, and requirements from which
// providers derive permissions.
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Option, Schedule, Schema } from "effect"
import { Actor, Budget, Fn, Idempotency, Policy, ShemProvider, Timer, Call, Method } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)

// An approval that may never come, raced against a timer.
const Approve = Fn.define("approve", { argument: { amount: Schema.Number }, result: Schema.Boolean })
const approve = Fn.implement(Approve)(() => Effect.never)
const Desk = Actor.define("desk", { methods: { escalate: { argument: { amount: Schema.Number }, result: Schema.String } } })
const desk = Actor.implement(Desk)({
  methods: {
    escalate: Method.implement(Desk.methods.escalate)({
      state: Schema.Number,
      calls: { approval: Call.one(Approve), timeout: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => { const state = (({ amount }) => amount)(argument); return { state, do: [request.approval({ amount: state }), request.timeout({ millis: 20 })] } },
        response: {
          approval: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? (response.value ? "approved" : "denied") : "no answer")],
          timeout: ({ succeed }) => [succeed("timed out")]
        }
      }
    })
  }
})

// A flaky function: fails twice, then succeeds; records each attempt's key.
const Fetch = Fn.define("fetch", { argument: { url: Schema.String }, result: Schema.String, error: Schema.Literal("unavailable") })
const keys: string[] = []
const flaky = (fails: number) => Fn.implement(Fetch)(({ url }) => Effect.gen(function* () {
  keys.push((yield* Effect.service(Idempotency.IdempotencyKey)) ?? "none")
  return keys.length <= fails ? yield* Effect.fail("unavailable" as const) : `body of ${url}`
}))
const Slow = Fn.define("slow", { result: Schema.String })
const slow = Fn.implement(Slow)(() => Effect.as(Effect.sleep(200), "late"), { timeout: "20 millis" })

// A function spending a budget.
const Generate = Fn.define("generate", { argument: { tokens: Schema.Number }, result: Schema.Number, error: Schema.Literal("over budget") })
const generate = Fn.implement(Generate)(({ tokens }) => Effect.gen(function* () {
  const budget = yield* Budget.Budget
  yield* Effect.mapError(budget.spend("llm-tokens", tokens), () => "over budget" as const)
  return Option.getOrElse(yield* budget.remaining("llm-tokens"), () => Infinity)
}))

const program = Effect.gen(function* () {
  // P1. A timer races an approval that never comes.
  const d = Actor.client(Desk)()
  assert.equal(yield* d.escalate({ amount: 300 }), "timed out")
  ok("P1 timers are a core capability: a timeout races a request")

  // P2. Retrying a call: each attempt a fresh invocation with a derived key.
  keys.length = 0
  const fetch = Fn.client(Fetch)
  const body = yield* fetch({ url: "x" }).pipe(Policy.retry(Schedule.recurs(3)), Idempotency.withIdempotencyKey("get-x"))
  assert.equal(body, "body of x")
  assert.deepEqual([keys.length, keys[0], new Set(keys).size], [3, "get-x", 3])
  assert.deepEqual(keys.slice(1), [Idempotency.derive("get-x", "retry", 0), Idempotency.derive("get-x", "retry", 1)])
  ok("P2 Policy.retry: a Schedule; attempts get keys derived from the call's")

  // P3. A function implementation's own policy: a timeout ends it as interrupted.
  const s = Fn.client(Slow)
  assert.ok(Exit.hasInterrupts(yield* Effect.exit(s())))
  ok("P3 an implementation's timeout: the invocation ends interrupted")

  // P4. Budgets: a capability; spending past the limit fails, spending nothing.
  const g = Fn.client(Generate)
  assert.equal(yield* g({ tokens: 600 }), 400)
  assert.equal(yield* Effect.flip(g({ tokens: 600 })), "over budget")
  assert.equal(yield* g({ tokens: 400 }), 0)
  ok("P4 budgets: spend or fail without spending")

  // P5. Permissions: what an implementation may request.
  assert.deepEqual(Actor.permissions(desk), { functions: ["approve"], calls: [], creates: [], core: ["shem.sleep"] })
  ok("P5 permissions: functions, actor calls, creations, core capabilities")
})

const env = Layer.mergeAll(
  ShemProvider.host(desk).pipe(Layer.provide(approve)),
  flaky(2), slow, generate
).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(Budget.memory({ "llm-tokens": 1000 })))
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })

// P6 (type-only): the timer is not a requirement; the approval is.
export const typeOnly = () => {
  // @ts-expect-error the desk needs approve (not the timer, which the provider supplies)
  Effect.runPromise(Actor.client(Desk)().pipe(Effect.provide(ShemProvider.host(desk).pipe(Layer.provideMerge(ShemProvider.memory)))))
}
