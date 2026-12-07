/**
 * Adversarial checks, pass 120 (runtime). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits
 * non-zero. Public API only (decision 297).
 */
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, ShemProvider, TestRuntime, Timer } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })
const quiet = Layer.empty

// ---------------------------------------------------------------- ADV120-1 (G6)
// An actor's request to a method of definition Q, while its name is hosted (registered) as another definition Q2 ("calls
// to other actors by id are not needs: an actor may live in another process or component", so this compiles on every
// provider and TestRuntime alike). On a provider the caller's host decodes what comes back through its own child's
// Schemas (host.ts `receive`): an end that does not decode ends the request interrupted, and an element that does not
// decode is dropped, each a defect; an element the caller sends that the callee's Schema refuses is dropped there. Pass
// 120: TestRuntime decoded through the callee's Schemas only, so the value reached the other side's turn, whose log
// encoding then crashed it: the caller's whole invocation ended interrupted (or the callee's), not the request.
const Q = Actor.define("adv120q", { methods: {
  m: { result: Schema.Number },
  s: { yields: Schema.Number, result: Schema.Number },
  r: { receives: Schema.Number, result: Schema.Number }
} })
const Q2 = Actor.define("adv120q", { methods: {
  m: { result: Schema.String },
  s: { yields: Schema.String, result: Schema.Number },
  r: { receives: Schema.String, result: Schema.Number }
} })
const q2 = Actor.implement(Q2)({
  methods: {
    m: ({ succeed }) => [succeed("not a number")],
    s: Child.invocation(Q2.methods.s, { on: { start: ({ emit, succeed }) => [emit("x"), succeed(1)] } }),
    // (ends at once on an element it hears, or after 50 ms on its own)
    r: Child.invocation(Q2.methods.r, {
      children: { t: Child.one(Timer.Sleep) },
      on: { start: ({ call }) => [call("t", { millis: 50 })], received: ({ succeed }) => [succeed(1)], done: { t: ({ succeed }) => [succeed(2)] } }
    })
  }
})
const A = Actor.define("adv120a", { methods: { m: { result: Schema.String }, s: { result: Schema.String }, r: { result: Schema.String } } })
const outcome = (input: { readonly ok: boolean; readonly result?: unknown; readonly interrupted?: boolean }) =>
  input.ok ? `ok ${JSON.stringify(input.result)}` : input.interrupted ? "interrupted" : "failed"
const a = Actor.implement(A)({
  methods: {
    m: Child.invocation(A.methods.m, {
      children: { c: Child.one(Q.methods.m) },
      on: { start: ({ call }) => [call("c", undefined, Actor.upsert(Q)())], done: { c: ({ input, succeed }) => [succeed(outcome(input))] } }
    }),
    s: Child.invocation(A.methods.s, {
      state: Schema.Number, init: () => 0,
      children: { c: Child.one(Q.methods.s) },
      on: {
        start: ({ call }) => [call("c", undefined, Actor.upsert(Q)())],
        yielded: { c: ({ state }) => ({ state: state + 1 }) },
        done: { c: ({ state, input, succeed }) => [succeed(`${state} elements, ${outcome(input)}`)] }
      }
    }),
    r: Child.invocation(A.methods.r, {
      children: { c: Child.one(Child.request(Q.methods.r, { on: { start: ({ callee, send }) => [send(callee, 5)] } })) },
      on: { start: ({ call }) => [call("c", undefined, Actor.upsert(Q)())], done: { c: ({ input, succeed }) => [succeed(outcome(input))] } }
    })
  }
})
const onMemory = (which: "m" | "s" | "r") => Effect.runPromise(Effect.timeout(Effect.flatMap(Actor.client(A)(), (c) => c[which]()), "5 seconds")
  .pipe(Effect.provide(ShemProvider.host(a, q2).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))))
const onTestRuntime = (which: "m" | "s" | "r"): string[] => {
  const rt = new TestRuntime().register(a).register(q2)
  const id = Actor.upsert(A)()
  const h = which === "m" ? rt.invoke(id, A.methods.m, undefined) : which === "s" ? rt.invoke(id, A.methods.s, undefined) : rt.invoke(id, A.methods.r, undefined); rt.run(); rt.advance(100)
  return rt.inbox.filter((l) => l.startsWith(`${h.id} `)).map((l) => l.slice(h.id.length + 1))
}
for (const which of ["m", "s", "r"] as const) {
  const what = { m: "an end", s: "an element it yields", r: "an element sent to it" }[which]
  await check(`ADV120-1 TestRuntime: ${what} that does not decode at the other side of a request to another definition of a registered name is treated as on memory`, async () => {
    const memory = await onMemory(which)
    const test = onTestRuntime(which)
    if (JSON.stringify(test) !== JSON.stringify([`= ${JSON.stringify(memory)}`])) throw new Error(`memory answered ${JSON.stringify(memory)}, TestRuntime ${JSON.stringify(test)}`)
  })
}

// ---------------------------------------------------------------- ADV120-2 (T1)
// An actor creating an actor through another definition of a registered name (`Child.one(Actor.create(B2))`, B1
// registered). On a provider the program does not compile (a creation is a need, and "a different definition of the
// same name does not count"); TestRuntime keeps no actor types, so it compiles there, and TestRuntime handed B1's `init`,
// typed to take `{ n: number }`, B2's `{ n: "abc" }`: the actor started with `typeof n` "string". A provider's host
// decodes a constructor argument through the hosted definition's Schema (host.ts, `decodeWith(impl.definition.
// constructorSchema, …)`), so one that does not decode starts nothing, a defect, and calls to its id end interrupted;
// TestRuntime now does the same.
const B1 = Actor.define("adv120b", { make: { n: Schema.Number }, methods: { get: { result: Schema.String } } })
const B2 = Actor.define("adv120b", { make: { n: Schema.String }, methods: { get: { result: Schema.String } } })
const b1 = Actor.implement(B1)({ state: Schema.String, init: ({ n }) => typeof n, methods: { get: ({ state, succeed }) => [succeed(state)] } })
const M = Actor.define("adv120m", { methods: { go: { result: Schema.String } } })
const mk = Actor.implement(M)({
  methods: {
    go: Child.invocation(M.methods.go, {
      children: { c: Child.one(Actor.create(B2)), g: Child.one(B2.methods.get) },
      on: {
        start: ({ call }) => [call("c", { n: "abc" })],
        done: {
          c: ({ input, call, succeed }) => input.ok ? [call("g", undefined, input.result)] : [succeed(`create: ${outcome(input)}`)],
          g: ({ input, succeed }) => [succeed(`get: ${outcome(input)}`)]
        }
      }
    })
  }
})
await check("ADV120-2 TestRuntime: an actor's creation through another definition of a registered name never hands the registered init a value of the other's types", () => {
  const rt = new TestRuntime().register(mk).register(b1)
  const h = rt.invoke(Actor.upsert(M)(), M.methods.go, undefined); rt.run()
  const test = rt.inbox.filter((l) => l.startsWith(`${h.id} `)).map((l) => l.slice(h.id.length + 1))
  if (JSON.stringify(test) !== JSON.stringify(['= "get: interrupted"'])) throw new Error(`heard ${JSON.stringify(test)} (B1's init, typed to take a number, must never see B2's string)`)
  if (!rt.defects.some((d) => /constructor argument that does not decode/.test(d))) throw new Error(`no defect names the constructor argument: ${JSON.stringify(rt.defects)}`)
})
if (failed) process.exit(1)
