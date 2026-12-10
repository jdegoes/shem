// Property suite: values at every Schema position on the Cloudflare provider, under Miniflare (the Cloudflare half of
// code/shem/test/properties/values.ts, pass 109): every shape of Shem's value catalog at every position Effect code
// reaches through `Http.provider` over the Worker (argument and result, error, elements, constructor, state, a triggered
// request's argument between two Durable Objects), also with Miniflare restarted over its storage before what the actor
// keeps is read back. A receiving method and a receipt are not offered over HTTP: refused, saying so. The value sent
// arrives (`toJson` equality), or is refused cleanly (an unregistered symbol, before it is sent); never garbled. The
// catalog, the actors and the probe are Shem's own (`shem/test-properties/values`).
// Environment: SHEM_PROPERTY_SEED, SHEM_PROPERTY_FAST=1 (each shape once: `npm test`).
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inspect } from "node:util"
import { build } from "esbuild"
import { Miniflare } from "miniflare"
import { Effect, Exit, Layer, Logger, Option, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Http, Method, Mode, ShemProvider } from "shem"
import { toJson } from "shem/provider"
import { agrees, makeValueActors, POSITIONS, probe, shapeOf, SHAPES } from "shem/test-properties/values"
import { combinations, Coverage, dimension, rng, seedOf } from "shem/test-properties/shapes"

let failures = 0
const show = (v) => inspect(v, { depth: 8, breakLength: 160 })
const dir = mkdtempSync(join(tmpdir(), "shem-cf-values-"))
const workerOut = join(dir, "worker.mjs")
await build({
  stdin: { contents: `import { Option, Schema } from "effect"
import { Actor, Call, Method, Mode } from "shem"
import { makeValueActors, shapeOf, SHAPES } from "shem/test-properties/values"
import { host } from "./shem-cloudflare.js"
const all = SHAPES.flatMap((s) => { const { v, rel } = makeValueActors(Schema, Actor, Call, Method, Mode, s, shapeOf(Schema, Option, s).schema); return [v, rel] })
const hosted = host({ actors: all })
export const ShemActor = hosted.ShemActor
export default hosted.worker
`, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022", outfile: workerOut, external: ["cloudflare:*"], logLevel: "error"
})
const make = (persist) => new Miniflare({ modules: true, scriptPath: workerOut, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist })
const PATHS = ["Cloudflare", "Cloudflare restarted"]
const unoffered = (position) => position === "receives" || position === "receipt"
const quiet = async (f) => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  try { return await f() } finally { Object.assign(console, saved) }
}
let runs = 0
const check = (shape, position, path) => quiet(async () => {
  const { schema, values, refused } = shapeOf(Schema, Option, shape)
  const defs = makeValueActors(Schema, Actor, Call, Method, Mode, shape, schema)
  const eq = (a, b) => agrees(toJson, schema, a, b)
  const persist = mkdtempSync(join(dir, "persist-"))
  let mf = make(persist)
  const scope = Effect.runSync(Scope.make())
  const ctx = await Effect.runPromise(Layer.buildWithScope(ShemProvider.remote({ actors: [defs.V, defs.R] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: (i, init) => mf.dispatchFetch(i, init) })), Layer.provide(Logger.layer([]))), scope))
  const inCtx = (e) => Effect.suspend(() => Effect.provide(e, ctx))
  try {
    for (const value of [...values, ...(refused ?? [])]) {
      const mustRefuse = (refused ?? []).includes(value)
      const other = values.find((x) => !eq(x, value)) ?? values[0]
      const r = `fv${++runs}`
      const seen = await Effect.runPromise(probe({ Effect, Exit, Ch, Actor }, defs, position, value, other, r, inCtx, eq))
      let after
      if (path === "Cloudflare restarted" && ["state", "make", "triggered argument"].includes(position) && seen.t === "got") {
        await mf.dispose(); mf = make(persist)
        const x = await Effect.runPromise(Effect.exit(Effect.timeout(inCtx(Actor.client(defs.V)({ r, m: position === "make" ? value : other }).read()), "8 seconds")))
        after = Exit.isSuccess(x) ? { t: "got", value: x.value } : { t: "refused", why: String(x.cause).split("\n")[0] }
      }
      if (mustRefuse) { if (seen.t !== "refused") return `${shape} ${show(value)} cannot cross, yet at ${position} it ${seen.t === "got" ? `arrived as ${show(seen.value)}` : seen.why}`; continue }
      for (const [what, p] of [["", seen], [" (read back after the restart)", after]]) {
        if (p === undefined) continue
        if (p.t === "garbled") return `${shape} ${show(value)} at ${position}${what}: ${p.why}`
        if (p.t === "refused" && !unoffered(position)) return `${shape} ${show(value)} at ${position}${what} was refused, though its Schema carries it: ${p.why}`
        if (p.t === "got" && unoffered(position)) return `${position} is not offered over HTTP, yet it answered ${show(p.value)}`
        if (p.t === "got" && !eq(value, p.value)) return `${shape} ${show(value)} at ${position}${what} arrived as ${show(p.value)}`
      }
    }
    return undefined
  } finally { await Effect.runPromise(Scope.close(scope, Exit.void)); await mf.dispose(); rmSync(persist, { recursive: true, force: true }) }
})

const started = Date.now()
try {
  const dims = [dimension("shape", SHAPES), dimension("position", POSITIONS), dimension("path", PATHS)]
  const cov = new Coverage("cloudflare values", dims, () => { failures++ })
  const rows = combinations(dims, 0, rng(seedOf(`${process.env.SHEM_PROPERTY_SEED ?? "shem"}:cloudflare-values`)))
  const bad = []
  for (const row of rows) {
    cov.saw(row)
    const why = await check(row.shape, row.position, row.path)
    if (why !== undefined) bad.push(`${Object.values(row).join(" / ")}\n    why: ${why}`)
  }
  const name = "cloudflare values: every Schema shape at every position through Http.provider over the Worker (restarted before the read): the value sent arrives, or is refused cleanly, never garbled"
  if (bad.length === 0) console.log(`ok - ${name} (every declared shape: ${rows.length} cases)`)
  else { failures++; console.log(`not ok - ${name}\n  ${bad.length} of ${rows.length} cases fail; the first ${Math.min(3, bad.length)}:\n  ${bad.slice(0, 3).join("\n  ")}`) }
  cov.report()
  console.log(`# ${rows.length} cases; ran in ${Date.now() - started} ms`)
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failures > 0 ? 1 : 0)
