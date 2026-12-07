/**
 * Adversarial checks, pass 121 (runtime). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits
 * non-zero. Public API only (decision 297). No finding of this pass is a bug under decision 297: these pin noted
 * behaviour (one message made clear, one behaviour documented) and the literal-key run time after decision 313.
 */
import { Effect, Layer, Logger, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider, TestRuntime, Timer } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })
const quiet = Logger.layer([])
/** Runs `body` with what the console prints (where a defect is logged) captured into `into`. */
const capturing = async <A>(into: Array<string>, body: () => Promise<A>): Promise<A> => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  const keep = (...xs: Array<unknown>) => { into.push(xs.map(String).join(" ")) }
  console.log = keep; console.error = keep; console.warn = keep
  try { return await body() } finally { await new Promise((r) => setTimeout(r, 50)); Object.assign(console, saved) }
}
const outcome = (input: { readonly ok: boolean; readonly result?: unknown; readonly interrupted?: boolean }) =>
  input.ok ? `ok ${String(input.result)}` : input.interrupted ? "interrupted" : "failed"

// ---------------------------------------------------------------- ADV121-1 (noted: message quality)
// Decision 313 deleted `make`'s build-time `startWith` backstop: the types ask a `startWith` entry of every linked
// child they see. A linked child they do not see (children typed with fewer slots, which the guide documents: "the
// types do not see the others, nor ask for their `startWith`") then reached `engine.ts` `begin`, whose
// `d.startWith![name]!(…)` threw "TypeError: Cannot read properties of undefined (reading 'l')". The outcome is the
// same (a defect, the invocation ends interrupted, on memory and TestRuntime alike); the defect now names the child.
const F1 = Fn.define("adv121f", { argument: Schema.Number, result: Schema.Number })
const f1 = Fn.implement(F1)((n) => Effect.succeed(n + 1))
const all = { a: Child.one(F1), l: Child.linked(F1) }
const fewer: { readonly a: typeof all.a } = all
const A1 = Actor.define("adv121a", { methods: { go: { result: Schema.String } } })
const a1 = Actor.implement(A1)({
  methods: { go: Child.invocation(A1.methods.go, { children: fewer, on: { start: ({ succeed }) => [succeed("started")] } }) }
})
await check("ADV121-1 a linked child the types do not see, with no startWith entry, is a defect naming it (TestRuntime and memory)", async () => {
  const rt = new TestRuntime().register(a1)
  const h = rt.invoke(Actor.upsert(A1)(), A1.methods.go, undefined); rt.run()
  if (JSON.stringify(rt.inbox) !== JSON.stringify([`${h.id} interrupted`])) throw new Error(`TestRuntime answered ${JSON.stringify(rt.inbox)}`)
  if (!rt.defects.some((d) => /the linked child l has no startWith entry/.test(d))) throw new Error(`no defect names the linked child: ${JSON.stringify(rt.defects)}`)
  const logged: Array<string> = []
  const env1 = ShemProvider.host(a1).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(f1))
  const call1 = Effect.exit(Effect.timeout(Effect.flatMap(Actor.client(A1)(), (c) => c.go()), "5 seconds"))
  const memory = await capturing(logged, () => Effect.runPromise(call1.pipe(Effect.provide(env1))))
  if (memory._tag !== "Failure") throw new Error(`memory answered ${JSON.stringify(memory)}`)
  if (!logged.some((m) => /the linked child l has no startWith entry/.test(m))) throw new Error(`memory logged no defect naming the linked child: ${JSON.stringify(logged)}`)
})

