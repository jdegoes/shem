/**
 * A client over a runner's HTTP port holds its producer back as a caller in Effect code does (`shem/internal/bounds.ts`):
 * the port writes the answer as the client takes it (the next line is read from `Http.handler`'s body only once the
 * socket has drained), and the handler takes an element from the call only as its body is read, so a client that does
 * not read leaves the handler, the call's caller, holding what the actor answered, and the actor's turn that would leave
 * it holding more than 8,000,000 characters waits until the client reads. Before, the port wrote each chunk at once,
 * Node buffering without bound what the client had not taken, so the handler took everything and the turn was applied
 * at once: HB-CH1 failed.
 *
 * Handshakes, not times: the handler has taken all it will take once what its caller has read (`~read/`) no longer
 * changes while every fiber and the event loop run; a turn waits once the provider keeps a wire waiting for room
 * (`testing.parked`), or is applied once the tally's handler computes its new total (`latest`). The check makes no
 * call while it waits, and has no bound of its own: it is judged by progress. Each stage, and each change in what the
 * handler read, what waits and the tally, is printed (`# HB-CH1 ...`), so the runner's hang deadline, on silence, is
 * the bound on a stage that makes no progress. Until ticket 308 it asked the tally's `total` in a loop, and each call,
 * made from the HTTP call's own process, went to the wire ahead of the element the client sent; one after another on a
 * loaded machine they held the element back past the check's fixed 2 minutes, in every full run.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { request as httpRequest } from "node:http"
import type { IncomingMessage } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Exit, Layer, Schema } from "effect"
import { Actor, Call, Method, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(body)
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

let latest = 0
const Tally = Actor.define("hbtallych", { methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  // (each turn's new total, told as it is computed: the check waits on it, making no call, ticket 308)
  methods: { add: ({ state, argument }) => { latest = state + argument.by; return { state: latest } }, total: ({ state, succeed }) => [succeed(state)] }
})
/** `pour`: `first` elements of `size` characters at its start, then `count` more of one for each `{ count }` it
 *  receives; each turn adds what it answered to the tally. */
const Tap = Actor.define("hbtapch", { methods: {
  pour: { argument: { first: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ count: Schema.Number }), emits: Schema.String, result: Schema.Number } } })
const tap = Actor.implement(Tap)({
  methods: {
    pour: Method.implement(Tap.methods.pour)({
      calls: { add: Call.one(Tally.methods.add) },
      on: {
        start: ({ argument, trigger, emit }) => [...Array.from({ length: argument.first }, () => emit("x".repeat(argument.size))), trigger.add({ by: argument.first }, Actor.idFor(Tally)())],
        received: ({ element, trigger, emit }) => [...Array.from({ length: element.count }, () => emit("x")), trigger.add({ by: element.count }, Actor.idFor(Tally)())]
      }
    })
  }
})

const dir = tempDir(join(tmpdir(), "shem-cluster-hbh-"))
const base = await portBlock(20)
const FIRST = 40, SIZE = 1_000_000

await Effect.runPromise(Effect.gen(function* () {
  yield* check("HB-CH1 a client over a runner's HTTP port that does not read holds the actor's turn back, and lets it go on as it reads", Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(ShemCluster.host({ actors: [tap, tally] as never, sqlite: join(dir, "hbh.db"), runner: { port: base }, http: { port: base + 1 } }) as never) as Effect.Effect<Context.Context<any>, unknown, never>
    const internals = (Context.get(ctx, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { testing: { parked: Map<string, number> } }>)[Symbol.for("shem/internal/system")]!
    const store = Context.get(ctx, ShemProvider.Store as any) as unknown as { load: (k: string) => string | undefined; ids?: () => ReadonlyArray<string> }
    const parked = () => [...(internals.testing.parked ?? [])].filter(([k]) => k.startsWith("hbtapch/")).reduce((a, [, n]) => a + n, 0)
    const total = Effect.provide(Actor.client(Tally)().total(), ctx) as Effect.Effect<number>
    /** What the call's caller (the handler) has read. */
    const read = () => (store.ids?.() ?? []).filter((k) => k.startsWith("~read/")).map((k) => (JSON.parse(store.load(k) ?? "{}") as { n?: number }).n ?? 0).reduce((a, n) => a + n, 0)
    const quiet = Effect.gen(function* () {
      for (;;) {
        const was = read()
        for (let i = 0; i < 20; i++) { yield* Effect.yieldNow; yield* Effect.promise(() => new Promise((r) => setImmediate(r))) }
        if (read() === was) return
      }
    })
    const t0 = performance.now()
    const note = (stage: string) => Effect.sync(() => console.log(`# HB-CH1 ${stage} at ${Math.round(performance.now() - t0)} ms: the handler read ${read()}, parked ${parked()}`))
    // (a turn applied, by the total its handler computed: no call of `total` while the check waits. Its calls, the
    // HTTP call's own process's, went to the wire ahead of the element the client sent, and, one after another under
    // load, delayed it past the check's 2 minutes, ticket 308)
    // (each change in what the handler read, what waits and the tally, printed: the progress the runner hears)
    let was = ""
    const step = Effect.gen(function* () {
      const now = `the handler read ${read()}, parked ${parked()}, the tally ${latest}`
      if (now !== was) { was = now; console.log(`# HB-CH1 ${Math.round(performance.now() - t0)} ms: ${now}`) }
      yield* Effect.promise(() => new Promise((r) => setImmediate(r)))
    })
    const applied = (n: number) => Effect.gen(function* () { while (latest !== n) yield* step })
    // the call: its request's body streams the elements sent; its answer is not read (paused) until told
    let response: IncomingMessage | undefined
    const req = httpRequest({ host: "127.0.0.1", port: base + 1, method: "POST", path: "/hbtapch/arg%3A/pour", headers: { "content-type": "application/x-ndjson" } })
    yield* Effect.addFinalizer(() => Effect.sync(() => { req.destroy() }))
    const answered = new Promise<IncomingMessage>((resolve, reject) => { req.on("response", (r) => { r.pause(); response = r; resolve(r) }); req.on("error", reject) })
    req.write(JSON.stringify({ argument: { first: FIRST, size: SIZE } }) + "\n")
    yield* Effect.promise(() => answered)
    yield* note("answered")
    yield* applied(FIRST)   // (a turn of 40,000,000 characters, admitted whole where nothing is held)
    yield* note(`the first turn applied`)
    yield* quiet
    yield* note("quiet")
    req.write(JSON.stringify({ element: { count: 1 } }) + "\n")
    // (either it waits, or it is applied)
    while (parked() === 0 && latest !== FIRST + 1) yield* step
    assert.equal(parked(), 1, `the turn waits while the client reads nothing (the handler read ${read()} of ${FIRST})`)
    yield* note("the turn waits")
    response!.resume()   // (the client reads everything)
    yield* applied(FIRST + 1)
    yield* note("the turn applied")
    assert.equal(yield* total, FIRST + 1, "the tally's total, asked once the turn was applied")
  })))
}))
rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
