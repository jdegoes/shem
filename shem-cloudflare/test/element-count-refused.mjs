// A turn the actor's storage refuses leaves no element count ahead, on Miniflare: the wire is refused to its sender,
// which sends it again, and the turn applied then numbers its element from the same count, so the caller over a request
// hears every element once, then the end. (The count went up in memory before the write and stayed up when the write
// was refused: the element applied again was numbered one past, the caller saw a gap and heard interruption.)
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
const Long = Fn.define("longecr", { argument: { millis: Schema.Number }, result: Schema.String })
const long = Fn.implement(Long)(({ millis }) => Effect.as(Effect.sleep(millis), "worked"))
// (an element before a call, one after its answer and before another call, one after that one's, then the end)
const Job = Actor.define("jobecr", { make: { n: Schema.String }, methods: {
  steps: { argument: { millis: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
const job = Actor.implement(Job)({
  methods: {
    steps: Method.implement(Job.methods.steps)({ calls: { f: Call.one(Long), g: Call.one(Long) }, on: {
      start: ({ argument, request, emit }) => [emit(1), request.f(argument)],
      response: {
        f: ({ argument, request, emit }) => [emit(2), request.g(argument)],
        g: ({ response, emit, succeed }) => [emit(3), succeed(Exit.isSuccess(response) ? response.value : "failed")] } } })
  }
})
const hosted = host({ actors: [job], functions: long })
// (the storage refuses the next \`left\` writes that set an element count to \`count\`; /refused: how many it refused)
const plan = (globalThis.__planEcr ??= { count: undefined, left: 0, refused: 0 })
const guarded = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    if (typeof a === "object" && a !== null && plan.left > 0 && Object.entries(a).some(([key, value]) => key.startsWith("cel:") && (value === plan.count || value?.n === plan.count))) { plan.left--; plan.refused++; throw new Error("the storage is busy (planned)") }
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(guarded(txn)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? guarded(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env) }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === "/plan") { plan.count = Number(url.searchParams.get("count")); plan.left = Number(url.searchParams.get("left")); plan.refused = 0; return new Response("planned") }
    if (url.pathname === "/refused") return new Response(String(plan.refused))
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-ecr-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_CF_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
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
const post = async (path, body = "", ms = 20000) => {
  try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) }); return `${r.status} ${await r.text()}` }
  catch { return `no answer in ${ms / 1000} s` }
}
const saved = console.error
try {
  console.error = () => {}
  await check("ECR-CF1 the control: no write refused, the caller hears each element once, then the end", async () => {
    assert.equal(await post(`/jobecr/${encodeURIComponent('arg:{"n":"a"}')}/steps`, '{"millis":200}'), '200 {"element":1}\n{"element":2}\n{"element":3}\n{"result":"worked"}\n')
  })
  await check("ECR-CF2 the turn answering the second element (before another call) refused once by the storage, then applied again: the caller hears each element once, then the end", async () => {
    assert.equal(await post("/plan?count=2&left=1"), "200 planned")
    assert.equal(await post(`/jobecr/${encodeURIComponent('arg:{"n":"b"}')}/steps`, '{"millis":200}'), '200 {"element":1}\n{"element":2}\n{"element":3}\n{"result":"worked"}\n')
    assert.equal(await post("/refused"), "200 1", "the storage refused no write")
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
