/**
 * Adversarial checks, pass 120 (runtime). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits
 * non-zero. Public API only (decision 297).
 */
import { Effect, Layer, Schema, Exit } from "effect"
import { Actor, ShemProvider, TestRuntime, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })
const quiet = Layer.empty

// ---------------------------------------------------------------- ADV120-1 (G6)
// An actor's request to a method of definition Q, while its name is hosted (registered) as another definition Q2 ("calls
// to other actors by id are not requirements: an actor may live in another process or component", so this compiles on every
// provider and TestRuntime alike). On a provider the caller's host decodes what comes back through its own child's
// Schemas (host.ts `receive`): an end or an element that does not decode ends the request `Unavailable` (a defect whose
// value is that tagged error, "failed" here), and so does an element the caller sends that the callee's Schema refuses
// (ticket 13: before, an end ended the request interrupted and an element was dropped, each a defect). Pass
// 120: TestRuntime decoded through the callee's Schemas only, so the value reached the other side's turn, whose log
// encoding then crashed it: the caller's whole invocation ended interrupted (or the callee's), not the request.
const Q = Actor.define("adv120q", { methods: {
  m: { result: Schema.Number },
  s: { emits: Schema.Number, result: Schema.Number },
  r: { receives: Schema.Number, result: Schema.Number }
} })
const Q2 = Actor.define("adv120q", { methods: {
  m: { result: Schema.String },
  s: { emits: Schema.String, result: Schema.Number },
  r: { receives: Schema.String, result: Schema.Number }
} })
const q2 = Actor.implement(Q2)({
  methods: {
    m: ({ succeed }) => [succeed("not a number")],
    s: Method.implement(Q2.methods.s)({ on: { start: ({ emit, succeed }) => [emit("x"), succeed(1)] } }),
    // (ends at once on an element it hears, or after 50 ms on its own)
    r: Method.implement(Q2.methods.r)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ request }) => [request.t({ millis: 50 })], received: ({ succeed }) => [succeed(1)], response: { t: ({ succeed }) => [succeed(2)] } }
    })
  }
})
const A = Actor.define("adv120a", { methods: { m: { result: Schema.String }, s: { result: Schema.String }, r: { result: Schema.String } } })
const outcome = (response: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(response) ? `ok ${JSON.stringify(response.value)}` : Exit.hasInterrupts(response) ? "interrupted" : "failed"
const a = Actor.implement(A)({
  methods: {
    m: Method.implement(A.methods.m)({
      calls: { c: Call.one(Q.methods.m) },
      on: { start: ({ request }) => [request.c(undefined, Actor.idFor(Q)())], response: { c: ({ response, succeed }) => [succeed(outcome(response))] } }
    }),
    s: Method.implement(A.methods.s)({
      state: Schema.Number, calls: { c: Call.one(Q.methods.s) },
      on: {
        start: ({ request }) => ({ state: 0, do: [request.c(undefined, Actor.idFor(Q)())] }),
        emitted: { c: ({ state }) => ({ state: state + 1 }) },
        response: { c: ({ state, response, succeed }) => [succeed(`${state} elements, ${outcome(response)}`)] }
      }
    }),
    r: Method.implement(A.methods.r)({
      calls: { c: Call.one(Call.handled(Q.methods.r, { on: { start: ({ callee, send }) => [send(callee, 5)] } })) },
      on: { start: ({ request }) => [request.c(undefined, Actor.idFor(Q)())], response: { c: ({ response, succeed }) => [succeed(outcome(response))] } }
    })
  }
})
const onMemory = (which: "m" | "s" | "r") => Effect.runPromise(Effect.timeout(Actor.client(A)()[which](), "5 seconds")
  .pipe(Effect.provide(ShemProvider.host(a, q2).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))))
const onTestRuntime = (which: "m" | "s" | "r"): string[] => {
  const rt = new TestRuntime().register(a).register(q2)
  const id = Actor.idFor(A)()
  const h = which === "m" ? rt.invoke(id, A.methods.m, undefined) : which === "s" ? rt.invoke(id, A.methods.s, undefined) : rt.invoke(id, A.methods.r, undefined); rt.run(); rt.advance(100)
  return rt.inbox.filter((l) => l.startsWith(`${h.id} `)).map((l) => l.slice(h.id.length + 1))
}
for (const which of ["m", "s", "r"] as const) {
  const what = { m: "an end", s: "an element it emits", r: "an element sent to it" }[which]
  await check(`ADV120-1 TestRuntime: ${what} that does not decode at the other side of a request to another definition of a registered name is treated as on memory`, async () => {
    const memory = await onMemory(which)
    const test = onTestRuntime(which)
    if (JSON.stringify(test) !== JSON.stringify([`= ${JSON.stringify(memory)}`])) throw new Error(`memory answered ${JSON.stringify(memory)}, TestRuntime ${JSON.stringify(test)}`)
  })
}

// ---------------------------------------------------------------- ADV120-2 (T1)
// An actor creating an actor through another definition of a registered name (`Call.one(Actor.create(B2))`, B1
// registered). On a provider the program does not compile (a creation is a requirement, and "a different definition of the
// same name does not count"); TestRuntime keeps no actor types, so it compiles there, and TestRuntime handed B1's `init`,
// typed to take `{ n: number }`, B2's `{ n: "abc" }`: the actor started with `typeof n` "string". A provider's host
// decodes a constructor argument through the hosted definition's Schema (host.ts, `decodeWith(impl.definition.
// constructorSchema, …)`), so one that does not decode starts nothing, a defect, and calls to its id end interrupted;
// TestRuntime now does the same.
const B1 = Actor.define("adv120b", { make: { n: Schema.Number }, methods: { get: { result: Schema.String } } })
const B2 = Actor.define("adv120b", { make: { n: Schema.String }, methods: { get: { result: Schema.String } } })
const b1 = Actor.implement(B1)({ state: Schema.String, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument: { n } }) => ({ state: typeof n }) } })
const M = Actor.define("adv120m", { methods: { go: { result: Schema.String } } })
const mk = Actor.implement(M)({
  methods: {
    go: Method.implement(M.methods.go)({
      calls: { c: Call.one(Actor.create(B2)), g: Call.one(B2.methods.get) },
      on: {
        start: ({ request }) => [request.c({ n: "abc" })],
        response: {
          c: ({ response, request, succeed }) => Exit.isSuccess(response) ? [request.g(undefined, response.value)] : [succeed(`create: ${outcome(response)}`)],
          g: ({ response, succeed }) => [succeed(`get: ${outcome(response)}`)]
        }
      }
    })
  }
})
await check("ADV120-2 TestRuntime: an actor's creation through another definition of a registered name never hands the registered init a value of the other's types", () => {
  const rt = new TestRuntime().register(mk).register(b1)
  const h = rt.invoke(Actor.idFor(M)(), M.methods.go, undefined); rt.run()
  const test = rt.inbox.filter((l) => l.startsWith(`${h.id} `)).map((l) => l.slice(h.id.length + 1))
  if (JSON.stringify(test) !== JSON.stringify(['= "get: interrupted"'])) throw new Error(`heard ${JSON.stringify(test)} (B1's init, typed to take a number, must never see B2's string)`)
  if (!rt.defects.some((d) => /constructor argument that does not decode/.test(d))) throw new Error(`no defect names the constructor argument: ${JSON.stringify(rt.defects)}`)
})
if (failed) process.exit(1)
