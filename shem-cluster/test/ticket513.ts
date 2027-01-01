/**
 * Ticket 513, Cluster's part: a runner's HTTP port (`host({ http: { port, inspection } })`) answers `GET
 * /<harness>/<key>` with the harness's `spend`, what its running prompts have spent against its limit (unit `steps`,
 * limit its `maxSteps`, each running prompt's serving handle and steps taken), as Http.handler on memory answers it for
 * the same implementations and prompts (decision 391: the same spend and serving). The harness `spender` (maxSteps 5)
 * has a model that, for a prompt `hold <n>`, calls the tool `tick` at each step before the n-th and never answers the
 * n-th: the prompt is read once its stream has given the n - 1 tool results, when its state counts n. A counter has no
 * `spend` key. One real socket runner in this process on a SQLite file. Prints `ok - <name>` or `not ok - <name>`; any
 * failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Model, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: () => Promise<void>) => body().then(() => console.log(`ok - ${name}`), (e) => {
  failed = true
  console.log(`not ok - ${name}\n  ${String((e as Error)?.stack ?? e).split("\n").slice(0, 16).join("\n  ")}`)
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket513-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const Tick = Fn.define("t513tick", { result: Schema.Number })
const tick = Fn.implement(Tick)(() => Effect.succeed(1))
const Spender = Harness.named("t513spender")
const spender = Harness.loop({ as: Spender, tools: [Tick], maxSteps: 5, contextFiles: [] })
const Counter = Actor.define("t513counter", { methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) } })
const model = Fn.implement(Model.Step)((a) => {
  const first = a.messages[0]
  const at = Number(/hold (\d+)/.exec(first !== undefined && first.role === "user" ? first.text : "")?.[1] ?? 1)
  const step = a.messages.filter((m) => m.role === "tool").length + 1
  if (step < at) return Ch.fromIterable((function* () { return { text: "", calls: [{ id: `t${step}`, name: "t513tick", params: {} }] } })()) as never
  return Ch.never as never
})

type Fetch = (url: string, init?: RequestInit) => Promise<Response>
const auth = { authorization: "Bearer t513" }
/** One server's view, through its fetch, with the readers it left open on its prompts' streams. */
const server = (fetch: Fetch) => {
  const open: Array<ReadableStreamDefaultReader<Uint8Array>> = []
  const json = async (path: string, init: RequestInit = {}) => (await (await fetch(`http://x${path}`, { ...init, headers: auth })).json()) as any
  // (a prompt held at step n has streamed the n - 1 tool results before it: the turn that takes the last of them
  // starts step n, counting it. A re-attach answered "still running" gives every element again from the first, and
  // is attached again, as the receipts protocol says)
  const held = async (key: string, text: string, n: number) => {
    const handle = (await json(`/t513spender/${key}/prompt/receipts`, { method: "POST", body: JSON.stringify({ text }) })).handle as string
    for (;;) {
      const reader = (await fetch(`http://x/t513spender/${key}/prompt/receipts/${handle}`, { method: "POST", headers: auth })).body!.getReader()
      open.push(reader)
      let seen = ""
      for (;;) {
        const { value, done } = await reader.read()
        if (!done) seen += new TextDecoder().decode(value)
        const lines = seen.split("\n").filter((l) => l !== "")
        if (lines.filter((l) => l.includes('"type":"result"')).length >= n - 1) return handle
        if (done) {
          if (!lines.at(-1)?.startsWith('{"running"')) throw new Error(`the stream of ${text} ended before it was held: ${seen}`)
          break
        }
      }
    }
  }
  const view = async () => {
    const key = encodeURIComponent((await json("/t513spender", { method: "POST", body: JSON.stringify({ instructions: "Answer.", workspace: null }) })).key)
    const idle = (await json(`/t513spender/${key}`)).spend
    const h3 = await held(key, "first, hold 3", 3)
    const h2 = await held(key, "second, hold 2", 2)
    const running = await json(`/t513spender/${key}`)
    const c = encodeURIComponent((await json("/t513counter", { method: "POST" })).key)
    const other = await json(`/t513counter/${c}`)
    return { idle, running, handles: { h3, h2 }, other }
  }
  return { view, close: () => Promise.all(open.map((r) => r.cancel().catch(() => undefined))) }
}

const scope = Effect.runSync(Scope.make())
const httpPort = base + 1
await Effect.runPromise(Layer.buildWithScope((ShemCluster.host as unknown as (o: unknown) => Layer.Layer<never>)({ actors: [spender, counter], functions: Layer.mergeAll(model, tick), sqlite: join(dir, "t513.db"), runner: { port: base }, http: { port: httpPort, inspection: Http.bearer({ token: "t513" }) } } as never) as never, scope) as never)
const ctx = await Effect.runPromise(Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(spender), ShemProvider.host(counter)).pipe(Layer.provideMerge(Layer.mergeAll(model, tick)), Layer.provideMerge(ShemProvider.memory)), scope) as never)
const local = await Effect.runPromise(Effect.provide(Http.handler(Spender, Counter, Tick, { inspection: Http.bearer({ token: "t513" }) }) as Effect.Effect<Http.Handler, never, any>, ctx as never) as never) as Http.Handler
const cl = server((url, init) => fetch(url.replace("http://x", `http://127.0.0.1:${httpPort}`), init))
const mem = server((url, init) => local(new Request(url, init)))
const there = await cl.view()
const here = await mem.view()
await check("T513-CL1 a runner's GET /<harness>/<key> carries spend: unit steps, limit its maxSteps (5), no prompt while none runs, then each running prompt by its serving handle with the steps it has taken (3 and 2, held there), as Http.handler on memory carries it for the same prompts; a counter has no spend key", async () => {
  assert.deepEqual(there.idle, { unit: "steps", limit: 5, prompts: [] })
  assert.deepEqual([...there.running.spend.prompts].sort((a: any, b: any) => b.steps - a.steps), [{ handle: there.handles.h3, steps: 3 }, { handle: there.handles.h2, steps: 2 }])
  assert.deepEqual(new Set(there.running.serving.map((s: any) => s.handle)), new Set([there.handles.h3, there.handles.h2]))
  assert.ok(!("spend" in there.other), "a counter has no spend")
  const shape = (v: typeof there) => {
    const name = (h: string) => h === v.handles.h3 ? "h3" : h === v.handles.h2 ? "h2" : h
    return { idle: v.idle, unit: v.running.spend.unit, limit: v.running.spend.limit, steps: v.running.spend.prompts.map((p: any) => [name(p.handle), p.steps]).sort(), serving: v.running.serving.map((s: any) => [name(s.handle), s.method]).sort(), other: "spend" in v.other }
  }
  assert.deepEqual(shape(there), shape(here))
})
await cl.close(); await mem.close()
await Effect.runPromise(Scope.close(scope, Exit.void).pipe(Effect.timeout("10 seconds"), Effect.ignore))
process.exit(failed ? 1 : 0)
