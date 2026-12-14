// Adversarial regressions for the Cloudflare provider, pass 52, on Miniflare
// (as test/adversarial51.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV52-CF1: since decision 233 each durable timer is stored under \`timer:<padded at>:<random UUID>\`
// (shem-cloudflare.ts \`timerKey\`), and \`alarm\` fires the due ones in the order \`storage.list\` returns their keys.
// Two timers due at the same millisecond (two sleeps of one length started in one turn: Workers freeze
// Date.now() during a request, so any two in one request) are ordered by their random UUIDs: they fire in
// either order, about half the time each. Before decision 233 they fired in the order scheduled (the
// stored array's), as TestRuntime's \`advance\` (the first of equal times) fires them, so a test there
// always sees the first win. (memory and Effect Cluster: shem/test/adversarial52.ts.)
const Pair = Actor.define("pair52cf", { methods: { order: { result: Schema.String } } })
const pair = Actor.implement(Pair)({
  methods: {
    order: Method.implement(Pair.methods.order)({
      calls: { a: Call.one(Timer.Sleep), b: Call.one(Timer.Sleep) },
      on: {
        // two sleeps of one length, "a" scheduled first: "a" ends first, the invocation succeeds "a"
        start: ({ request }) => [request.a({ millis: 30 }), request.b({ millis: 30 })],
        response: { a: ({ succeed }) => [succeed("a")], b: ({ succeed }) => [succeed("b")] }
      }
    })
  }
})
const { ShemActor, worker } = host({ actors: [pair] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv52-")), "worker.mjs")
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
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), 5000)
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", signal: ac.signal, ...(body === undefined ? {} : { body }) })
    return { status: r.status, text: await r.text() }
  } catch (e) { return { status: "timeout", text: String(e?.message ?? e) } } finally { clearTimeout(t) }
}

try {
  await check("ADV52-CF1 timers due at the same millisecond fire in the order scheduled (as before decision 233, and as on TestRuntime)", async () => {
    const seen = {}
    for (let i = 0; i < 20; i++) {
      const r = await post(`/pair52cf/${encodeURIComponent("arg:")}/order`)
      seen[r.text] = (seen[r.text] ?? 0) + 1
    }
    assert.deepEqual(seen, { '"a"': 20 })
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
