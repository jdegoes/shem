// Adversarial regressions for the Cloudflare provider, pass 53, on Miniflare
// (as test/adversarial52.mjs). Each check prints `ok - <name>` or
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
// ADV53-CF1: \`Timer.Sleep\` takes any number of millis, so a timer's \`at\` (host.ts \`begin\`: now + millis) may
// be fractional. shem-cloudflare.ts \`schedule\` calls \`storage.setAlarm(at)\`, which keeps whole milliseconds
// (it truncates: \`getAlarm()\` answers floor(at)), so the alarm runs at floor(at), when Date.now() is floor(at) < at.
// \`alarm\` then finds the timer not yet due (\`t.at <= now\` fails), takes it as \`next\` and calls
// \`setAlarm(next)\`, truncated again to the very time of the alarm now running, which workerd never runs again:
// the timer is stuck until some other timer's alarm, and the sleep (here 30.5 ms) never ends.
// ADV53-CF2: decision 234 keys each durable timer \`timer:<floor(at) padded>:<seq>\` (\`timerKey\`), and \`alarm\`
// fires the due ones in key order; two sleeps started in one turn due at different times within one millisecond
// ("a" 30.9 ms, "b" 30.1 ms: Workers freeze Date.now(), so their \`at\`s differ by 0.8 ms) get keys that tie in
// their time, and the sequence fires "a" (set first) before "b", which is due earlier. TestRuntime's \`advance\`
// fires the earliest due first ("b"). (Fails by ADV53-CF1's hang too until that is fixed.)
const One = Actor.define("one53cf", { methods: { rest: { result: Schema.String } } })
const one = Actor.implement(One)({
  methods: {
    rest: Method.implement(One.methods.rest)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ request }) => [request.t({ millis: 30.5 })], response: { t: ({ succeed }) => [succeed("rested")] } }
    })
  }
})
const Frac = Actor.define("frac53cf", { methods: { order: { result: Schema.String } } })
const frac = Actor.implement(Frac)({
  methods: {
    order: Method.implement(Frac.methods.order)({
      calls: { a: Call.one(Timer.Sleep), b: Call.one(Timer.Sleep) },
      on: {
        // "b" is due 0.8 ms before "a": "b" ends first, the invocation succeeds "b"
        start: ({ request }) => [request.a({ millis: 30.9 }), request.b({ millis: 30.1 })],
        response: { a: ({ succeed }) => [succeed("a")], b: ({ succeed }) => [succeed("b")] }
      }
    })
  }
})
const { ShemActor, worker } = host({ actors: [one, frac] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv53-")), "worker.mjs")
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
  await check("ADV53-CF1 a sleep of a fractional number of millis ends", async () => {
    const seen = {}
    for (let i = 0; i < 10; i++) {
      const r = await post(`/one53cf/${encodeURIComponent("arg:")}/rest`)
      seen[r.text] = (seen[r.text] ?? 0) + 1
    }
    assert.deepEqual(seen, { '"rested"': 10 })
  })
  await check("ADV53-CF2 a timer due earlier within the same millisecond fires first (as on TestRuntime and memory)", async () => {
    const seen = {}
    for (let i = 0; i < 10; i++) {
      const r = await post(`/frac53cf/${encodeURIComponent("arg:")}/order`)
      seen[r.text] = (seen[r.text] ?? 0) + 1
    }
    assert.deepEqual(seen, { '"b"': 10 })
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
