// Adversarial regressions, pass 109, on the Cloudflare provider: each check is a bug found by pass 109's generators
// (code/shem/test/properties/options-sites.ts, every options object's values, run against this provider's `host`
// from its sources) and fails before its fix. Prints `ok - <name>` or `not ok - <name>` per check.
import assert from "node:assert/strict"
import { rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { build } from "esbuild"
import { tempDir } from "./temp.mjs"

let failed = false
const check = async (name, body) => {
  try { await body(); console.log(`ok - ${name}`) } catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e).split("\n").slice(0, 8).join("\n  ")}`) }
}
// (host, bundled for Node with Cloudflare's module stubbed: only its option checks run here)
const dir = tempDir(join(tmpdir(), "shem-cf-adv109-"))
const stub = join(dir, "cf-stub.mjs")
writeFileSync(stub, "export class DurableObject { constructor(state, env) { this.ctx = state; this.env = env } }\nexport class WorkerEntrypoint {}\nexport const env = {}\n")
const out = join(dir, "host.mjs")
await build({
  stdin: { contents: `export { host } from "./shem-cloudflare.js"\nexport { Actor, Fn } from "shem"\nexport { Schema } from "effect"\n`, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "node", target: "es2022", outfile: out, alias: { "cloudflare:workers": stub }, logLevel: "error"
})
const { host, Actor, Schema } = await import(pathToFileURL(out).href)
const refuses = (f, ...words) => {
  let m
  try { f() } catch (e) { m = e instanceof Error ? e.message : String(e) }
  assert.ok(m !== undefined, `taken, not refused (${words.join(", ")})`)
  for (const w of words) assert.ok(m.includes(w), `refused without naming ${w}: ${m}`)
  assert.ok(!/^Cannot read properties|is not a function|is not iterable/.test(m), `a TypeError naming no option: ${m}`)
}
const A = Actor.define("adv109cf", { methods: { ping: { result: Schema.String } } })
const a = Actor.implement(A)({ methods: { ping: ({ succeed }) => [succeed("pong")] } })

// ---------------------------------------------------------------- ADV109-CF1
// Cloudflare's `host` (src/shem-cloudflare.ts) checked only its options' keys (refuseUnknownKeys): a `functions` value
// that is no Layer was taken (every function then unimplemented, found only at a call); actors given as no list, or
// options that are no object, died with a TypeError naming no option; and a definition listed among the actors passed
// for an implementation (shem's `isImplementation` took `undefined === undefined`), dying later. Each is refused now,
// naming its option.
await check("ADV109-CF1 host refuses a functions value that is no Layer, actors that are no list or no implementations, and options that are no object, naming each", async () => {
  refuses(() => host({ actors: [a], functions: 3 }), "functions")
  refuses(() => host({ actors: [a], functions: "x" }), "functions")
  refuses(() => host({ actors: a }), "actors")
  refuses(() => host({ actors: [A] }), "actors")
  refuses(() => host("x"), "options")
  refuses(() => host(null), "options")
  host({ actors: [a] })
  host({ actors: [a], functions: null })
})

rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
