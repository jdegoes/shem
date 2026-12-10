// Adversarial regressions for the Cloudflare provider, pass 26, on Miniflare
// (as test/adversarial24.mjs), decision 208. Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Schema, Exit } from "effect"
import { Actor, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV26-CF1: a streaming method an actor calls on itself (request(self) is supported, decision 185).
// The request's outgoing handle and the invocation's incoming handle are the same id, and
// ActorHost.elementOn (shem host.ts) looks in outgoing first: the callee's emit is encoded through the
// request's receives Schema (Never), the turn crashes ("Expected never"), and the self-call ends
// interrupted, so done.p sees no result and the caller gets [-1] instead of [1,2,3].
const Self = Actor.define("self26cf", { methods: { nums: { yields: Schema.Number, result: Schema.Number }, go: { result: Schema.Array(Schema.Number) } } })
const self = Actor.implement(Self)({
  methods: {
    nums: Method.implement(Self.methods.nums)({ on: { start: ({ emit, succeed }) => [emit(1), emit(2), succeed(3)] } }),
    go: Method.implement(Self.methods.go)({
      state: Schema.Array(Schema.Number),
      calls: { p: Call.one(Self.methods.nums) },
      on: {
        start: ({ argument, request, self }) => { const state = (() => [])(argument); return { state, do: [request.p(undefined, self)] } },
        emitted: { p: ({ state, element }) => ({ state: [...state, element], do: [] }) },
        response: { p: ({ state, response, succeed }) => [succeed([...state, Exit.isSuccess(response) ? response.value : -1])] }
      }
    })
  }
})
const { ShemActor, worker } = host({ actors: [self] })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv26-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: join(out, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (path, body) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}

try {
  await check("ADV26-CF1 a streaming method an actor calls on itself yields its elements to the calling node", async () => {
    const r = await post(`/self26cf/${encodeURIComponent("arg:")}/go`)
    assert.deepEqual({ status: r.status, text: r.text }, { status: 200, text: "[1,2,3]" })
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
