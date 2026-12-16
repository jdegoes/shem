/**
 * Property suite: TestRuntime given another definition of a registered actor type's name (pass 118, a type-safety
 * review). On a provider, a client of a definition other than the one hosted under its name is refused: by the types
 * (its evidence is keyed by the definition) and when it runs (`sameDefinition`, internal/launch.ts: "the actor …
 * available here was built from a different definition"). TestRuntime's `create`, `messageClient` and `invoke` take
 * a definition but keep no actor types in their types, and pass 118 found they did not check either: a message client
 * of a definition whose `go` answers a string, over the registered implementation of another definition of that name
 * whose `go` answers a number, answered 42, typed as a string (T1; and G6, as a provider refuses it).
 *
 * Dimensions (decision 289, every combination): the entry (`create`, `messageClient`, `invoke`) and the caller's
 * definition beside the registered one (the same object; another of the same meaning; its result differs; its
 * argument differs; its constructor differs; it has a method more; its result is narrower, `Int` for `Number`).
 * And when the implementation is registered: before the entry is taken, or after it is taken and before it is used
 * (pass 119: a message client made before the registration was checked only when made, against nothing, and later
 * answered the registered definition's 42 typed as a string; for `invoke`, which takes the definition at the call,
 * both timings register before the call). 3 x 7 x 2 = 42 cases.
 *
 * Functions (pass 119): `provide` kept only a function's name, so an implementation of another definition of a name an
 * actor requests ran on that actor's arguments (typed to take a string, it was given a number); a provider's `host`
 * refuses it when its Layer is built (`sameFunction`). Dimensions: the provided definition beside the requested one
 * (the same object; another of the same meaning; its argument differs; its result differs; its error differs; a
 * narrower argument; a narrower result), the order (registered first, or provided first) and where the actor
 * requests it (an invocation's `one`, its `many`, a `modes` case). 7 x 2 x 3 = 42 cases. The oracle: the same object or
 * the same meaning answers the implementation's value; any other is refused by whichever of `register` and `provide`
 * comes second, naming the definition, and nothing runs.
 *
 * The oracle: the same object, or a definition of the same meaning, works, and its call answers the registered
 * implementation's value (for `invoke`, which takes one method, a method of the same meaning in a definition that
 * differs elsewhere); any other is refused when given to the entry, naming the definition, and no value of the
 * registered definition's types ever reaches the caller as the other's.
 *
 * Actor requests (pass 120): an actor's child may name another definition of a registered actor type's name ("calls to
 * other actors by id are not requirements"), which compiles on every provider. A provider's host decodes what comes back through
 * the caller's child's Schemas and what the caller sends through the callee's (host.ts `receive`): an end that does not
 * decode ends the request interrupted, an element that does not decode is dropped, an argument that does not decode
 * ends the call interrupted. TestRuntime decoded through the callee's Schemas only, and the receiving turn crashed.
 * Dimensions: the caller's child's definition beside the registered one (the same object; another of the same meaning;
 * its argument, result, error, emits or receives differs; a narrower result), where the caller requests it (`one`,
 * `many`, a `modes` case) and how the callee ends (success or failure). 8 x 3 x 2 = 48 cases, each run on memory and on
 * TestRuntime. The oracle: TestRuntime answers what memory answers.
 * Creations (pass 120): `Call.one(Actor.create(B2))` with another definition B1 of the name registered. A creation is a
 * requirement, so on a provider the types refuse it; TestRuntime keeps no actor types, and handed B1's `init` (now its `on.start`) the value B2's
 * constructor took (T1). At run time a provider's host decodes the constructor argument through B1's Schema (here the
 * implementations are built loosely, so memory runs it). Dimensions: the creating child's definition beside the registered one (the same object; another of
 * the same meaning; its constructor differs; its constructor is wider, so the value does not fit the registered one; its
 * constructor is narrower) and the site (`one`, `many`, a `modes` case): 5 x 3 = 15 cases on memory and TestRuntime.
 */
import { Effect, Exit, Layer, Option, Schema } from "effect"
import { Actor, Call, Fn, Method, ShemProvider, TestRuntime, Timer } from "../../src/shem/index.js"
import type { Failure } from "./common.js"
import { fail, finish } from "./common.js"
import { combinations, Coverage, dimension, shapePass } from "./shapes.js"

