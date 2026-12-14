// Adversarial regressions for the Cloudflare provider, pass 27, on Miniflare
// (as test/adversarial26.mjs), decision 209. Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema, Exit } from "effect"
import { Actor, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV27-CF1: a self-call made at the actor's root (a one-turn method's call into a root slot) puts two
// root children under one handle: the request node [p, ""] and the callee's invocation [approve, h].
// succeedFor(h) (the guide's approval pattern) goes through the engine's holderOf, whose childByHandle
// returns the request node (created first): the request is removed with no done, the approval stays open.
const Appr = Actor.define("appr27cf", { methods: {
  approve: { result: Schema.Number },
  go: {},
  decide: { argument: Schema.Number },
  get: { result: Schema.Struct({ got: Schema.Number, open: Schema.Number }) }
} })
const appr = Actor.implement(Appr)({
  state: Schema.Number,
  calls: { p: Call.one(Appr.methods.approve) },
  on: { start: () => ({ state: 0 }), response: { p: ({ response }) => ({ state: Exit.isSuccess(response) ? response.value : -1, do: [] }) } },
  methods: {
    approve: Method.implement(Appr.methods.approve)({}),
    go: ({ request, self }) => [request.p(undefined, self)],
    decide: ({ serving, argument, succeedFor }) => Object.values(serving.approve).map((h) => succeedFor(h, argument)),
    get: ({ state, serving, succeed }) => [succeed({ got: state, open: Object.keys(serving.approve).length })]
  }
})
const { ShemActor, worker } = host({ actors: [appr] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv27-")), "worker.mjs")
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
  await check("ADV27-CF1 succeedFor on an invocation an actor serves to its own root-level request ends it (the request hears done)", async () => {
    const at = `/appr27cf/${encodeURIComponent("arg:")}`
    const go = await post(`${at}/go`)
    const decide = await post(`${at}/decide`, "42")
    await new Promise((r) => setTimeout(r, 200))
    const get = await post(`${at}/get`)
    assert.deepEqual({ go: go.status, decide: decide.status, get: get.text }, { go: 200, decide: 200, get: '{"got":42,"open":0}' })
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
