/**
 * Adversarial checks, pass 124: parity for the Cluster finding (shem-cluster/test/adversarial124.ts, ADV124-C2). On
 * Effect Cluster a creation, trigger, triggerAt or submit whose save the message storage refused answered as if kept,
 * and was lost. On SQLite, with the store refusing the operation's first save, an operation that answers must be kept
 * (applied once by a new provider over the store); a submit's refused save is its invocation's turn, so its receipt
 * must end (it ends interrupted, as a call whose turn the store refused), before and after a restart, and not hang. Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import { Context, Effect, Exit, Layer, Schema, Scope } from "effect"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Invocation, ShemProvider } from "../src/shem/index.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: () => Promise<void>) => body().then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

const Note = Actor.define("adv124note", { make: { r: Schema.String }, methods: { note: { argument: { n: Schema.Number } }, get: { result: Schema.Number } } })
const note = Actor.implement(Note)({
  state: Schema.Number, methods: { note: ({ state, argument }) => ({ state: state + argument.n }), get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})

type Op = "create" | "trigger" | "triggerAt" | "submit"
/** The operation with the store refusing its first save; then, on a new provider over the store, what the note holds. */
const refused = (op: Op) => Effect.runPromise(Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-adv124-"))
  const storeScope = yield* Scope.make()
  const store = yield* Layer.buildWithScope(ShemProvider.sqliteStore(join(dir, "shem.db")), storeScope)
  const inner = Context.get(store, ShemProvider.Store)
  const refuse = { next: false }
  const refusing: ShemProvider.Store["Service"] = { ...inner, save: (id, v) => Effect.suspend(() => { if (refuse.next) { refuse.next = false; throw new Error("the store refused the save") } return inner.save(id, v) }) }
  const env = ShemProvider.host(note).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, refusing)))
  let scope = yield* Scope.make()
  let ctx = (yield* Layer.buildWithScope(env as unknown as Layer.Layer<never>, scope)) as Context.Context<never>
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  yield* inCtx(Actor.client(Note)({ r: "n" }).get())
  let made: Actor.Client<typeof Note> | undefined
  // (a receipt given: how to attach it)
  let attachIt: (() => Effect.Effect<unknown, unknown, any>) | undefined
  refuse.next = true
  const acked = yield* Effect.exit(Effect.timeout(inCtx(op === "create" ? Effect.map(Actor.create(Note)({ r: "c" }), (c) => { made = c })
    : Effect.suspend(() => { const c = Actor.client(Note)({ r: "n" }); return op === "trigger" ? c.note.trigger({ n: 3 })
      : op === "triggerAt" ? c.note.triggerAt(new Date(Date.now() + 200), { n: 3 }) : Effect.map(c.note.submit({ n: 3 }), (r) => { attachIt = () => Effect.flatMap(Invocation.attach(Note)(r), (call) => call) }) })), "3 seconds"))
  yield* Effect.sleep("300 millis")
  // (a receipt given: its end, on this provider)
  const r0 = attachIt
  const before = r0 === undefined ? undefined : yield* Effect.exit(Effect.timeout(inCtx(r0()), "2 seconds"))
  yield* Scope.close(scope, Exit.void)
  scope = yield* Scope.make()
  ctx = (yield* Layer.buildWithScope(env as unknown as Layer.Layer<never>, scope)) as Context.Context<never>
  let held = -1
  for (let i = 0; i < 12 && held !== 3; i++) {
    yield* Effect.sleep("50 millis")
    if (op === "create") {
      const m = made
      if (m === undefined) break
      const got = yield* Effect.exit(Effect.timeout(inCtx(Effect.suspend(() => { const c = Actor.fromId(Note)(Actor.idOf(m)); return Effect.andThen(c.note({ n: 3 }), c.get()) })), "2 seconds"))
      held = Exit.isSuccess(got) ? got.value : -2
    } else held = yield* inCtx(Actor.client(Note)({ r: "n" }).get())
  }
  const after = r0 === undefined ? undefined : yield* Effect.exit(Effect.timeout(inCtx(r0()), "2 seconds"))
  const ended = (e: Exit.Exit<unknown, unknown> | undefined) => e !== undefined && !(Exit.isFailure(e) && String(e.cause).includes("TimeoutError"))
  if (r0 !== undefined) console.log(`# the receipt ended ${String(before).split("\n")[0]} before the restart, ${String(after).split("\n")[0]} after`)
  yield* Scope.close(scope, Exit.void)
  yield* Scope.close(storeScope, Exit.void)
  rmSync(dir, { recursive: true, force: true })
  return { acked: Exit.isSuccess(acked) ? "success" : String(acked.cause).split("\n")[0]!, held, receiptEnds: r0 === undefined ? undefined : ended(before) && ended(after) }
}) as Effect.Effect<{ acked: string; held: number; receiptEnds: boolean | undefined }, unknown>)

for (const op of ["create", "trigger", "triggerAt", "submit"] as const) {
  await check(`ADV124-1 SQLite: a ${op} whose save the store refuses answers only if kept`, async () => {
    const { acked, held, receiptEnds } = await refused(op)
    console.log(`# ${op}: answered ${acked}, the note holds ${held}`)
    if (op === "submit" && acked === "success") { if (held !== 3 && receiptEnds !== true) throw new Error(`the submit answered, the note holds ${held}, and its receipt does not end`) }
    else if (acked === "success" && held !== 3) throw new Error(`the ${op} answered, and the note holds ${held}`)
  })
}

if (failed) process.exitCode = 1