const ENTRIES = ["create", "messageClient", "invoke"] as const
const RELATIONS = ["the same object", "the same meaning", "result differs", "argument differs", "constructor differs", "a method more", "a narrower result"] as const
type Relation = typeof RELATIONS[number]

const Reg = Actor.define("prdefs", { make: Schema.Number, methods: { go: { argument: Schema.Number, result: Schema.Number } } })
const reg = Actor.implement(Reg)({ methods: { go: ({ argument, succeed }) => [succeed(argument + 41)] } })
/** The caller's definition, and an argument of its `go` and of its constructor. */
const callers: Record<Relation, { readonly d: Actor.Definition<"prdefs", any, any>; readonly argument: unknown; readonly make: unknown; readonly same: boolean }> = {
  "the same object": { d: Reg, argument: 1, make: 0, same: true },
  "the same meaning": { d: Actor.define("prdefs", { make: Schema.Number, methods: { go: { argument: Schema.Number, result: Schema.Number } } }), argument: 1, make: 0, same: true },
  "result differs": { d: Actor.define("prdefs", { make: Schema.Number, methods: { go: { argument: Schema.Number, result: Schema.String } } }), argument: 1, make: 0, same: false },
  "argument differs": { d: Actor.define("prdefs", { make: Schema.Number, methods: { go: { argument: Schema.String, result: Schema.Number } } }), argument: "1", make: 0, same: false },
  "constructor differs": { d: Actor.define("prdefs", { make: Schema.String, methods: { go: { argument: Schema.Number, result: Schema.Number } } }), argument: 1, make: "0", same: false },
  "a method more": { d: Actor.define("prdefs", { make: Schema.Number, methods: { go: { argument: Schema.Number, result: Schema.Number }, more: {} } }), argument: 1, make: 0, same: false },
  "a narrower result": { d: Actor.define("prdefs", { make: Schema.Number, methods: { go: { argument: Schema.Number, result: Schema.Int } } }), argument: 1, make: 0, same: false }
}
const TIMINGS = ["registered first", "registered after the entry is taken"] as const
interface Case { readonly entry: typeof ENTRIES[number]; readonly relation: Relation; readonly timing: typeof TIMINGS[number] }
const refusedHere = (e: unknown) => /different definition|not the registered definition's/.test(String(e))

