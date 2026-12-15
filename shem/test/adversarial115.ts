/**
 * Adversarial checks, pass 115 (runtime). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits
 * non-zero. Public API only (decision 297).
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { Actor, Invocation, ShemProvider, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])

// ---------------------------------------------------------------- ADV115-1 (G5)
// After a restart, an actor's pending request is re-sent (at least once) to its callee, which still serves it and
// ignores it (host.ts `receive`). When the store refused the turn of that re-sent invoke, `LocalSystem.deliver`
// answered the caller "interrupted", as for a first invoke never applied, though the callee went on serving the
// invocation: the caller's request ended interrupted, and the callee's elements and success after it were dropped.
// Found by `properties/faults.ts` (seed pass115: "memory-durable, cannot list ids / refuse / restart / between save
// and send"). A refused turn of an invocation already applied is now held and retried, as other wires are.
const B = Actor.define("adv115b", { methods: { watch: { emits: Schema.Number, result: Schema.String } } })
const b = Actor.implement(B)({
  methods: {
    watch: Method.implement(B.methods.watch)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ emit, request }) => [emit(1), request.t({ millis: 700 })], response: { t: ({ emit, succeed }) => [emit(2), succeed("done")] } }
    })
  }
})
const A = Actor.define("adv115a", { methods: { go: { result: Schema.String } } })
const a = Actor.implement(A)({
  methods: {
    go: Method.implement(A.methods.go)({
      state: Schema.Array(Schema.Number), calls: { w: Call.one(B.methods.watch) },
      on: {
        start: ({ request }) => ({ state: [], do: [request.w(undefined, Actor.idFor(B)())] }),
        emitted: { w: ({ state, element }) => ({ state: [...state, element] }) },
        response: { w: ({ state, response, succeed }) => [succeed(`${JSON.stringify(state)} ${Exit.isSuccess(response) ? response.value : Exit.hasInterrupts(response) ? "interrupted" : "failed"}`)] }
      }
    })
  }
})
const adv1 = (lists: boolean) => Effect.gen(function* () {
  const m = new Map<string, string>()
  let clients: string | undefined
  const st = { armed: false, refused: 0 }
  const store: ShemProvider.Store["Service"] = {
    save: (k, v) => Effect.sync(() => { if (st.armed && k.startsWith("adv115b/")) { st.armed = false; st.refused++; throw new Error("the store is busy") } m.set(k, v) }),
    load: (k) => m.get(k), remove: (k) => Effect.sync(() => { m.delete(k) }),
    ...(lists ? { ids: () => [...m.keys()] } : {}),
    saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients
  }
  const env = ShemProvider.host(a, b).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const first = yield* Scope.make()
  const ctx1 = yield* Layer.buildWithScope(env, first)
  const receipt = yield* Effect.provide(Actor.client(A)().go.submit(), ctx1)
  yield* Effect.sleep("200 millis")
  yield* Scope.close(first, Exit.void)
  // (a restart: the first turn of B after it, applying A's re-sent request, is refused once)
  st.armed = true
  const second = yield* Scope.make()
  const ctx2 = yield* Layer.buildWithScope(env, second)
  // (a store that cannot list its ids resumes A when first used: a call to it)
  const heard = yield* Effect.provide(Effect.flatMap(Invocation.attach(A)(receipt), (call) => call), ctx2)
  yield* Scope.close(second, Exit.void)
  assert.equal(st.refused, 1, "the control: the store refused one turn of B after the restart")
  assert.equal(heard, "[1,2] done", "A's request to B")
})

await Effect.runPromise(Effect.gen(function* () {
  for (const lists of [true, false])
    yield* check(`ADV115-1 a request re-sent after a restart, whose turn at its callee the store refused, still ends with the callee's outcome (store ${lists ? "listing" : "not listing"} its ids)`, adv1(lists))
}))
if (failed) process.exit(1)
