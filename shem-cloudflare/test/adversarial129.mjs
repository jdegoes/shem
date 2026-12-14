// Adversarial checks for the Cloudflare provider, pass 129, on Miniflare (as test/adversarial121.mjs), under decision
// 297. Decision 321 made `Fn.implement` and `Fn.intercept` leave the idempotency key out of the context they provide
// inside each call. These check the key paths on Cloudflare: an actor's request to a function reads a key derived from
// its invocation's (an `Idempotency-Key` header's, or a fresh one), the same for the same header and another for
// another, and a function it calls keeps that key; an implementation's own retry policy gives each attempt its own key.
// Each prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Schedule, Schema, Exit } from "effect"
import { Actor, Fn, Idempotency, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const Inner = Fn.define("adv129finner", { result: Schema.String })
const inner = Fn.implement(Inner)(() => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => String(k)))
const Outer = Fn.define("adv129fouter", { result: Schema.String })
const outer = Fn.implement(Outer)(() => Effect.gen(function* () {
  const mine = String(yield* Effect.service(Idempotency.IdempotencyKey))
  return \`\${mine}|\${yield* Fn.client(Inner)()}\`
}))
// (it fails the first two attempts of each invocation under its own policy, and answers every attempt's key)
const keys = new Map()
const Flaky = Fn.define("adv129fflaky", { result: Schema.String, error: Schema.Literal("again") })
const flaky = Fn.implement(Flaky)(() => Effect.flatMap(Effect.service(Idempotency.IdempotencyKey), (k) => {
  const all = [...(keys.get("x") ?? []), String(k)]
  keys.set("x", all)
  return all.length % 3 !== 0 ? Effect.fail("again") : Effect.succeed(all.slice(-3).join(","))
}), { retry: Schedule.recurs(5) })
const Asker = Actor.define("adv129fasker", { methods: { go: { result: Schema.String }, flaky: { result: Schema.String } } })
const asker = Actor.implement(Asker)({
  methods: {
    go: Method.implement(Asker.methods.go)({
      calls: { f: Call.one(Outer) },
      on: { start: ({ request }) => [request.f()], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } }
    }),
    flaky: Method.implement(Asker.methods.flaky)({
      calls: { f: Call.one(Flaky) },
      on: { start: ({ request }) => [request.f()], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } }
    })
  }
})
const hosted = host({ actors: [asker], functions: Layer.mergeAll(inner, outer.pipe(Layer.provide(inner)), flaky) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-adv129-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source.replace('import { Effect, Schedule, Schema, Exit } from "effect"', 'import { Effect, Layer, Schedule, Schema, Exit } from "effect"'), resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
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
/** The answer's JSON value (a string result), or the status and body. */
const post = async (method, key, ms = 30000) => {
  try {
    const r = await mf.dispatchFetch(`http://shem/adv129fasker/${encodeURIComponent("arg:")}/${method}`, { method: "POST", body: "", headers: key === undefined ? {} : { "idempotency-key": key }, signal: AbortSignal.timeout(ms) })
    const text = await r.text()
    return r.status === 200 ? JSON.parse(text) : `${r.status} ${text.slice(0, 200)}`
  } catch (e) { return `no answer in ${ms / 1000} s` }
}
const saved = console.error
try {
  console.error = () => {}
  await check("ADV129-CF1 an actor's request reads a key derived from its invocation's (the same for the same header, another for another, a fresh one with none), and a function it calls keeps it", async () => {
    const answers = [await post("go", "h-129"), await post("go", "h-129"), await post("go", "g-129"), await post("go"), await post("go")]
    const pairs = answers.map((a) => typeof a === "string" ? a.split("|") : [])
    const wrong = []
    for (const [i, p] of pairs.entries()) if (p.length !== 2 || p[0] !== p[1] || ["h-129", "g-129", "undefined", ""].includes(p[0])) wrong.push(`answer ${i}: ${answers[i]}`)
    if (wrong.length === 0) {
      if (pairs[0][0] !== pairs[1][0]) wrong.push(`one header derived two keys: ${pairs[0][0]}, ${pairs[1][0]}`)
      if (new Set([pairs[0][0], pairs[2][0], pairs[3][0], pairs[4][0]]).size !== 4) wrong.push(`keys alike: ${JSON.stringify(answers)}`)
    }
    if (wrong.length > 0) throw new Error(wrong.join("\n"))
  })
  await check("ADV129-CF2 an implementation's own retry policy: each attempt reads its own key", async () => {
    const a = await post("flaky", "f-129")
    const attempts = typeof a === "string" ? a.split(",") : []
    if (attempts.length !== 3 || new Set(attempts).size !== 3 || attempts.some((k) => k === "undefined" || k === "" || k === "f-129")) throw new Error(`answered ${a}`)
  })
} finally {
  console.error = saved
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
