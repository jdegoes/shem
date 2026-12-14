// Ticket 8, on Miniflare: an object evicted with sends still in its outbox sends them promptly, without another wire.
// A wire's sends to other objects are stored with its snapshot and go after it commits; an object evicted between
// the two kept them in storage, and sent them again only when a wire, or its alarm, next woke it, which might be never.
// Here the sender's turn tells a sink; the sender is evicted (`state.abort`) as it begins to send, and nothing reaches
// the sender again: the sink must still hear the tell, within a few seconds.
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
import { Effect, Schema } from "effect"
import { Actor, Fn, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const Sink = Actor.define("sink8cf", { methods: { note: { argument: Schema.String }, heard: { result: Schema.Array(Schema.String) } } })
const sink = Actor.implement(Sink)({ state: Schema.Array(Schema.String), on: { start: () => ({ state: [] }) },
  methods: { note: ({ state, argument }) => ({ state: [...state, argument] }), heard: ({ state, succeed }) => [succeed(state)] } })
// one turn: tells the sink (a triggered request, kept in the sender's outbox until it has gone), and answers
const Sender = Actor.define("sender8cf", { make: { n: Schema.String }, methods: { go: { argument: Schema.String } } })
const sender = Actor.implement(Sender)({
  methods: { go: Method.implement(Sender.methods.go)({ calls: { note: Call.one(Sink.methods.note) },
    on: { start: ({ argument, trigger, succeed }) => [trigger.note(argument, Actor.idFor(Sink)()), succeed(undefined)] } }) }
})
const hosted = host({ actors: [sink, sender] })
// the sender's object evicted once, as it begins its first send to the sink (its turn, outbox included, committed:
// the send waits a moment so the commit is durable, then the object is aborted and the send never leaves)
let evicted = false
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) {
    super(state, { SHEM: { idFromName: (n) => env.SHEM.idFromName(n), get: (id) => {
      const stub = env.SHEM.get(id)
      return { fetch: async (url, init) => {
        if (!evicted && String(url).endsWith("/deliver") && String(init?.body ?? "").includes('"name":"sink8cf/')) {
          evicted = true
          await new Promise((r) => setTimeout(r, 100))
          state.abort("evicted as it sends its outbox")
          throw new Error("evicted")
        }
        return stub.fetch(url, init)
      } }
    } } })
  }
}
export default hosted.worker
`
const dir = tempDir(join(tmpdir(), "shem-cf-t8-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (path, body = "", headers = {}, ms = 10000) => {
  try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, headers, signal: AbortSignal.timeout(ms) }); return `${r.status} ${await r.text()}` }
  catch { return `no answer in ${ms / 1000} s` }
}
const saved = console.error
try {
  console.error = () => {}
  await check("ADV8-CF1 an object evicted with a pending outbox sends it promptly, without another wire", async () => {
    // (fire and forget: answered 202 once the sender's turn has committed, before its sends go)
    assert.equal(await post(`/sender8cf/${encodeURIComponent('arg:{"n":"a"}')}/go`, '"hello"', { prefer: "respond-async" }), "202 null")
    // only the sink is asked from here on: nothing reaches the sender's object
    let heard = "[]"
    for (let i = 0; i < 50 && heard === "[]"; i++) {
      await new Promise((r) => setTimeout(r, 100))
      heard = (await post(`/sink8cf/${encodeURIComponent("arg:")}/heard`)).replace(/^200 /, "")
    }
    assert.equal(heard, '["hello"]', "the tell kept in the evicted sender's outbox never went")
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
