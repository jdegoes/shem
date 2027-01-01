/**
 * Adversarial checks, pass 121 (runtime). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits
 * non-zero. Public API only (decision 297). No finding of this pass is a bug under decision 297: these pin noted
 * behaviour (one message made clear, one behaviour documented) and the literal-key run time after decision 313.
 */
import { Effect, Layer, Logger, Schema, Exit } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Timer, Call, Method } from "../src/shem/index.js"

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
const outcome = (response: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(response) ? `ok ${String(response.value)}` : Exit.hasInterrupts(response) ? "interrupted" : "failed"

// ---------------------------------------------------------------- ADV121-1 (noted: message quality)
// Decision 313 deleted `make`'s build-time `startWith` backstop: the types ask a `startWith` entry of every linked
// child they see. A linked child they do not see (children typed with fewer slots, which the guide documents: "the
// types do not see the others, nor ask for their `startWith`") then reached `engine.ts` `begin`, whose
// `d.startWith![name]!(…)` threw "TypeError: Cannot read properties of undefined (reading 'l')". The outcome is the
// same (a defect, the invocation ends interrupted, on memory and TestRuntime alike); the defect now names the child.
const F1 = Fn.define("adv121f", { argument: Schema.Number, result: Schema.Number })
const f1 = Fn.implement(F1)((n) => Effect.succeed(n + 1))
const all = { a: Call.one(F1), l: Call.linked(F1) }
const fewer: { readonly a: typeof all.a } = all
const A1 = Actor.define("adv121a", { methods: { go: { result: Schema.String } } })
const a1 = Actor.implement(A1)({
  methods: { go: Method.implement(A1.methods.go)({ calls: fewer, on: { start: ({ succeed }) => [succeed("started")] } }) }
})
await check("ADV121-1 a linked child the types do not see, with no startWith entry, is a defect naming it (TestRuntime and memory)", async () => {
  const rt = new TestRuntime().register(a1)
  const h = rt.invoke(Actor.idFor(A1)(), A1.methods.go, undefined); rt.run()
  if (JSON.stringify(rt.inbox) !== JSON.stringify([`${h.id} interrupted`])) throw new Error(`TestRuntime answered ${JSON.stringify(rt.inbox)}`)
  if (!rt.defects.some((d) => /the linked child l has no startWith entry/.test(d))) throw new Error(`no defect names the linked child: ${JSON.stringify(rt.defects)}`)
  const logged: Array<string> = []
  const env1 = ShemProvider.host(a1).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(f1))
  const call1 = Effect.exit(Effect.timeout(Actor.client(A1)().go(), "5 seconds"))
  const memory = await capturing(logged, () => Effect.runPromise(call1.pipe(Effect.provide(env1))))
  if (memory._tag !== "Failure") throw new Error(`memory answered ${JSON.stringify(memory)}`)
  if (!logged.some((m) => /the linked child l has no startWith entry/.test(m))) throw new Error(`memory logged no defect naming the linked child: ${JSON.stringify(logged)}`)
})

