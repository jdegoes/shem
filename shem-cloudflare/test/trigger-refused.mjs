// A trigger whose turn the actor's storage refuses, on Miniflare: as on memory and SQLite (shem/src/shem/internal/
// local.ts: a triggered request is kept in the store before it is queued, and a turn of it the store refuses is held
// and retried), the Worker keeps the trigger before its turn, answers 202, and applies it once the storage takes the
// turn, once; after an eviction too. Through Http.provider, `trigger` returns. (The Worker
// answered 500, the trigger lost: Http.provider's trigger failed although memory and SQLite had kept it.)
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { Effect, Layer, Schema } from "effect"
import { Actor, Http, Idempotency, ShemProvider } from "shem"
import { tempDir } from "./temp.mjs"

const definitions = `
const Tally = Actor.define("tallytr", { methods: { bump: { argument: Schema.String, result: Schema.Number }, seen: { result: Schema.Array(Schema.String) } } })
`
const source = `
import { Effect, Schema } from "effect"
import { Actor, Idempotency } from "shem"
import { host } from "./shem-cloudflare.js"
${definitions}
// (each bump records its argument)
const tally = Actor.implement(Tally)({
  state: Schema.Array(Schema.String), on: { start: () => ({ state: [] }) },
  methods: {
    bump: ({ argument, state, succeed }) => ({ state: [...state, argument], do: [succeed(state.length + 1)] }),
    seen: ({ state, succeed }) => [succeed(state)]
  }
})
const hosted = host({ actors: [tally] })
// (the storage refuses the next \`refuse\` snapshot commits holding a bump's argument (the test sets it); /evict evicts)
const plan = (globalThis.__planTr ??= { word: undefined, left: 0, refused: 0 })
const guarded = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    if (typeof a === "object" && a !== null && "hostParts" in a && plan.left > 0 && plan.word && JSON.stringify(a).includes(plan.word)) { plan.left--; plan.refused++; throw new Error("the storage is full (planned)") }
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(guarded(txn)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) {
    super(new Proxy(state, { get: (t, k) => k === "storage" ? guarded(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env)
    this.cut = state
  }
  async fetch(request) {
    if (new URL(request.url).pathname === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === "/plan") { plan.word = url.searchParams.get("word"); plan.left = Number(url.searchParams.get("left")); plan.refused = 0; return new Response("planned") }
    if (url.pathname === "/refused") return new Response(String(plan.refused))
    if (url.pathname === "/evict") { try { await env.SHEM.get(env.SHEM.idFromName("tallytr/arg:")).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {} return new Response("evicted") }
    return hosted.worker.fetch(request, env)
  }
}
`
const { Tally } = new Function("Actor", "Schema", `${definitions}; return { Tally }`)(Actor, Schema)
const dir = tempDir(join(tmpdir(), "shem-cf-tr-"))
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
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const post = async (path, body = "", headers = {}) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, headers, signal: AbortSignal.timeout(10000) })
  return { status: r.status, text: await r.text() }
}
const seen = async () => JSON.parse((await post("/tallytr/arg%3A/seen")).text)
/** Until `word` is applied (within `ms`), then a little longer: what the actor applied. */
const settled = async (word, ms = 5000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms && !(await seen()).includes(word)) await sleep(100)
  await sleep(800)
  return (await seen()).filter((s) => s === word)
}
const provider = ShemProvider.remote({ actors: [Tally] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: (url, init) => mf.dispatchFetch(url, init) })))
const saved = console.error
try {
  console.error = () => {}
  await check("TR-CF1 the control: a trigger no refusal touches is answered 202 and applied once", async () => {
    const r = await post("/tallytr/arg%3A/bump", '"plain"', { prefer: "respond-async", "idempotency-key": "k0" })
    assert.equal(r.status, 202, r.text)
    assert.deepEqual(await settled("plain"), ["plain"])
  })
  await check("TR-CF2 a trigger whose turn the storage refuses (three times) is answered 202, kept, and applied once the storage takes it", async () => {
    assert.equal((await post("/plan?word=held&left=3")).text, "planned")
    const r = await post("/tallytr/arg%3A/bump", '"held"', { prefer: "respond-async", "idempotency-key": "k1" })
    assert.equal(r.status, 202, `the trigger was not kept: ${r.status} ${r.text}`)
    assert.deepEqual(await settled("held"), ["held"])
    assert.equal((await post("/refused")).text, "3", "the control: the storage refused its turn three times")
  })
  await check("TR-CF3 one refused and then evicted before the retry is applied once, from storage", async () => {
    assert.equal((await post("/plan?word=evicted&left=1")).text, "planned")
    const r = await post("/tallytr/arg%3A/bump", '"evicted"', { prefer: "respond-async", "idempotency-key": "k2" })
    assert.equal(r.status, 202, r.text)
    await post("/evict")
    assert.deepEqual(await settled("evicted", 8000), ["evicted"])
  })
  await check("TR-CF4 through Http.provider: a trigger whose turn is refused returns, and is applied once", async () => {
    assert.equal((await post("/plan?word=client&left=2")).text, "planned")
    await Effect.runPromise(Effect.provide(Idempotency.withIdempotencyKey(Actor.client(Tally)().bump.trigger("client"), "k3"), provider))
    assert.deepEqual(await settled("client"), ["client"])
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
