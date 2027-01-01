/**
 * Adversarial regressions, pass 67, on Effect Cluster: each check is a bug an
 * adversarial read found (it failed before its fix; decision 250). Prints `ok - <name>` or `not ok - <name>` per check;
 * any failure exits non-zero. These run real socket runners (`host`) in this
 * process, on a SQLite file in a temporary directory.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { TestRunner } from "effect/cluster"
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
const dir = tempDir(join(tmpdir(), "shem-cluster-adv67-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

/** What a raw request got: how it ended (`answered`: bytes, then the peer closed; `closed`: closed with none; `error`:
 *  the socket's error), the bytes and the first 200 of them (escaped), how long it took, and the reply's status line
 *  and body. A check that fails says it whole (`shown`), so a failure under load can be told from a routing one. */
interface Outcome { readonly kind: "answered" | "closed" | `error ${string}`; readonly bytes: number; readonly head: string; readonly ms: number; readonly line: string; readonly body: string }
const shown = (o: Outcome) => `${o.kind}, ${o.bytes} bytes in ${o.ms} ms: ${o.head}`
/** A raw request: what it got (`Outcome`), once the peer closes (each request says `Connection: close`) or errs. It has
 *  no timer of its own: the answer is a call through the runner's SQLite storage, and a fixed 3 s wait (before ticket
 *  457) failed whenever load stretched it, 0 bytes come, as ADV66-1's did (ticket 105). A request never answered is
 *  the check's own limit's to end; the socket is destroyed when the wait is interrupted. */
const raw = (port: number, text: string) => Effect.callback<Outcome>((resume) => {
  const started = Date.now()
  const s = connect(port, "127.0.0.1", () => s.write(text))
  let out = "", done = false
  const end = (kind: Outcome["kind"]) => {
    if (done) return
    done = true
    const [head = "", body = ""] = out.split("\r\n\r\n")
    resume(Effect.succeed({ kind, bytes: Buffer.byteLength(out), head: JSON.stringify(out.slice(0, 200)), ms: Date.now() - started, line: head.split("\r\n")[0] ?? "", body: body.trim() }))
  }
  s.on("data", (d) => { out += String(d) })
  s.on("close", () => end(out === "" ? "closed" : "answered"))
  s.on("error", (e) => end(`error ${e.message}`))
  return Effect.sync(() => { done = true; s.destroy() })
})
const post = (port: number, target: string) => raw(port, `POST ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)

// ---------------------------------------------------------------- ADV67-1
// Decision 249's URL "from the path alone" (shem-cluster.ts `listen`: `new URL(path, "http://localhost")`) reads a
// path that begins with two slashes as a scheme-relative URL: `//adv67box/arg%3A/get` becomes host `adv67box`,
// path `/arg%3A/get`, so `Http.handler` (which ignores empty segments) sees two segments and answers 404. Before
// the fix (`http://<host><path>`), and behind any other server (`Http.handler` over a full URL), the same target
// reaches the method.
const Box = Actor.define("adv67box", { methods: { get: { result: Schema.Number } } })
const box = Actor.implement(Box)({ state: Schema.Number, methods: { get: ({ state, succeed }: any) => [succeed(state)] },
  on: { start: () => ({ state: 7 }) } } as never)
const adv1 = check("ADV67-1 a path with an empty first segment is routed as Http.handler routes it", Effect.scoped(Effect.gen(function* () {
  const http = base + 1
  yield* Layer.build(ShemCluster.host({ actors: [box as never], sqlite: join(dir, "adv1.db"), runner: { port: base }, http: { port: http } }) as never)
  // the same handler over a full URL, as every other server builds it
  const memory = yield* Layer.build(ShemProvider.host(box as never).pipe(Layer.provideMerge(ShemProvider.memory)) as never)
  const handle = yield* (Effect.provide(Http.handler(Box), memory as never) as unknown as Effect.Effect<(r: Request) => Promise<Response>>)
  const reference = yield* Effect.promise(() => handle(new Request(`http://127.0.0.1//adv67box/arg%3A/get`, { method: "POST" })).then((r) => r.status))
  // (as before: a socket error is no status, whatever came before it)
  const status = (o: Outcome) => o.kind.startsWith("error") ? NaN : Number(o.line.split(" ")[1])
  const plainGot = yield* post(http, "/adv67box/arg%3A/get")
  const doubledGot = yield* post(http, "//adv67box/arg%3A/get")
  assert.deepEqual({ reference, plain: status(plainGot), doubled: status(doubledGot) }, { reference: 200, plain: 200, doubled: 200 },
    `plain: ${shown(plainGot)}; doubled: ${shown(doubledGot)}`)
})) as never)

// ---------------------------------------------------------------- ADV67-2
// A submitted invocation of a method that receives, re-attached by its receipt (`Invocation.attach`), and fed
// through the re-attached call: on memory the call is a port like any other (launch.ts `portFor`: `send` reaches
// the invocation, forms.ts `channelOf` forwards what is piped in), so the elements arrive and it ends. On Effect
// Cluster `attach` returns `awaitEnd(...)` (shem-cluster.ts), a Channel that never reads its upstream: what the
// caller pipes in is dropped, and the invocation waits for ever.
const Sum = Actor.define("adv67sum", { methods: { feed: { receives: Schema.Number, result: Schema.Number } } })
const sum = Actor.implement(Sum)({
  methods: {
    feed: Method.implement(Sum.methods.feed)({
      state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }: any) => element === 0 ? [succeed(state)] : { state: state + element } }
    } as never)
  }
} as never)
const fedByReceipt = Effect.gen(function* () {
  const s: any = Actor.client(Sum)()
  const receipt = yield* s.feed.submit()
  const call = yield* Invocation.attach(Sum)(receipt as never)
  return yield* Effect.timeout(Ch.runDrain(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), call as never)) as Effect.Effect<unknown, unknown>, "5 seconds")
    .pipe(Effect.catchCause(() => Effect.succeed("no end")))
})
const adv2 = check("ADV67-2 elements piped into a call re-attached by receipt reach the invocation on Effect Cluster, as on memory", Effect.gen(function* () {
  const app = ShemProvider.host(sum as never)
  const memory = yield* (fedByReceipt.pipe(Effect.provide(app.pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<unknown>)
  const cluster = yield* (fedByReceipt.pipe(Effect.provide(app.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)))) as Effect.Effect<unknown>)
  assert.deepEqual({ memory, cluster }, { memory: 3, cluster: 3 })
}) as never)

// (`ADV67_ONLY=ADV67-1`: that check alone, so a mutant batch's run is not judged on the other's load, ticket 457)
const only = process.env.ADV67_ONLY
Effect.runPromise(Effect.gen(function* () {
  for (const [id, c] of [["ADV67-1", adv1], ["ADV67-2", adv2]] as const) if (only === undefined || only === id) yield* c
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
