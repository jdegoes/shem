/**
 * Adversarial regressions, pass 66, on Effect Cluster: each check is a bug an
 * adversarial read found (it failed before its fix; decision 249). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero. These run real
 * socket runners (`host`) in this process, on a SQLite file in a temporary
 * directory.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Fiber, Layer, Schema, Stream } from "effect"
import * as Ch from "effect/Channel"
import { TestRunner } from "effect/cluster"
import { Actor, Fn, Invocation, ShemProvider, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-adv66-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

// ---------------------------------------------------------------- ADV66-1
// One HTTP request whose target the runner's Node adapter cannot turn into a URL crashes the runner's process.
// shem-cluster.ts `listen` builds `new Request(\`http://${req.headers.host}${req.url}\`)` synchronously inside the
// `http.createServer` callback: an absolute-form target (`POST http://x/a/k/m HTTP/1.1`, which HTTP/1.1 servers
// must accept) or a Host header that is no URL authority (`Host: a b`) makes the constructor throw a TypeError
// there, outside any promise or `try`, so it is an uncaught exception: the process exits (NodeRuntime installs no
// handler), with every actor and function call it was running. `Http.handler` behind any other server answers.
const uncaught: Array<string> = []
// (each raw request waiting, ended at the first uncaught exception: the request it crashed is then never answered)
const waiting = new Set<() => void>()
process.on("uncaughtException", (e) => { uncaught.push(String(e)); for (const end of [...waiting]) end() })
const Box = Actor.define("adv66box", { methods: { get: { result: Schema.Number } } })
const box = Actor.implement(Box)({ state: Schema.Number, methods: { get: ({ state, succeed }: any) => [succeed(state)] },
  on: { start: () => ({ state: 7 }) } } as never)
/** What a raw request got: how it ended (`answered`: bytes, then the peer closed; `closed`: closed with none; `error`:
 *  the socket's error; `uncaught`: the process threw an uncaught exception as it waited), the bytes and the first 200 of them (escaped), how long it took, and the reply's status line
 *  and body. A check that fails says it whole (`shown`), so a failure under load can be told from a routing one. */
interface Outcome { readonly kind: "answered" | "closed" | "uncaught" | `error ${string}`; readonly bytes: number; readonly head: string; readonly ms: number; readonly line: string; readonly body: string }
const shown = (o: Outcome) => `${o.kind}, ${o.bytes} bytes in ${o.ms} ms: ${o.head}`
/** A raw request: what it got (`Outcome`), once the peer closes (each request says `Connection: close`) or errs. It has
 *  no timer of its own: the answer is a call through the runner's SQLite storage, and a fixed 3 s wait (before ticket
 *  105) failed whenever load stretched it, its timer itself firing 5 to 9 s late, with 0 bytes come
 *  (`~/.shem-test-failures`, 2026-12-16 to 2026-12-31). A request never answered is the check's own limit's to end;
 *  the socket is destroyed when the wait is interrupted. */