// (the harness reads every caller's definition loosely: the cases' types differ by design, and the oracle reads values)
type Loose = { readonly create: (d: unknown) => (a: unknown) => unknown; readonly messageClient: (d: unknown, id: unknown) => (m: unknown) => Effect.Effect<unknown, unknown>; readonly invoke: (id: unknown, m: unknown, a: unknown) => { readonly id: string } }
const runCase = (cs: Case): Effect.Effect<Failure | undefined> => Effect.gen(function* () {
  const c = callers[cs.relation]
  const rt = new TestRuntime()
  const first = cs.timing === "registered first"
  if (first) rt.register(reg)
  const loose = rt as unknown as Loose
  // (an argument id: one that needs no registration to be made)
  const id = Actor.idFor(Reg)(0)
  let refused = false, answered: unknown, got = false
  // gen-try: the catch is for the entries' synchronous throws (a refused definition); its one yield* is an Effect.exit, which does not fail
  try {
    if (cs.entry === "create") { const make = loose.create(c.d); if (!first) rt.register(reg); make(c.make); rt.run(); got = true; answered = 0 }
    else if (cs.entry === "messageClient") {
      const mc = loose.messageClient(c.d, id)
      if (!first) rt.register(reg)
      const exit = yield* Effect.exit(mc({ _tag: "go", argument: c.argument }))
      if (Exit.isSuccess(exit)) { got = true; answered = exit.value } else return fail(`the call failed: ${String(exit.cause).split("\n")[0]}`)
    } else {
      const methods = (c.d as unknown as { readonly methods: Record<string, unknown> }).methods
      if (!first) rt.register(reg)
      const h = loose.invoke(id, methods.go, c.argument)
      rt.run()
      const line = rt.inbox.find((l) => l.startsWith(`${h.id} = `))
      got = true; answered = line === undefined ? undefined : JSON.parse(line.slice(`${h.id} = `.length))
    }
  } catch (e) { if (refusedHere(e)) refused = true; else return fail(`the entry threw another error: ${String(e)}`) }
  // (`invoke` takes one method: the definitions differing elsewhere hold the same `go`, which it rightly takes)
  const same = c.same || (cs.entry === "invoke" && (cs.relation === "constructor differs" || cs.relation === "a method more"))
  if (same) {
    if (refused) return fail("refused a definition of the registered one's meaning")
    if (cs.entry !== "create" && answered !== 42) return fail(`answered ${JSON.stringify(answered)}, not 42`)
    return undefined
  }
  if (!refused) return fail(`not refused${got ? `: the caller heard ${JSON.stringify(answered)} (${typeof answered})` : ""}`)
  return undefined
}).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case failed: ${String(cause).split("\n")[0]}`))))

const FN_RELATIONS = ["the same object", "the same meaning", "argument differs", "result differs", "error differs", "a narrower argument", "a narrower result"] as const
const ORDERS = ["registered first", "provided first"] as const
const SITES = ["one", "many", "modes case"] as const
interface FnCase { readonly relation: typeof FN_RELATIONS[number]; readonly order: typeof ORDERS[number]; readonly site: typeof SITES[number] }
const Req = Fn.define("prdefsf", { argument: Schema.Number, result: Schema.Number, error: Schema.String })
const provided: Record<FnCase["relation"], { readonly f: Fn.Definition<any>; readonly same: boolean }> = {
  "the same object": { f: Req, same: true },
  "the same meaning": { f: Fn.define("prdefsf", { argument: Schema.Number, result: Schema.Number, error: Schema.String }), same: true },
  "argument differs": { f: Fn.define("prdefsf", { argument: Schema.String, result: Schema.Number, error: Schema.String }), same: false },
  "result differs": { f: Fn.define("prdefsf", { argument: Schema.Number, result: Schema.String, error: Schema.String }), same: false },
  "error differs": { f: Fn.define("prdefsf", { argument: Schema.Number, result: Schema.Number, error: Schema.Number }), same: false },
  "a narrower argument": { f: Fn.define("prdefsf", { argument: Schema.Int, result: Schema.Number, error: Schema.String }), same: false },
  "a narrower result": { f: Fn.define("prdefsf", { argument: Schema.Number, result: Schema.Int, error: Schema.String }), same: false }
}
const Caller = Actor.define("prdefsc", { methods: { go: { result: Schema.Number } } })
const answer = (response: Exit.Exit<number, string>) => Exit.isSuccess(response) && response.value !== undefined ? response.value : -1
const callers2: Record<FnCase["site"], Actor.AnyImplementation<typeof Caller>> = {
  "one": Actor.implement(Caller)({ methods: { go: Method.implement(Caller.methods.go)({
    calls: { f: Call.one(Req) },
    on: { start: ({ request }) => [request.f(1)], response: { f: ({ response, succeed }) => [succeed(answer(response))] } } }) } }),
  "many": Actor.implement(Caller)({ methods: { go: Method.implement(Caller.methods.go)({
    calls: { f: Call.many(Req) },
    on: { start: ({ request }) => [request.f(1)], response: { f: ({ response, succeed }) => [succeed(answer(response))] } } }) } }),
  "modes case": Actor.implement(Caller)({ methods: { go: Method.implement(Caller.methods.go)({
    modes: { f: Req },
    on: { start: ({ enter }) => [enter("f", 1)], response: { f: ({ response, succeed }) => [succeed(answer(response))] } } }) } })
}
const runFnCase = (cs: FnCase): Failure | undefined => {
  const p = provided[cs.relation]
  const run = (x: unknown) => ({ ok: true as const, result: typeof x === "number" ? x + 41 : -2 })
  // (the harness provides every relation's definition loosely: the cases' types differ by design)
  const loose = (rt: TestRuntime) => rt as unknown as { readonly provide: (f: unknown, run: unknown) => TestRuntime }
  let refused = false, heard: string | undefined
  try {
    const rt = new TestRuntime()
    if (cs.order === "registered first") loose(rt.register(callers2[cs.site])).provide(p.f, run)
    else loose(rt).provide(p.f, run).register(callers2[cs.site])
    const h = rt.invoke(Actor.idFor(Caller)(), Caller.methods.go, undefined); rt.run()
    heard = rt.inbox.find((l) => l.startsWith(`${h.id} `))
  } catch (e) { if (/different definition/.test(String(e))) refused = true; else return fail(`threw another error: ${String(e)}`) }
  if (p.same) {
    if (refused) return fail("refused a definition of the requested one's meaning")
    return heard?.endsWith(" = 42") ? undefined : fail(`heard ${JSON.stringify(heard)}, not 42`)
  }
  return refused ? undefined : fail(`not refused: the caller heard ${JSON.stringify(heard)}`)
}

const REQ_RELATIONS = ["the same object", "the same meaning", "argument differs", "result differs", "error differs", "emits differs", "receives differs", "a narrower result"] as const
const ENDINGS = ["success", "failure"] as const
interface ReqCase { readonly relation: typeof REQ_RELATIONS[number]; readonly site: typeof SITES[number]; readonly ending: typeof ENDINGS[number] }
const N = Schema.Number, S = Schema.String
const Callee = Actor.define("prdefsq", { methods: { go: { argument: N, result: N, error: S, emits: N, receives: N } } })
// (emits its argument, then ends on the element it hears: 0 fails, another succeeds with it + 40; or after 50 ms, -1)
const callee = Actor.implement(Callee)({ methods: { go: Method.implement(Callee.methods.go)({
  calls: { t: Call.one(Timer.Sleep) },
  on: {
    start: ({ argument: state, emit, request }) => [emit(state), request.t({ millis: 50 })],
    received: ({ element, succeed, fail }) => [element === 0 ? fail("zero") : succeed(element + 40)],
    response: { t: ({ succeed }) => [succeed(-1)] }
  }
}) } })
const nums = (e: ReqCase["ending"]) => e === "success" ? 2 : 0
const views: Record<ReqCase["relation"], { readonly d: Actor.Definition<"prdefsq", any, any>; readonly argument: unknown; readonly element: (ending: ReqCase["ending"]) => unknown }> = {
  "the same object": { d: Callee, argument: 1, element: nums },
  "the same meaning": { d: Actor.define("prdefsq", { methods: { go: { argument: N, result: N, error: S, emits: N, receives: N } } }), argument: 1, element: nums },
  "argument differs": { d: Actor.define("prdefsq", { methods: { go: { argument: S, result: N, error: S, emits: N, receives: N } } }), argument: "1", element: nums },
  "result differs": { d: Actor.define("prdefsq", { methods: { go: { argument: N, result: S, error: S, emits: N, receives: N } } }), argument: 1, element: nums },
  "error differs": { d: Actor.define("prdefsq", { methods: { go: { argument: N, result: N, error: N, emits: N, receives: N } } }), argument: 1, element: nums },
  "emits differs": { d: Actor.define("prdefsq", { methods: { go: { argument: N, result: N, error: S, emits: S, receives: N } } }), argument: 1, element: nums },
  "receives differs": { d: Actor.define("prdefsq", { methods: { go: { argument: N, result: N, error: S, emits: N, receives: S } } }), argument: 1, element: (e) => String(nums(e)) },
  "a narrower result": { d: Actor.define("prdefsq", { methods: { go: { argument: N, result: Schema.Int, error: S, emits: N, receives: N } } }), argument: 1, element: nums }
}
const Requester = Actor.define("prdefsr", { methods: { go: { result: Schema.String } } })
const summary = (n: number, response: Exit.Exit<unknown, unknown>) =>
  `${n} elements, ${Exit.isSuccess(response) ? `ok ${JSON.stringify(response.value)}` : Exit.hasInterrupts(response) ? "interrupted" : `failed ${JSON.stringify(Option.getOrUndefined(Exit.findErrorOption(response)))}`}`
/** The requester for a case (built loosely: each view's types differ by design, and the oracle compares values). */
const requesterOf = (cs: ReqCase): Actor.AnyImplementation<typeof Requester> => {
  const v = views[cs.relation]
  const L = { one: Call.one, many: Call.many, handled: Call.handled, implement: Method.implement } as unknown as { readonly one: (x: unknown) => unknown; readonly many: (x: unknown) => unknown; readonly handled: (m: unknown, o: unknown) => unknown; readonly implement: (m: unknown) => (o: unknown) => unknown }
  const req = L.handled((v.d.methods as Record<string, unknown>).go, { on: { start: ({ callee: h, send }: any) => [send(h, v.element(cs.ending))] } })
  const to = Actor.idFor(Callee)()
  // (the site: a call, `one` or `many`, named c; or a mode that is the call, named q)
  const parts = cs.site === "one" ? { calls: { c: L.one(req) } } : cs.site === "many" ? { calls: { c: L.many(req) } } : { modes: { q: req } }
  const k = cs.site === "modes case" ? "q" : "c"
  return (Actor.implement(Requester) as unknown as (o: unknown) => Actor.AnyImplementation<typeof Requester>)({ methods: { go: L.implement(Requester.methods.go)({
    state: Schema.Number, ...parts,
    on: {
      start: ({ request, enter }: any) => ({ state: 0, do: [cs.site === "modes case" ? enter("q", v.argument, to) : request.c(v.argument, to)] }),
      emitted: { [k]: ({ state }: any) => ({ state: state + 1 }) },
      response: { [k]: ({ state, response, succeed }: any) => [succeed(summary(state, response))] }
    }
  }) } })
}
// (the cases' implementations are built loosely, so their requests are unknown to the types: hosted as they are)
const hosted = (a: Actor.AnyImplementation<any>, b: Actor.AnyImplementation<any>) =>
  (ShemProvider.host(a, b) as unknown as Layer.Layer<any, never, ShemProvider.ShemProvider>).pipe(Layer.provideMerge(ShemProvider.memory))
const runReqCase = (cs: ReqCase): Effect.Effect<Failure | undefined> => Effect.gen(function* () {
  const requester = requesterOf(cs)
  const memory = yield* Actor.client(Requester)().go().pipe(
    Effect.timeout("5 seconds"), Effect.provide(hosted(requester, callee)), Effect.exit)
  if (!Exit.isSuccess(memory)) return fail(`on memory the call failed: ${String(memory.cause).split("\n")[0]}`)
  const rt = new TestRuntime().register(requester).register(callee)
  const h = rt.invoke(Actor.idFor(Requester)(), Requester.methods.go, undefined); rt.run(); rt.advance(100)
  const heard = rt.inbox.filter((l) => l.startsWith(`${h.id} `)).map((l) => l.slice(h.id.length + 1))
  return JSON.stringify(heard) === JSON.stringify([`= ${JSON.stringify(memory.value)}`]) ? undefined : fail(`memory answered ${JSON.stringify(memory.value)}, TestRuntime ${JSON.stringify(heard)}`)
}).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case failed: ${String(cause).split("\n")[0]}`))))