// ---------------------------------------------------------------- ADV121-2 (noted: undocumented, now documented)
// A call to a `one` slot holding an open request, or under a `Child.many` key holding one, replaces it (engine.ts,
// `Opened`): the earlier request is interrupted (its callee hears so) and its `done` does not run. The guide said
// nothing of it; it now does. Memory and TestRuntime agree.
const Hold = Actor.define("adv121hold", { make: { run: Schema.Number }, methods: { wait: { argument: { ms: Schema.Number }, result: Schema.String }, count: { result: Schema.String } } })
const hold = Actor.implement(Hold)({
  state: Schema.Struct({ heard: Schema.Number, ended: Schema.Number }), init: () => ({ heard: 0, ended: 0 }),
  on: { served: { wait: ({ state, input }) => ({ state: input.ok ? { ...state, ended: state.ended + 1 } : { ...state, heard: state.heard + 1 } }) } },
  methods: {
    wait: Child.invocation(Hold.methods.wait, {
      state: Schema.Number, init: ({ ms }) => ms,
      children: { t: Child.one(Timer.Sleep) },
      on: { start: ({ state, call }) => [call("t", { millis: state })], done: { t: ({ succeed }) => [succeed("ended")] } }
    }),
    count: ({ state, succeed }) => [succeed(`heard=${state.heard} ended=${state.ended}`)]
  }
})
const B2 = Actor.define("adv121busy", { methods: { one: { argument: { run: Schema.Number }, result: Schema.String }, many: { argument: { run: Schema.Number }, result: Schema.String } } })
const b2 = Actor.implement(B2)({
  methods: {
    one: Child.invocation(B2.methods.one, {
      state: Schema.Number, init: ({ run }) => run,
      children: { o: Child.one(Hold.methods.wait), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, call }) => [call("o", { ms: 400 }, Actor.upsert(Hold)({ run: state })), call("t", { millis: 100 })],
        done: { t: ({ state, call }) => [call("o", { ms: 100 }, Actor.upsert(Hold)({ run: state + 1 }))], o: ({ input, succeed }) => [succeed(outcome(input))] }
      }
    }),
    many: Child.invocation(B2.methods.many, {
      state: Schema.Number, init: ({ run }) => run,
      children: { m: Child.many(Hold.methods.wait), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, call }) => [call("m", { ms: 400 }, Actor.upsert(Hold)({ run: state }), { key: "a" }), call("t", { millis: 100 })],
        done: { t: ({ state, call }) => [call("m", { ms: 100 }, Actor.upsert(Hold)({ run: state + 1 }), { key: "a" })], m: ({ input, succeed }) => [succeed(`${input.key} ${outcome(input)}`)] }
      }
    })
  }
})
const EXPECTED2 = { one: "ok ended | heard=1 ended=0 | heard=0 ended=1", many: "a ok ended | heard=1 ended=0 | heard=0 ended=1" }
await check("ADV121-2 a call to a busy one slot or many key replaces the request there, interrupting its callee (memory and TestRuntime)", async () => {
  const wrong: Array<string> = []
  for (const [which, run] of [["one", 10], ["many", 20]] as const) {
    const memory = await Effect.runPromise(Effect.timeout(Effect.gen(function* () {
      const r = yield* Effect.flatMap(Actor.client(B2)(), (c) => c[which]({ run }))
      yield* Effect.sleep("600 millis")
      const first = yield* Effect.flatMap(Actor.client(Hold)({ run }), (c) => c.count())
      const second = yield* Effect.flatMap(Actor.client(Hold)({ run: run + 1 }), (c) => c.count())
      return `${r} | ${first} | ${second}`
    }), "10 seconds").pipe(Effect.provide(ShemProvider.host(b2, hold).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))))
    const rt = new TestRuntime().register(b2).register(hold)
    const h = which === "one" ? rt.invoke(Actor.upsert(B2)(), B2.methods.one, { run }) : rt.invoke(Actor.upsert(B2)(), B2.methods.many, { run })
    for (let i = 0; i < 20; i++) { rt.run(); rt.advance(50) }
    const c1 = rt.invoke(Actor.upsert(Hold)({ run }), Hold.methods.count, undefined), c2 = rt.invoke(Actor.upsert(Hold)({ run: run + 1 }), Hold.methods.count, undefined); rt.run()
    const line = (x: { readonly id: string }) => (rt.inbox.find((l) => l.startsWith(`${x.id} = `)) ?? "none").replace(/^\S+ = /, "").replace(/^"|"$/g, "")
    const test = `${line(h)} | ${line(c1)} | ${line(c2)}`
    if (memory !== EXPECTED2[which]) wrong.push(`${which} on memory: ${memory}`)
    if (test !== EXPECTED2[which]) wrong.push(`${which} on TestRuntime: ${test}`)
  }
  if (wrong.length > 0) throw new Error(wrong.join("\n  "))
})

