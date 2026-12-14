// Adversarial regressions for the Cloudflare provider, pass 61, on Miniflare
// (as test/adversarial53.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import { Actor } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV61-CF1: decision 242 reads an argument typed as a union of void and undefined as taking nothing at runtime
// (internal/tools.ts \`nothingAst\`), but the Worker's HTTP route keeps its own test (shem-cloudflare.ts:294,
// \`none = ast._tag === "Void" || ast._tag === "Undefined"\`): with no body the argument is \`undefined\`, which
// \`fromJson\` decodes through the union's JSON codec (both members read as null) and refuses, so the route answers
// 400 "the argument does not match" for a method every client form calls with nothing, where a Schema.Void
// argument is answered 200. (Shem's Http.handler has the same copy: shem/test/adversarial61.ts ADV61-1.)
const Bell = Actor.define("bell61cf", { methods: { ring: { argument: Schema.Union([Schema.Void, Schema.Undefined]), result: Schema.String }, ding: { result: Schema.String } } })
const bell = Actor.implement(Bell)({ methods: { ring: ({ succeed }) => [succeed("rang")], ding: ({ succeed }) => [succeed("dinged")] } })
const { ShemActor, worker } = host({ actors: [bell] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv61-")), "worker.mjs")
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
    return `${r.status} ${await r.text()}`
  } catch (e) { return `timeout ${String(e?.message ?? e)}` } finally { clearTimeout(t) }
}

try {
  await check("ADV61-CF1 the Worker's HTTP route: a method whose argument is void | undefined takes no body, as a void one does", async () => {
    const key = encodeURIComponent("arg:")
    assert.deepEqual({ ding: await post(`/bell61cf/${key}/ding`), ring: await post(`/bell61cf/${key}/ring`) },
      { ding: `200 "dinged"`, ring: `200 "rang"` })
  })
} finally {
  await mf.dispose()
}
process.exit(failed ? 1 : 0)
