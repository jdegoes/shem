/**
 * Adversarial checks, pass 125: parity for the Cluster finding (shem-cluster/test/adversarial125.ts, ADV125-C1). On
 * Effect Cluster a send whose save the message storage refused once (an actor's triggered request or request, a call
 * from Effect code) was not sent again while the runner lived. On SQLite, with the store refusing the receiver's turn
 * once, the same sends must still be applied, once, on the running provider. Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import { Context, Effect, Exit, Layer, Schema, Scope } from "effect"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, ShemProvider, Call, Method } from "../src/shem/index.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: () => Promise<void>) => body().then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

const Note = Actor.define("adv125note", { make: { r: Schema.String }, methods: { note: { argument: { n: Schema.Number } }, echo: { argument: { n: Schema.Number }, result: Schema.Number }, get: { result: Schema.Number } } })
const note = Actor.implement(Note)({
  state: Schema.Number, methods: {
    note: ({ state, argument }) => ({ state: state + argument.n }),
    echo: ({ state, argument, succeed }) => ({ state: state + argument.n, do: [succeed(argument.n)] }),
    get: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const Poker = Actor.define("adv125poker", { make: { r: Schema.String }, methods: { poke: { argument: { n: Schema.Number } }, ask: { result: Schema.Number } } })
const poker = Actor.implement(Poker)({
  calls: { note: Call.one(Note.methods.note) },
  methods: {
    poke: ({ argument, request, trigger }) => [trigger.note({ n: argument.n }, Actor.idFor(Note)({ r: "n" }))],
    ask: Method.implement(Poker.methods.ask)({
      calls: { e: Call.one(Note.methods.echo) },
      on: { start: ({ request }) => [request.e({ n: 7 }, Actor.idFor(Note)({ r: "n" }))], response: { e: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})

type How = "trigger" | "request" | "outside"
const refusedOnce = (how: How) => Effect.runPromise(Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-adv125-"))
  const storeScope = yield* Scope.make()
  const store = yield* Layer.buildWithScope(ShemProvider.sqliteStore(join(dir, "shem.db")), storeScope)
  const inner = Context.get(store, ShemProvider.Store)
  const refuse = { next: false }
  const refusing: ShemProvider.Store["Service"] = { ...inner, save: (id, v) => Effect.suspend(() => { if (refuse.next && id.startsWith("adv125note/")) { refuse.next = false; throw new Error("the store refused the save") } return inner.save(id, v) }) }
  const env = ShemProvider.host(note, poker).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, refusing)))
  const scope = yield* Scope.make()
  const ctx = (yield* Layer.buildWithScope(env as unknown as Layer.Layer<never>, scope)) as Context.Context<never>
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const get = Actor.client(Note)({ r: "n" }).get()
  yield* inCtx(get)
  refuse.next = true
  let answered: string | undefined
  if (how === "trigger") yield* inCtx(Actor.client(Poker)({ r: "p" }).poke.trigger({ n: 7 }))
  else {
    const got = yield* Effect.exit(Effect.timeout(inCtx(how === "request" ? Actor.client(Poker)({ r: "p" }).ask()
      : Actor.client(Note)({ r: "n" }).echo({ n: 7 })), "5 seconds"))
    answered = Exit.isSuccess(got) ? String(got.value) : String(got.cause).split("\n")[0]
  }
  let held = -1
  // (each read with a timeout: a delivery held after a refused turn is retried on an unref'd timer, so with nothing else
  // pending Node would exit mid-read; noted, pass 125)
  for (let i = 0; i < 20; i++) {
    yield* Effect.sleep("100 millis")
    const g = yield* Effect.exit(Effect.timeout(inCtx(get), "2 seconds"))
    if (Exit.isSuccess(g)) held = g.value
    if (held === 7 && i >= 3) break
  }
  yield* Scope.close(scope, Exit.void)
  yield* Scope.close(storeScope, Exit.void)
  rmSync(dir, { recursive: true, force: true })
  return { answered, held }
}) as Effect.Effect<{ answered: string | undefined; held: number }, unknown>)

for (const how of ["trigger", "request", "outside"] as const) {
  await check(`ADV125-1 SQLite: ${how === "trigger" ? "a triggered request" : how === "request" ? "an actor's request" : "a call from Effect code"} whose receiver's turn the store refuses once`, async () => {
    const { answered, held } = await refusedOnce(how)
    console.log(`# ${how}: answered ${answered ?? "(nothing to answer)"}, the note holds ${held}`)
    // (a call whose turn the store refused may end interrupted, as documented; one that answers must be kept, once)
    if (answered === "7" && held !== 7) throw new Error(`the ${how} answered 7, and the note holds ${held}`)
    if (answered === undefined && held !== 7) throw new Error(`the triggered request was not applied once: the note holds ${held}`)
    if (answered !== undefined && answered !== "7" && held > 0) throw new Error(`the ${how} did not answer (${answered}) and the note holds ${held}`)
    if (answered !== undefined && answered.includes("TimeoutError")) throw new Error(`the ${how} hung`)
  })
}

if (failed) process.exitCode = 1
