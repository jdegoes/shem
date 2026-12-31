// Ticket 404: a creation from outside an actor (Effect code, `POST /<actor>`, `shem create`) puts its `init` on the
// provider's events stream, as an actor's creation does. In process on memory and SQLite (`ShemProvider.events`: one
// `init` per creation, from Effect code and from an actor), then over a throwaway `shem dev` on SQLite following
// `GET /?events`: a create over HTTP and one through `shem create` each answer a key whose `init` line comes within
// a bounded wait. Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect, Exit, Layer, Queue, Schema, Stream } from "effect"
import { Actor, Call, Method, ShemProvider } from "../src/shem/index.js"
import { runWithChildren, type Spawn } from "./children.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const app = join(root, "dist", "test", "cli-app-without-provider.js")
const dir = tempDir(join(root, ".cli-ticket404-test-"))
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
/** How long an `init` may take to arrive. */
const WAIT = 10_000

// ---------------------------------------------------------------- in process
const Box = Actor.define("t404box", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const box = Actor.implement(Box)({
  state: Schema.Number, on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }
})
const Maker = Actor.define("t404maker", { methods: { make: { result: Schema.String } } })
const maker = Actor.implement(Maker)({
  methods: {
    make: Method.implement(Maker.methods.make)({
      calls: { c: Call.one(Actor.create(Box)) },
      on: {
        start: ({ request }) => [request.c({ start: 1 })],
        response: { c: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value.key : "failed")] }
      }
    })
  }
})
/** On `provider`: a creation from Effect code, then one an actor makes, each with exactly one `init` for its key. */
const inProcess = (provider: Layer.Layer<ShemProvider.ShemProvider>) => Effect.scoped(Effect.gen(function* () {
  const inits = yield* Queue.unbounded<string>()
  yield* Effect.forkScoped(Stream.runForEach(ShemProvider.events, (e) => e.wire === "init" ? Queue.offer(inits, e.actor) : Effect.void))
  yield* Effect.sleep("10 millis")
  const made = yield* Actor.create(Box)({ start: 7 })
  const key = Actor.idOf(made).key
  assert.equal(yield* made.next(), 8)
  const byActor = yield* Actor.client(Maker)().make()
  assert.match(byActor, /^create:/)
  yield* Effect.sleep("50 millis")
  const seen = yield* Queue.takeAll(inits)
  assert.deepEqual([...seen].filter((a) => a.startsWith("t404box/")), [`t404box/${key}`, `t404box/${byActor}`],
    "one init for the creation from Effect code, then one for the actor's")
}).pipe(Effect.provide(ShemProvider.host(box, maker).pipe(Layer.provideMerge(provider)))))

// ---------------------------------------------------------------- over shem dev
interface Line { readonly actor: string; readonly key: string; readonly wire: string }
const main = async (spawn: Spawn) => {
  await Effect.runPromise(inProcess(ShemProvider.memory))
  ok("T404-1 memory: a creation from Effect code puts one init on ShemProvider.events, and one an actor makes one too")
  const db = join(dir, "in-process.db")
  await Effect.runPromise(inProcess(ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(db)))))
  ok("T404-2 SQLite in process: the same")

  const ports = join(dir, "ports.json")
  // (watching an empty folder of its own: dev's default, the package folder, reloads on every write to it, this
  // test's store and other tests' output among them, and a reload cuts the stream followed)
  const watched = join(dir, "watched")
  mkdirSync(watched)
  const dev = spawn(process.execPath, [bin, "dev", "--app", app, "--watch", watched, "--store", join(dir, "dev.db"), "--port", "0", "--ports-file", ports, "--json"],
    { cwd: dir, env: { PATH: process.env.PATH ?? "" } })
  let out = "", err = "", exited = false
  dev.stdout!.on("data", (b) => { out += b })
  dev.stderr!.on("data", (b) => { err += b })
  dev.on("close", () => { exited = true })
  for (const until = Date.now() + 60_000; !out.includes("\n") || !existsSync(ports); await sleep(25))
    if (exited || Date.now() > until) throw new Error(`dev did not start: ${err}`)
  const url = (JSON.parse(out.split("\n")[0]!) as { url: string }).url.replace("0.0.0.0", "127.0.0.1")
  assert.equal((JSON.parse(readFileSync(ports, "utf8")) as { url: string }).url.replace("0.0.0.0", "127.0.0.1"), url)
  try {
    // the unscoped events stream, followed for the whole test
    const follow = new AbortController()
    const response = await fetch(`${url}/?events`, { signal: follow.signal })
    assert.equal(response.status, 200, await (async () => response.status === 200 ? "" : await response.text())())
    const seen: Array<Line> = []
    void (async () => {
      const decoder = new TextDecoder()
      let buffered = ""
      try {
        for await (const chunk of response.body!) {
          buffered += decoder.decode(chunk as Uint8Array, { stream: true })
          for (let n = buffered.indexOf("\n"); n >= 0; n = buffered.indexOf("\n")) {
            const line = buffered.slice(0, n); buffered = buffered.slice(n + 1)
            if (line.trim() !== "") seen.push(JSON.parse(line) as Line)
          }
        }
      } catch { /* aborted at the end */ }
    })()
    await sleep(500)
    const initOf = async (key: string, what: string) => {
      for (const until = Date.now() + WAIT; !seen.some((l) => l.wire === "init" && l.actor === "counter" && l.key === key); await sleep(25))
        if (Date.now() > until) assert.fail(`${what}: no init for counter ${key} within ${WAIT} ms; the stream sent ${JSON.stringify(seen)}; dev printed ${out}`)
      assert.equal(seen.filter((l) => l.wire === "init" && l.key === key).length, 1, `${what}: one init`)
    }

    const created = await fetch(`${url}/counter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: 7 }) })
    const body = await created.text()
    assert.equal(created.status, 200, body)
    const httpKey = (JSON.parse(body) as { key: string }).key
    assert.match(httpKey, /^create:/)
    await initOf(httpKey, "POST /counter")
    ok("T404-3 shem dev (SQLite): a create over HTTP puts its init line on GET /?events")

    const cli = await new Promise<{ code: number; out: string; err: string }>((done) => {
      const child = spawn(process.execPath, [bin, "create", "counter", "start:=7", "--app", app, "--url", url], { cwd: root, env: { PATH: process.env.PATH ?? "" } })
      let o = "", e = ""
      child.stdout!.on("data", (b) => { o += b })
      child.stderr!.on("data", (b) => { e += b })
      child.stdin!.end()
      child.on("close", (code) => done({ code: code ?? -1, out: o, err: e }))
    })
    assert.equal(cli.code, 0, cli.err)
    const cliKey = (JSON.parse(cli.out) as { key: string }).key
    assert.match(cliKey, /^create:/)
    await initOf(cliKey, "shem create")
    ok("T404-4 shem dev (SQLite): a create through shem create puts its init line on GET /?events")
    follow.abort()
  } finally {
    dev.kill("SIGTERM")
    for (const until = Date.now() + 15_000; !exited && Date.now() < until;) await sleep(25)
  }
}
runWithChildren(main)