const CREATE_RELATIONS = ["the same object", "the same meaning", "constructor differs", "a wider constructor", "a narrower constructor"] as const
interface CreateCase { readonly relation: typeof CREATE_RELATIONS[number]; readonly site: typeof SITES[number] }
const Made = Actor.define("prdefsm", { make: { n: Schema.Int }, methods: { get: { result: Schema.String } } })
const made = Actor.implement(Made)({ state: Schema.String, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument: { n } }) => ({ state: `${typeof n} ${n}` }) } })
const makers: Record<CreateCase["relation"], { readonly d: Actor.Definition<"prdefsm", any, any>; readonly make: unknown }> = {
  "the same object": { d: Made, make: { n: 1 } },
  "the same meaning": { d: Actor.define("prdefsm", { make: { n: Schema.Int }, methods: { get: { result: Schema.String } } }), make: { n: 1 } },
  "constructor differs": { d: Actor.define("prdefsm", { make: { n: Schema.String }, methods: { get: { result: Schema.String } } }), make: { n: "abc" } },
  "a wider constructor": { d: Actor.define("prdefsm", { make: { n: Schema.Number }, methods: { get: { result: Schema.String } } }), make: { n: 1.5 } },
  "a narrower constructor": { d: Actor.define("prdefsm", { make: { n: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 })) }, methods: { get: { result: Schema.String } } }), make: { n: 2 } }
}
const Creator = Actor.define("prdefsk", { methods: { go: { result: Schema.String } } })
const creatorOf = (cs: CreateCase): Actor.AnyImplementation<typeof Creator> => {
  const m = makers[cs.relation]
  const L = { one: Call.one, many: Call.many, implement: Method.implement } as unknown as { readonly one: (x: unknown) => unknown; readonly many: (x: unknown) => unknown; readonly implement: (m: unknown) => (o: unknown) => unknown }
  const create = Actor.create(m.d) as unknown
  // (the site: a call, `one` or `many`, named c; or a mode that is the creation, named q)
  const parts = cs.site === "modes case" ? { calls: { g: L.one(Made.methods.get) }, modes: { q: create } }
    : { calls: { c: cs.site === "one" ? L.one(create) : L.many(create), g: L.one(Made.methods.get) } }
  const k = cs.site === "modes case" ? "q" : "c"
  return (Actor.implement(Creator) as unknown as (o: unknown) => Actor.AnyImplementation<typeof Creator>)({ methods: { go: L.implement(Creator.methods.go)({
    ...parts,
    on: {
      start: ({ request, enter }: any) => [cs.site === "modes case" ? enter("q", m.make) : request.c(m.make)],
      response: {
        [k]: ({ response, request, succeed }: any) => Exit.isSuccess(response) ? [request.g(undefined, response.value)] : [succeed(`create: ${summary(0, response)}`)],
        g: ({ response, succeed }: any) => [succeed(`get: ${summary(0, response)}`)]
      }
    }
  }) } })
}
const runCreateCase = (cs: CreateCase): Effect.Effect<Failure | undefined> => Effect.gen(function* () {
  const creator = creatorOf(cs)
  const memory = yield* Actor.client(Creator)().go().pipe(
    Effect.timeout("5 seconds"), Effect.provide(hosted(creator, made)), Effect.exit)
  if (!Exit.isSuccess(memory)) return fail(`on memory the call failed: ${String(memory.cause).split("\n")[0]}`)
  const rt = new TestRuntime().register(creator).register(made)
  const h = rt.invoke(Actor.idFor(Creator)(), Creator.methods.go, undefined); rt.run()
  const heard = rt.inbox.filter((l) => l.startsWith(`${h.id} `)).map((l) => l.slice(h.id.length + 1))
  return JSON.stringify(heard) === JSON.stringify([`= ${JSON.stringify(memory.value)}`]) ? undefined : fail(`memory answered ${JSON.stringify(memory.value)}, TestRuntime ${JSON.stringify(heard)}`)
}).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case failed: ${String(cause).split("\n")[0]}`))))

finish(Effect.gen(function* () {
  const fdims = [dimension("provided definition", FN_RELATIONS), dimension("order", ORDERS), dimension("site", SITES)]
  const fcov = new Coverage("runtime-definitions-functions", fdims)
  yield* shapePass<FnCase, never>("runtime-definitions: TestRuntime refuses a function implementation of another definition of a name an actor requests, and takes one of the same meaning", fcov, combinations(fdims),
    (row): FnCase => ({ relation: row["provided definition"] as FnCase["relation"], order: row["order"] as FnCase["order"], site: row["site"] as FnCase["site"] }), runFnCase, (x) => `${x.relation} / ${x.order} / ${x.site}`)
  fcov.report()
  const dims = [dimension("entry", ENTRIES), dimension("caller's definition", RELATIONS), dimension("registration", TIMINGS)]
  const cov = new Coverage("runtime-definitions", dims)
  yield* shapePass("runtime-definitions: TestRuntime refuses another definition of a registered name, as a provider's clients do, and takes one of the same meaning", cov, combinations(dims),
    (row): Case => ({ entry: row["entry"] as Case["entry"], relation: row["caller's definition"] as Relation, timing: row["registration"] as Case["timing"] }), runCase, (x) => `${x.entry} / ${x.relation} / ${x.timing}`)
  cov.report()
  const rdims = [dimension("caller's child's definition", REQ_RELATIONS), dimension("site", SITES), dimension("ending", ENDINGS)]
  const rcov = new Coverage("runtime-definitions-requests", rdims)
  yield* shapePass("runtime-definitions: an actor's request to another definition of a registered name ends on TestRuntime as on memory", rcov, combinations(rdims),
    (row): ReqCase => ({ relation: row["caller's child's definition"] as ReqCase["relation"], site: row["site"] as ReqCase["site"], ending: row["ending"] as ReqCase["ending"] }), runReqCase, (x) => `${x.relation} / ${x.site} / ${x.ending}`)
  rcov.report()
  const cdims = [dimension("creating child's definition", CREATE_RELATIONS), dimension("site", SITES)]
  const ccov = new Coverage("runtime-definitions-creations", cdims)
  yield* shapePass("runtime-definitions: an actor's creation through another definition of a registered name starts on TestRuntime as on memory", ccov, combinations(cdims),
    (row): CreateCase => ({ relation: row["creating child's definition"] as CreateCase["relation"], site: row["site"] as CreateCase["site"] }), runCreateCase, (x) => `${x.relation} / ${x.site}`)
  ccov.report()
}))
