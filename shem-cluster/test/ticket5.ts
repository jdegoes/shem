/**
 * Ticket 5, Cluster's part: a runner's HTTP port (`host({ http })`) serves the whole client API, so Effect code
 * elsewhere, through `Http.provider` and Node's own `fetch`, creates actors, submits and re-attaches by receipt, and
 * calls methods that receive (what it sends streaming while the answer does), as on memory. Methods that receive were
 * refused (400), and `Http.provider` had no creation or receipts. A real socket runner, in this process, on a SQLite
 * file in a temporary directory. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Deferred, Effect, Exit, Layer, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, Invocation, ShemProvider, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket5-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const Counter = Actor.define("t5counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    feed: { argument: { scale: Schema.Number }, receives: Schema.Number, emits: Schema.Number, result: Schema.Number }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    count: Method.implement(Counter.methods.count)({ on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] } }),
    feed: Method.implement(Counter.methods.feed)({
      state: Schema.Struct({ scale: Schema.Number, sum: Schema.Number }),
      on: { start: ({ argument }) => ({ state: { scale: argument.scale, sum: 0 } }),
        received: ({ state, element, emit, succeed }) => element === 0 ? [succeed(state.sum)] : { state: { ...state, sum: state.sum + element }, do: [emit(element * state.scale)] } }
    })
  }
})

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const http = base + 1
  yield* Layer.buildWithScope(ShemCluster.host({ actors: [counter], sqlite: join(dir, "t5.db"), runner: { port: base }, http: { port: http } }) as never, scope)
  // (by hand: a creation answers the new key)
  const made = yield* Effect.promise(() => fetch(`http://127.0.0.1:${http}/t5counter`, { method: "POST", body: JSON.stringify({ start: 3 }) }).then(async (r) => [r.status, await r.text()] as const))
  assert.equal(made[0], 200, `POST /t5counter answered ${made.join(" ")}`)
  assert.ok((JSON.parse(made[1]) as { key: string }).key.startsWith("create:"))
  const client = ShemProvider.remote({ actors: [Counter] }).pipe(Layer.provideMerge(Http.provider(`http://127.0.0.1:${http}`)))
  const seen = yield* Effect.gen(function* () {
    const c = yield* Actor.create(Counter)({ start: 10 })
    const first = yield* c.next()
    const r = yield* c.next.submit()
    const attached = yield* Effect.flatMap(Invocation.attach(Counter)(r), (call) => call)
    const rs = yield* c.count.submit({ to: 3 })
    const counted = Array.from(yield* Effect.flatMap(Invocation.attach(Counter)(rs), (call) => Ch.runCollect(call)))
    // (each element sent only once the one before has come back: the request's body and the answer flow at once)
    const back: Array<number> = []
    const gates = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
    const source = Ch.fromEffect(Effect.succeed(1)).pipe(Ch.concatWith(() => Ch.fromEffect(Effect.as(Deferred.await(gates[0]!), 2))),
      Ch.concatWith(() => Ch.fromEffect(Effect.as(Deferred.await(gates[1]!), 0))))
    const sum = yield* Ch.runForEach(Ch.pipeTo(source, c.feed({ scale: 100 })), (x: number) => Effect.suspend(() => { back.push(x); return Deferred.succeed(gates[back.length - 1]!, undefined) }))
    // (a receipt of a method that receives: what the re-attached caller pipes in goes to the invocation)
    const rf = yield* c.feed.submit({ scale: 2 })
    const refed: Array<number> = []
    const resum = yield* Effect.flatMap(Invocation.attach(Counter)(rf), (call) => Ch.runForEach(Ch.pipeTo(Ch.fromIterable([4, 5, 0]), call), (x: number) => Effect.sync(() => { refed.push(x) })))
    // (a receipt never submitted: ReceiptNotFound, at once, tickets 7 and 32)
    const ghost = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(Counter)({ actor: Actor.idOf(c), method: "next", handle: "c-never" } as never), (call) => call as Effect.Effect<number>), "5 seconds"))
    return { first, attached, counted, back, sum, refed, resum, ghost: Exit.isFailure(ghost) && Cause.squash(ghost.cause as Cause.Cause<unknown>) instanceof Invocation.ReceiptNotFound }
  }).pipe(Effect.provide(client))
  yield* Scope.close(scope, Exit.void)
  assert.deepEqual(seen, { first: 11, attached: 12, counted: [1, 2, 3], back: [100, 200], sum: 3, refed: [8, 10], resum: 9, ghost: true })
}) as unknown as Effect.Effect<void, unknown, never>

await Effect.runPromise(check("ticket 5: through a runner's HTTP port, Http.provider creates, submits and attaches (streams too), and calls methods that receive, both ways at once", body))
process.exit(failed ? 1 : 0)