// ---------------------------------------------------------------- ADV121-3 (decision 313: literal keys at run time)
// Decision 313 removed the pattern-key paths. Literal-keyed children at run time, unchanged: modes (an inline Schema
// case, a request mode to an actor's method replaced by a function mode, which interrupts the first), linked children
// under a key that reads as a number ("1"), and a `Child.many` fan-out to 8 actors whose one stuck request is
// interrupted. Memory and TestRuntime give the same answers (Cluster: shem-cluster/test/adversarial121.ts; Cloudflare:
// shem-cloudflare/test/adversarial121.mjs).
const Mo = Actor.define("adv121mo", { methods: {
  modes: { argument: { run: Schema.Number }, result: Schema.String },
  linked: { argument: { run: Schema.Number, ms: Schema.Number, parentMs: Schema.Number }, result: Schema.String },
  fan: { argument: { run: Schema.Number }, result: Schema.String }
} })
const mo = Actor.implement(Mo)({
  methods: {
    modes: Child.invocation(Mo.methods.modes, {
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }), init: ({ run }) => ({ run, log: [] }),
      children: { m: Child.modes({ idle: Schema.Struct({ n: Schema.Number }), slow: Hold.methods.wait, "0": F1 }), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, enter, call }) => [enter("m", "slow", { ms: 60000 }, Actor.upsert(Hold)({ run: state.run })), call("t", { millis: 300 })],
        done: {
          t: ({ state, enter }) => ({ state: { ...state, log: [...state.log, "t"] }, do: [enter("m", "0", 21)] }),
          m: ({ state, input, enter, succeed }) => ({ state: { ...state, log: [...state.log, `m:${outcome(input)}`] }, do: [enter("m", "idle", { n: 1 }), succeed([...state.log, `m:${outcome(input)}`].join(" "))] })
        }
      }
    }),
    linked: Child.invocation(Mo.methods.linked, {
      state: Schema.Struct({ run: Schema.Number, ms: Schema.Number, parentMs: Schema.Number }), init: (a) => a,
      children: { "1": Child.linked(Hold.methods.wait), t: Child.one(Timer.Sleep) },
      startWith: { "1": (s) => ({ to: Actor.upsert(Hold)({ run: s.run }), argument: { ms: s.ms } }) },
      on: {
        start: ({ state, call }) => [call("t", { millis: state.parentMs })],
        done: { t: ({ succeed }) => [succeed("parent timer")] },
        stopping: ({ input, succeed }) => input.cause.kind === "child" ? [succeed("linked child ended")] : []
      }
    }),
    fan: Child.invocation(Mo.methods.fan, {
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }), init: ({ run }) => ({ run, log: [] }),
      children: { many: Child.many(Hold.methods.wait), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, call }) => [
          ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => call("many", { ms: i === 3 ? 60000 : 50 + i * 20 }, Actor.upsert(Hold)({ run: state.run * 10 + i }), { key: `k${i}` })),
          call("t", { millis: 1000 })
        ],
        done: {
          many: ({ state, input }) => ({ state: { ...state, log: [...state.log, `${input.key}:${outcome(input)}`] } }),
          t: ({ state, children, interrupt, succeed }) => {
            const open = Object.values(children.many).flatMap((h) => h === undefined ? [] : [h])
            return [...open.map((h) => interrupt(h)), succeed(`${[...state.log].sort().join(",")} open=${open.length}`)]
          }
        }
      }
    })
  }
})
const FAN = "k0:ok ended,k1:ok ended,k2:ok ended,k4:ok ended,k5:ok ended,k6:ok ended,k7:ok ended open=1"
const EXPECTED3 = [
  "modes: t m:ok 22", "modes hold: heard=1 ended=0",
  "linked child first: linked child ended", "linked hold 2: heard=0 ended=1",
  "linked parent first: parent timer", "linked hold 3: heard=1 ended=0",
  `fan: ${FAN}`, "fan hold 43: heard=1 ended=0"
]
await check("ADV121-3 literal-keyed modes, linked children and a Child.many fan-out answer the same on memory and TestRuntime", async () => {
  const memory = await Effect.runPromise(Effect.timeout(Effect.gen(function* () {
    const c = yield* Actor.client(Mo)()
    const count = (run: number) => Effect.flatMap(Actor.client(Hold)({ run }), (h) => h.count())
    const lines: Array<string> = []
    lines.push(`modes: ${yield* c.modes({ run: 1 })}`); yield* Effect.sleep("300 millis"); lines.push(`modes hold: ${yield* count(1)}`)
    lines.push(`linked child first: ${yield* c.linked({ run: 2, ms: 100, parentMs: 3000 })}`); yield* Effect.sleep("300 millis"); lines.push(`linked hold 2: ${yield* count(2)}`)
    lines.push(`linked parent first: ${yield* c.linked({ run: 3, ms: 3000, parentMs: 100 })}`); yield* Effect.sleep("300 millis"); lines.push(`linked hold 3: ${yield* count(3)}`)
    lines.push(`fan: ${yield* c.fan({ run: 4 })}`); yield* Effect.sleep("300 millis"); lines.push(`fan hold 43: ${yield* count(43)}`)
    return lines
  }), "30 seconds").pipe(Effect.provide(ShemProvider.host(mo, hold).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(f1), Layer.provide(quiet)))))
  const rt = new TestRuntime().register(mo).register(hold).provide(F1, (n) => ({ ok: true, result: n + 1 }))
  const settle = () => { for (let i = 0; i < 100; i++) { rt.run(); rt.advance(50) } }
  const said = (x: { readonly id: string }) => (rt.inbox.find((l) => l.startsWith(`${x.id} = `)) ?? "none").replace(/^\S+ = /, "").replace(/^"|"$/g, "")
  const count = (run: number) => { const h = rt.invoke(Actor.upsert(Hold)({ run }), Hold.methods.count, undefined); rt.run(); return said(h) }
  const id = Actor.upsert(Mo)()
  const test: Array<string> = []
  const m = rt.invoke(id, Mo.methods.modes, { run: 1 }); settle(); test.push(`modes: ${said(m)}`, `modes hold: ${count(1)}`)
  const l1 = rt.invoke(id, Mo.methods.linked, { run: 2, ms: 100, parentMs: 3000 }); settle(); test.push(`linked child first: ${said(l1)}`, `linked hold 2: ${count(2)}`)
  const l2 = rt.invoke(id, Mo.methods.linked, { run: 3, ms: 3000, parentMs: 100 }); settle(); test.push(`linked parent first: ${said(l2)}`, `linked hold 3: ${count(3)}`)
  const fn = rt.invoke(id, Mo.methods.fan, { run: 4 }); settle(); test.push(`fan: ${said(fn)}`, `fan hold 43: ${count(43)}`)
  const wrong = [
    ...EXPECTED3.flatMap((e, i) => memory[i] === e ? [] : [`memory: ${memory[i]}, not ${e}`]),
    ...EXPECTED3.flatMap((e, i) => test[i] === e ? [] : [`TestRuntime: ${test[i]}, not ${e}`]),
    ...(rt.defects.length > 0 ? [`TestRuntime defects: ${JSON.stringify(rt.defects)}`] : [])
  ]
  if (wrong.length > 0) throw new Error(wrong.join("\n  "))
})
if (failed) process.exit(1)
