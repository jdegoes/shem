// Ticket 4, on Miniflare: a caller that aborts its request, or cancels the answer's body, interrupts the invocation,
// on both of the Worker's routes (`POST /call` and `POST /<actor>/<key>/<method>`), for a method that answers once and
// for a streaming one.
//
// How the abort travels: on `POST /call` the Worker passes its request's signal to its fetch of the actor's object (on
// the Http.handler routes, Http.handler interrupts the call, and the Worker's provider aborts that fetch); the object's
// `call` listens to its own request's signal and, when it aborts, ends the invocation (`goneAway`). The runtime aborts
// an object's request signal when the Worker aborts that fetch, or cancels its body, only under the
// `enable_request_signal` compatibility flag (without it, workerd never aborts it: checked below, ADV4-CF0). A
// client's disconnect reaches a deployed Worker's own request signal under the same flag; Miniflare's local server
// does not notice a disconnect while a handler runs, so here a test Worker wraps the real one and hands it a request
// whose signal the test aborts (the platform's part), then everything after is Shem's code as deployed.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Exit, Schema } from "effect"
import { Actor, Fn, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// a function that never answers: only an interruption ends it
const Hang = Fn.define("hang4cf", { result: Schema.String })
const hang = Fn.implement(Hang)(() => Effect.never)
const Waiter = Actor.define("waiter4cf", { make: { n: Schema.String }, methods: {
  wait: { result: Schema.String },
  watch: { emits: Schema.String, result: Schema.String },
  last: { result: Schema.String } } })
const waiter = Actor.implement(Waiter)({
  // how the last invocation of wait or watch ended, as its actor saw it
  state: Schema.String,
  on: {
    start: () => ({ state: "running" }),
    ended: {
      wait: ({ outcome }) => ({ state: Exit.isSuccess(outcome) ? "answered" : Exit.hasInterrupts(outcome) ? "interrupted" : "failed" }),
      watch: ({ outcome }) => ({ state: Exit.isSuccess(outcome) ? "answered" : Exit.hasInterrupts(outcome) ? "interrupted" : "failed" })
    }
  },
  methods: {
    wait: Method.implement(Waiter.methods.wait)({ calls: { h: Call.one(Hang) }, on: { start: ({ request }) => [request.h()], response: { h: ({ succeed }) => [succeed("answered")] } } }),
    watch: Method.implement(Waiter.methods.watch)({ calls: { h: Call.one(Hang) }, on: { start: ({ request, emit }) => [emit("started"), request.h()], response: { h: ({ succeed }) => [succeed("answered")] } } }),
    last: ({ state, succeed }) => [succeed(state)]
  }
})
const hosted = host({ actors: [waiter], functions: hang })
export const ShemActor = hosted.ShemActor
export default {
  // /drive/<abort|cancel>/<rest>: the real Worker, given a request whose signal this test aborts once the answer has
  // begun (or whose answer's body it cancels then): as the platform does when a client goes away
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith("/drive/")) return hosted.worker.fetch(request, env)
    const [how, ...rest] = url.pathname.slice("/drive/".length).split("/")
    const ac = new AbortController()
    const inner = new Request("http://shem/" + rest.join("/"), { method: "POST", body: await request.text(), signal: ac.signal })
    const begun = hosted.worker.fetch(inner, env)
    try {
      if (how === "abort") {
        setTimeout(() => ac.abort(), 300)
        const r = await begun
        await r.text()
        // (Http.handler, which serves the Worker's routes since ticket 15, answers a call whose caller went away 409,
        // interrupted, as on every provider, where the old route's fetch of the object rejected)
        return new Response(r.status === 409 ? "aborted" : "answered")
      }
      const r = await begun
      const reader = r.body.getReader()
      await new Promise((resolve) => setTimeout(resolve, 300))
      await reader.cancel()
      return new Response("cancelled")
    } catch (e) { return new Response("aborted") }
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-t4-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const make = (flags) => new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", ...flags],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const keyOf = (n) => encodeURIComponent(`arg:${JSON.stringify({ n })}`)
const text = async (mf, path, body = "", ms = 10000) => {
  try { return await (await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })).text() }
  catch { return `no answer in ${ms / 1000} s` }
}
/** How the waiter `n`'s last invocation ended, once it has (or "running" after a few seconds). */
const settled = async (mf, n) => {
  let last = "running"
  for (let i = 0; i < 60 && last === "running"; i++) {
    await new Promise((r) => setTimeout(r, 50))
    last = JSON.parse(await text(mf, `/waiter4cf/${keyOf(n)}/last`))
  }
  return last
}
/** The `/call` body for the waiter `n`'s method. */
const callBody = (n, method) => JSON.stringify({ actor: "waiter4cf", key: `arg:${JSON.stringify({ n })}`, method })

const saved = console.error
const mf = make(["enable_request_signal"])
try {
  console.error = () => {}
  const cases = [
    ["ADV4-CF1 an aborted POST /call interrupts its invocation", "abort/call", "a1", (n) => callBody(n, "wait")],
    ["ADV4-CF2 an aborted POST /call to a streaming method interrupts its invocation", "abort/call", "a2", (n) => callBody(n, "watch")],
    ["ADV4-CF3 an aborted POST /<actor>/<key>/<method> interrupts its invocation", (n) => `abort/waiter4cf/${keyOf(n)}/wait`, "a3", () => ""],
    ["ADV4-CF4 an aborted POST /<actor>/<key>/<method> to a streaming method interrupts its invocation", (n) => `abort/waiter4cf/${keyOf(n)}/watch`, "a4", () => ""],
    ["ADV4-CF5 cancelling the body of POST /call's answer interrupts its invocation", "cancel/call", "c1", (n) => callBody(n, "wait")],
    ["ADV4-CF6 cancelling the body of POST /call's streamed answer interrupts its invocation", "cancel/call", "c2", (n) => callBody(n, "watch")],
    ["ADV4-CF7 cancelling the body of POST /<actor>/<key>/<method>'s streamed answer interrupts its invocation", (n) => `cancel/waiter4cf/${keyOf(n)}/watch`, "c3", () => ""]
  ]
  for (const [name, route, n, body] of cases) {
    await check(name, async () => {
      // (the actor exists, and has seen no invocation of wait or watch yet)
      assert.equal(JSON.parse(await text(mf, `/waiter4cf/${keyOf(n)}/last`)), "running")
      const how = await text(mf, `/drive/${typeof route === "function" ? route(n) : route}`, body(n))
      assert.notEqual(how, "answered", "the call answered: nothing went away")
      assert.equal(await settled(mf, n), "interrupted")
    })
  }
} finally { await mf.dispose() }
// ADV4-CF0: what the flag does. Without it the runtime never aborts the object's request signal: the same abort leaves
// the invocation running (this is why the docs name the flag).
const bare = make([])
try {
  await check("ADV4-CF0 without enable_request_signal the runtime does not deliver the abort to the object (the invocation runs on)", async () => {
    const how = await text(bare, "/drive/abort/call", callBody("z", "wait"))
    assert.equal(how, "aborted")
    await new Promise((r) => setTimeout(r, 1000))
    assert.equal(JSON.parse(await text(bare, `/waiter4cf/${keyOf("z")}/last`)), "running")
  })
} finally { console.error = saved; await bare.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