const raw = (port: number, text: string) => Effect.callback<Outcome>((resume) => {
  const started = Date.now()
  const s = connect(port, "127.0.0.1", () => s.write(text))
  let out = "", done = false
  const end = (kind: Outcome["kind"]) => {
    if (done) return
    done = true
    waiting.delete(crashed)
    const [head = "", body = ""] = out.split("\r\n\r\n")
    resume(Effect.succeed({ kind, bytes: Buffer.byteLength(out), head: JSON.stringify(out.slice(0, 200)), ms: Date.now() - started, line: head.split("\r\n")[0] ?? "", body: body.trim() }))
  }
  s.on("data", (d) => { out += String(d) })
  s.on("close", () => end(out === "" ? "closed" : "answered"))
  s.on("error", (e) => end(`error ${e.message}`))
  const crashed = () => { end("uncaught"); s.destroy() }
  waiting.add(crashed)
  return Effect.sync(() => { done = true; waiting.delete(crashed); s.destroy() })
})
const adv1 = check("ADV66-1 a request target the Node adapter cannot parse is answered, and does not crash the runner", Effect.scoped(Effect.gen(function* () {
  const http = base + 1
  yield* Layer.build(ShemCluster.host({ actors: [box as never], sqlite: join(dir, "adv1.db"), runner: { port: base }, http: { port: http } }) as never)
  const get = Effect.promise(() => fetch(`http://127.0.0.1:${http}/adv66box/arg%3A/get`, { method: "POST" }).then((r) => r.text(), (e) => `failed: ${String(e)}`))
  assert.equal(yield* get, "7")
  const absolute = yield* raw(http, `POST http://x/adv66box/arg%3A/get HTTP/1.1\r\nHost: 127.0.0.1:${http}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
  const badHost = yield* raw(http, `POST /adv66box/arg%3A/get HTTP/1.1\r\nHost: a b\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
  assert.deepEqual({ uncaught, answered: [absolute, badHost].map((o) => !o.kind.startsWith("error") && o.line.startsWith("HTTP/1.1 ")), after: yield* get },
    { uncaught: [], answered: [true, true], after: "7" }, `absolute-form: ${shown(absolute)}; bad host: ${shown(badHost)}`)
})) as never)

// ---------------------------------------------------------------- ADV66-2
// An actor that creates an actor and answers its id: across two runners, the caller may not use the id at once.
// The creating host answers the creation as soon as it sends the `init` (host.ts `begin`); shem-cluster.ts sends
// that `init` (to the new actor's entity) and the answer (to the caller's `ShemCall`) to different destinations,
// concurrently, from whichever runner holds the creator. The new actor is known as created only once its own
// entity applies the `init` (shem-cluster.ts `deliver` saves `~created/...`), so a caller on another runner that
// gets the id first is refused by `start`'s check (`Actor.fromId` dies "no actor ..."), though the creation
// succeeded. On memory (and with one runner) the id always works.
const Made = Actor.define("adv66made", { make: { n: Schema.Number }, methods: { get: { result: Schema.Number } } })
const made = Actor.implement(Made)({ state: Schema.Number, methods: { get: ({ state, succeed }: any) => [succeed(state)] },
  on: { start: ({ argument }: any) => ({ state: argument.n }) } } as never)
const MadeId = Actor.idSchema(Made)
const Maker = Actor.define("adv66maker", { make: { k: Schema.Number }, methods: { go: { argument: { n: Schema.Number }, result: MadeId } } })
const maker = Actor.implement(Maker)({
  state: Schema.Number,
  methods: {
    go: Method.implement(Maker.methods.go)({
      calls: { mk: Call.one(Actor.create(Made)) },
      on: { start: ({ argument: state, request }: any) => [request.mk({ n: state.n })], response: { mk: ({ response, succeed }: any) => [succeed(response.value)] } }
    } as never)
  },
  on: { start: ({ argument }: any) => ({ state: argument.k }) }
} as never)
const adv2 = check("ADV66-2 an id an actor created and answered is usable at once from another runner, as on memory", Effect.scoped(Effect.gen(function* () {
  const sqlite = join(dir, "adv2.db")
  const hosting = { actors: [made, maker] as never, sqlite }
  const other = yield* Effect.forkScoped(Layer.launch(ShemCluster.host({ ...hosting, runner: { port: base + 10 } }) as never))
  const results = yield* (Effect.gen(function* () {
    yield* Effect.sleep("6 seconds")   // (both runners hold shards by then)
    const out: Array<number | string> = []
    for (let i = 0; i < 40; i++) {
      const c = Actor.client(Maker)({ k: i })
      const id = yield* ((c as any).go({ n: i }) as Effect.Effect<any>)
      const r = yield* Effect.exit(Actor.fromId(Made)(id).get() as Effect.Effect<number>)
      out.push(Exit.isSuccess(r) ? r.value : String(r.cause).split("\n")[0]!.slice(0, 80))
    }
    return out
  }).pipe(Effect.provide(ShemCluster.host({ ...hosting, runner: { port: base + 11 } }) as never)) as Effect.Effect<Array<number | string>>)
  yield* Fiber.interrupt(other)
  assert.deepEqual(results.filter((r) => typeof r === "string"), [], `${results.filter((r) => typeof r === "string").length} of 40 failed`)
})) as never)

// ---------------------------------------------------------------- ADV66-3
// A call re-attached by its receipt (`Invocation.attach`) whose caller stops early leaves the invocation running on
// Effect Cluster. On memory and SQLite the re-attached call is a port like any other (launch.ts `portFor`): its
// interruption, or its stream closed early, interrupts the invocation (forms.ts `channelOf`, `effectCall`).
// shem-cluster.ts `attach` calls `awaitEnd(m, handle)` with no `callee`, so neither the poll's `onInterrupt` nor the
// channel's finalizer (decision 248) sends the actor anything: the invocation runs to its end, here calling its
// function eight times instead of once (stream) or twice (effect).
let naps = 0
const Nap = Fn.define("adv66nap", { argument: { millis: Schema.Number }, result: Schema.Number })
const nap = Fn.implement(Nap)(({ millis }) => Effect.as(Effect.sleep(millis), ++naps))
const Tick = Actor.define("adv66tick", { methods: {
  count: { argument: { to: Schema.Number, gap: Schema.Number }, emits: Schema.Number, result: Schema.String },
  wait: { argument: { to: Schema.Number, gap: Schema.Number }, result: Schema.String } } })
const stepping = (m: any, emits: boolean) => Method.implement(m)({
  state: Schema.Struct({ to: Schema.Number, gap: Schema.Number, n: Schema.Number }),
  calls: { t: Call.one(Nap) },
  on: {
    start: ({ argument, emit, request }: any) => ({ state: { to: argument.to, gap: argument.gap, n: 1 }, do: [...(emits ? [emit(1)] : []), request.t({ millis: argument.gap })] }),
    response: {
      t: ({ state, emit, request, succeed }: any) => state.n >= state.to ? [succeed("done")]
        : { state: { ...state, n: state.n + 1 }, do: [...(emits ? [emit(state.n + 1)] : []), request.t({ millis: state.gap })] }
    }
  }
} as never)
const tick = Actor.implement(Tick)({ methods: { count: stepping(Tick.methods.count, true), wait: stepping(Tick.methods.wait, false) } } as never)
const reattached = Effect.gen(function* () {
  const c: any = Actor.client(Tick)()
  naps = 0
  const streamed = yield* Invocation.attach(Tick)(yield* c.count.submit({ to: 8, gap: 150 }))
  yield* Stream.runCollect(Stream.take(Stream.fromChannel(Ch.map(streamed as any, (x: number) => [x]) as never), 1))
  yield* Effect.sleep(2000)
  const stream = naps
  naps = 0
  const waited = yield* Invocation.attach(Tick)(yield* c.wait.submit({ to: 8, gap: 150 }))
  yield* Effect.exit(Effect.timeout(waited as unknown as Effect.Effect<string>, "200 millis"))
  yield* Effect.sleep(2000)
  return { stream, effect: naps }
})
const adv3 = check("ADV66-3 a call re-attached by receipt whose caller stops early interrupts the invocation on Effect Cluster, as on memory", Effect.gen(function* () {
  const app = ShemProvider.host(tick as never).pipe(Layer.provide(nap))
  const memory = yield* (reattached.pipe(Effect.provide(app.pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<unknown>)
  const cluster = yield* (reattached.pipe(Effect.provide(app.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)))) as Effect.Effect<unknown>)
  assert.deepEqual({ memory, cluster }, { memory: { stream: 1, effect: 2 }, cluster: { stream: 1, effect: 2 } })
}) as never)

// (`ADV66_ONLY=ADV66-1`: that check alone, so a mutant batch's run is not judged on the others' load, ticket 105)
const only = process.env.ADV66_ONLY
Effect.runPromise(Effect.gen(function* () {
  for (const [id, c] of [["ADV66-1", adv1], ["ADV66-2", adv2], ["ADV66-3", adv3]] as const) if (only === undefined || only === id) yield* c
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
