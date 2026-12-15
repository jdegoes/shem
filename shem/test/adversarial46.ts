/**
 * Adversarial regressions, pass 46: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Call, Mode } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV46-1
// Pass 45 drops a removed node's requests only when it is removed in the SAME turn that made them (engine.ts
// `outputs`, case "del"). A request still waiting in the opening queue of one processing (host.ts `process`;
// runtime.ts `opening`) is begun if SOME node is at its requester's path. Here one turn makes request `a` and
// enters mode x (1), whose start makes request r. `a`'s opening turn emits, and the parent re-enters x (2): the
// first mode is replaced at the same path. Its request r (n = 1) is still sent and opens under the second mode,
// which never made it.
const Ping = Fn.define("adv46.ping", { argument: { n: Schema.Number } })
const X = Mode.make({
  argument: Schema.Number, state: Schema.Number, calls: { r: Call.many(Ping) },
  on: { start: ({ argument, request }: any) => ({ state: argument, do: [request.r({ n: argument })] }) }
} as never)
const Kick = Fn.define("adv46.kick", {})
const Again = Actor.define("adv46again", { methods: { go: {} } })
const again = Actor.implement(Again)({
  calls: { a: Call.one(Call.handled(Kick as never, { emit: Schema.Number, on: { start: ({ emit }: any) => [emit(2)] } } as never)) },
  modes: { x: X } as never,
  methods: { go: ({ request, enter }: any) => [request.a(undefined), enter("x", 1)] },
  on: { emitted: { a: ({ enter, element }: any) => [enter("x", element)] } }
} as never)
const adv1 = check("ADV46-1 a request made by a mode replaced before the request opens (a later turn of the same processing) is not sent (TestRuntime and memory)", Effect.gen(function* () {
  const pings: Array<number> = []
  const rt = new TestRuntime().register(again as never)
    .provide(Ping as never, ((a: { n: number }) => { pings.push(a.n); return { ok: true, result: undefined } }) as never)
    .provide(Kick as never, (() => ({ ok: true, result: undefined })) as never)
  yield* Effect.exit((rt.messageClient(Again as never, Actor.idFor(Again)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<unknown, unknown>)
  rt.run()
  const memPings: Array<number> = []
  const ping = Fn.implement(Ping)(({ n }) => Effect.sync(() => { memPings.push(n) }))
  const kick = Fn.implement(Kick)(() => Effect.never)
  yield* (Effect.gen(function* () {
    const c = Actor.client(Again)()
    yield* Effect.exit((c as any).go() as Effect.Effect<unknown, unknown>)
    yield* Effect.sleep("100 millis")
  }).pipe(Effect.provide(ShemProvider.host(again as never).pipe(Layer.provide(Layer.mergeAll(ping, kick)), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<void>)
  assert.deepEqual({ rt: [...pings].sort(), mem: [...memPings].sort() }, { rt: [2], mem: [2] })
}) as never)

// ---------------------------------------------------------------- ADV46-2
// Pass 45 encodes a triggered call through the definition an `Actor.idFor` id carries in a non-enumerable
// symbol (actor.ts `withDefinition`). An id kept in state keeps that symbol while its actor stays in memory
// (the host's state is never round-tripped), but a restored actor decodes its state through `idSchema`, a plain
// Struct, and the symbol is gone. So the same triggered call behaves differently before and after a restart:
// before, `{ a: undefined }` goes through the Schema (null) and runs; after, it goes as plain JSON (the key
// dropped), the callee's decode fails, and the call is lost.
const Notes = Actor.define("adv46notes", { methods: { opt: { argument: { a: Schema.UndefinedOr(Schema.Number) } }, seen: { result: Schema.Array(Schema.String) } } })
const notes = Actor.implement(Notes)({
  state: Schema.Array(Schema.String),
  methods: {
    opt: ({ state, argument }: any) => ({ state: [...state, `opt ${argument.a}`] }),
    seen: ({ state, succeed }: any) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }) }
} as never)
const Keeper = Actor.define("adv46keeper", { methods: { poke: {} } })
const keeper = Actor.implement(Keeper)({
  state: Schema.Struct({ to: Actor.idSchema(Notes) }),
  calls: { opt: Call.one(Notes.methods.opt) },
  methods: { poke: ({ request, state, trigger }: any) => [trigger.opt({ a: undefined }, state.to)] },
  on: { start: () => ({ state: { to: Actor.idFor(Notes)() } }) }
} as never)
const adv2 = check("ADV46-2 persistent: a triggered call through an argument id kept in state encodes the same after a restart as before it", Effect.gen(function* () {
  const saved = new Map<string, string>()
  let clients: string | undefined
  const disk = Layer.succeed(ShemProvider.Store, {
    save: (id: string, snap: string) => Effect.sync(() => { saved.set(id, snap) }), load: (id: string) => saved.get(id), ids: () => [...saved.keys()],
    saveClients: (json: string) => Effect.sync(() => { clients = json }), loadClients: () => clients
  })
  const boot = () => ShemProvider.host(notes as never, keeper as never).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(disk))
  const poke = Effect.gen(function* () {
    yield* (Actor.client(Keeper)() as any).poke() as Effect.Effect<unknown>
    yield* Effect.sleep("100 millis")
    return yield* (Actor.client(Notes)() as any).seen() as Effect.Effect<ReadonlyArray<string>>
  })
  const before = yield* (poke.pipe(Effect.provide(boot())) as Effect.Effect<ReadonlyArray<string>>)
  const after = yield* (poke.pipe(Effect.provide(boot())) as Effect.Effect<ReadonlyArray<string>>)
  assert.deepEqual({ before, after }, { before: ["opt undefined"], after: ["opt undefined", "opt undefined"] })
}) as never)

// ---------------------------------------------------------------- ADV46-3
// Pass 45 encodes a triggered request's argument through the Schema its client knew (`request(F)`), on a
// provider's host (host.ts `plan`): one that does not encode is a defect, and the request is dropped. TestRuntime
// (runtime.ts `process`) passes a triggered request's argument through only a child's target Schema, which a
// triggered request has none of, so it ignores `argumentSchema`: its function stand-in runs with an argument the
// Schema refuses (1.5 for a `Schema.Int`), and with undeclared keys a provider's wire drops.
const Count = Fn.define("adv46.count", { argument: { n: Schema.Int } })
const Fire = Actor.define("adv46fire", { methods: { go: { argument: Schema.Number } } })
const fire = Actor.implement(Fire)({
  // (the child only makes the function's implementation reach a provider's host: the call is triggered)
  calls: { c: Call.one(Count) },
  methods: { go: ({ request, argument, trigger }: any) => [trigger.c({ n: argument, extra: true })] }
} as never)
const adv3 = check("ADV46-3 TestRuntime: a triggered function call's argument goes through the function's Schema, as on memory", Effect.gen(function* () {
  const seen: Array<string> = []
  const rt = new TestRuntime().register(fire as never)
    .provide(Count as never, ((a: unknown) => { seen.push(JSON.stringify(a)); return { ok: true, result: undefined } }) as never)
  for (const n of [1.5, 2]) yield* Effect.exit((rt.messageClient(Fire as never, Actor.idFor(Fire)() as never) as any)({ _tag: "go", argument: n }) as Effect.Effect<unknown, unknown>)
  rt.run()
  const memSeen: Array<string> = []
  const count = Fn.implement(Count)((a) => Effect.sync(() => { memSeen.push(JSON.stringify(a)) }))
  yield* (Effect.gen(function* () {
    const c = Actor.client(Fire)()
    for (const n of [1.5, 2]) yield* Effect.exit((c as any).go(n) as Effect.Effect<unknown, unknown>)
    yield* Effect.sleep("100 millis")
  }).pipe(Effect.provide(ShemProvider.host(fire as never).pipe(Layer.provide(count), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<void>)
  assert.deepEqual({ rt: seen, mem: memSeen }, { rt: memSeen, mem: memSeen })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