// ---------------------------------------------------------------- ADV121-2 (noted: undocumented, now documented)
// A call to a `one` slot holding an open request, or under a `Call.many` key holding one, replaces it (engine.ts,
// `Opened`): the earlier request is interrupted (its callee hears so) and, since decision 385, its `response` runs. The guide said
// nothing of it; it now does. Memory and TestRuntime agree.
const Hold = Actor.define("adv121hold", { make: { run: Schema.Number }, methods: { wait: { argument: { ms: Schema.Number }, result: Schema.String }, count: { result: Schema.String } } })
const hold = Actor.implement(Hold)({
  state: Schema.Struct({ heard: Schema.Number, ended: Schema.Number }), on: { start: () => ({ state: { heard: 0, ended: 0 } }), ended: { wait: ({ state, outcome }) => ({ state: Exit.isSuccess(outcome) ? { ...state, ended: state.ended + 1 } : { ...state, heard: state.heard + 1 } }) } },
  methods: {
    wait: Method.implement(Hold.methods.wait)({
      state: Schema.Number, calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => ({ state: argument.ms, do: [request.t({ millis: argument.ms })] }), response: { t: ({ succeed }) => [succeed("ended")] } }
    }),
    count: ({ state, succeed }) => [succeed(`heard=${state.heard} ended=${state.ended}`)]
  }
})
const B2 = Actor.define("adv121busy", { methods: { one: { argument: { run: Schema.Number }, result: Schema.String }, many: { argument: { run: Schema.Number }, result: Schema.String } } })
const b2 = Actor.implement(B2)({
  methods: {
    one: Method.implement(B2.methods.one)({
      state: Schema.Number, calls: { o: Call.one(Hold.methods.wait), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: argument.run, do: [request.o({ ms: 400 }, Actor.idFor(Hold)({ run: argument.run })), request.t({ millis: 100 })] }),
        response: { t: ({ state, request }) => [request.o({ ms: 100 }, Actor.idFor(Hold)({ run: state + 1 }))], o: ({ response, succeed }) => [succeed(outcome(response))] }
      }
    }),
    many: Method.implement(B2.methods.many)({
      state: Schema.Number, calls: { m: Call.many(Hold.methods.wait), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: argument.run, do: [request.m({ ms: 400 }, Actor.idFor(Hold)({ run: argument.run }), { key: "a" }), request.t({ millis: 100 })] }),
        response: { t: ({ state, request }) => [request.m({ ms: 100 }, Actor.idFor(Hold)({ run: state + 1 }), { key: "a" })], m: ({ response, key, succeed }) => [succeed(`${key} ${outcome(response)}`)] }
      }
    })
  }
})
// (since decision 385 the replaced request is heard: its `response` runs, interrupted, and this machine, which ends on
// the first answer it hears, ends there, interrupting the second request too: every request got one response)
const EXPECTED2 = { one: "interrupted | heard=1 ended=0 | heard=1 ended=0", many: "a interrupted | heard=1 ended=0 | heard=1 ended=0" }
await check("ADV121-2 a call to a busy one slot or many key replaces the request there, interrupting its callee (memory and TestRuntime)", async () => {
  const wrong: Array<string> = []
  for (const [which, run] of [["one", 10], ["many", 20]] as const) {
    const memory = await Effect.runPromise(Effect.timeout(Effect.gen(function* () {
      const r = yield* Actor.client(B2)()[which]({ run })
      yield* Effect.sleep("600 millis")
      const first = yield* Actor.client(Hold)({ run }).count()
      const second = yield* Actor.client(Hold)({ run: run + 1 }).count()
      return `${r} | ${first} | ${second}`
    }), "10 seconds").pipe(Effect.provide(ShemProvider.host(b2, hold).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))))
    const rt = new TestRuntime().register(b2).register(hold)
    const h = which === "one" ? rt.invoke(Actor.idFor(B2)(), B2.methods.one, { run }) : rt.invoke(Actor.idFor(B2)(), B2.methods.many, { run })
    for (let i = 0; i < 20; i++) { rt.run(); rt.advance(50) }
    const c1 = rt.invoke(Actor.idFor(Hold)({ run }), Hold.methods.count, undefined), c2 = rt.invoke(Actor.idFor(Hold)({ run: run + 1 }), Hold.methods.count, undefined); rt.run()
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
// under a key that reads as a number ("1"), and a `Call.many` fan-out to 8 actors whose one stuck request is
// interrupted. Memory and TestRuntime give the same answers (Cluster: shem-cluster/test/adversarial121.ts; Cloudflare:
// shem-cloudflare/test/adversarial121.mjs).
const Mo = Actor.define("adv121mo", { methods: {
  modes: { argument: { run: Schema.Number }, result: Schema.String },
  linked: { argument: { run: Schema.Number, ms: Schema.Number, parentMs: Schema.Number }, result: Schema.String },
  fan: { argument: { run: Schema.Number }, result: Schema.String }
} })
const mo = Actor.implement(Mo)({
  methods: {
    modes: Method.implement(Mo.methods.modes)({
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }), calls: { t: Call.one(Timer.Sleep) },
  modes: { idle: Schema.Struct({ n: Schema.Number }), slow: Hold.methods.wait, "0": F1 },
      on: {
        start: ({ argument, enter, request }) => ({ state: { run: argument.run, log: [] }, do: [enter("slow", { ms: 60000 }, Actor.idFor(Hold)({ run: argument.run })), request.t({ millis: 300 })] }),
        response: {
          t: ({ state, enter }) => ({ state: { ...state, log: [...state.log, "t"] }, do: [enter("0", 21)] }),
          slow: ({ state, response, enter, succeed }) => ({ state: { ...state, log: [...state.log, `m:${outcome(response)}`] }, do: [enter("idle", { n: 1 }), succeed([...state.log, `m:${outcome(response)}`].join(" "))] }),
      "0": ({ state, response, enter, succeed }) => ({ state: { ...state, log: [...state.log, `m:${outcome(response)}`] }, do: [enter("idle", { n: 1 }), succeed([...state.log, `m:${outcome(response)}`].join(" "))] })
        }
      }
    }),
    linked: Method.implement(Mo.methods.linked)({
      state: Schema.Struct({ run: Schema.Number, ms: Schema.Number, parentMs: Schema.Number }), calls: { "1": Call.linked(Hold.methods.wait), t: Call.one(Timer.Sleep) },
      startWith: { "1": (argument) => ({ to: Actor.idFor(Hold)({ run: argument.run }), argument: { ms: argument.ms } }) },
      on: {
        start: ({ argument, request }) => ({ state: argument, do: [request.t({ millis: argument.parentMs })] }),
        response: { t: ({ succeed }) => [succeed("parent timer")] },
        stop: ({ reason, succeed }) => reason.kind === "child" ? [succeed("linked child ended")] : []
      }
    }),
    fan: Method.implement(Mo.methods.fan)({
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }), calls: { many: Call.many(Hold.methods.wait) },
      // (it ends once the seven short requests have answered, interrupting the one still open: by their progress, not
      // a timer racing them, which a loaded machine lost on Cloudflare with all eight still open, ticket 541)
      on: {
        start: ({ argument, request }) => ({ state: { run: argument.run, log: [] }, do: [
          ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => request.many({ ms: i === 3 ? 60000 : 50 + i * 20 }, Actor.idFor(Hold)({ run: argument.run * 10 + i }), { key: `k${i}` }))
        ] }),
        response: {
          many: ({ state, response, key, calls, interrupt, succeed }) => {
            const log = [...state.log, `${key}:${outcome(response)}`]
            if (log.length < 7) return { state: { ...state, log } }
            const open = Object.values(calls.many).flatMap((h) => h === undefined ? [] : [h])
            return { state: { ...state, log }, do: [...open.map((h) => interrupt(h)), succeed(`${[...log].sort().join(",")} open=${open.length}`)] }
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
await check("ADV121-3 literal-keyed modes, linked children and a Call.many fan-out answer the same on memory and TestRuntime", async () => {
  const memory = await Effect.runPromise(Effect.timeout(Effect.gen(function* () {
    const c = Actor.client(Mo)()
    const count = (run: number) => Actor.client(Hold)({ run }).count()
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
  const count = (run: number) => { const h = rt.invoke(Actor.idFor(Hold)({ run }), Hold.methods.count, undefined); rt.run(); return said(h) }
  const id = Actor.idFor(Mo)()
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
