// Ticket 13's deploys on Cloudflare, shared by deploys.mjs and properties-deploys.mjs: a "deploy" disposes of the
// runtime (Miniflare) running one version's Worker and starts one running another's over the same persisted Durable
// Object storage. Each version's Worker is built once (test/deploys-app.ts, bundled), and this process reads ticket
// 13's actors from the same file (built for Node, over this package's `shem`), calling the Worker through
// `Http.provider`, as any caller over HTTP does.
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Effect, Layer, Logger } from "effect"
import { Http, ShemProvider } from "shem"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const dir = tempDir(join(tmpdir(), "shem-cf-deploys-"))
const here = new URL(".", import.meta.url).pathname
const appFile = join(dir, "deploys-app.mjs")
// (its packages, `shem` and `effect`, imported from this package's own, by their file URLs: the build is in a temporary
// folder, outside this package)
const own = { name: "own-packages", setup: (b) => b.onResolve({ filter: /^(shem|effect)(\/.*)?$/ }, (a) => ({ path: import.meta.resolve(a.path), external: true })) }
await build({ entryPoints: [join(here, "deploys-app.ts")], bundle: true, format: "esm", platform: "node", outfile: appFile, plugins: [own], logLevel: "error" })
/** Ticket 13's actors, as this process reads them. */
export const app = await import(appFile)

const built = new Map()
/** The Worker of a version of `dpl` (and of the caller and function, `which`: 1 for v1's, 2 for the later ones). */
const workerOf = async (version, which) => {
  const k = `${version}-${which}`
  if (built.has(k)) return built.get(k)
  const source = `
import { counter, holder, caller, f1, f2 } from "../test/deploys-app.ts"
import { host } from "./shem-cloudflare.js"
const hosted = host({ actors: [counter(${JSON.stringify(version)}), holder, caller(${which})], functions: ${which === 1 ? "f1" : "f2"} })
export const ShemActor = hosted.ShemActor
export default hosted.worker
`
  const out = join(tempDir(join(dir, `w-${k}-`)), "worker.mjs")
  await build({
    stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
    bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
    outfile: out, external: ["cloudflare:*"], logLevel: "error"
  })
  built.set(k, out)
  return out
}

/** A fresh store: a folder the runtimes of a case persist their objects' storage in. */
export const freshStore = () => tempDir(join(dir, "store-"))

/** `program` run against a runtime of `version` over `store` (and the caller and function of `which`), the runtime
 *  then disposed of: one process of the deploy. Calls go through Http.provider, for the definitions in `actors`. */
export const deployed = (version, store, program, which = 1, actors = [version === "removed" ? app.CounterLess : app.Counter, app.Holder, app.Caller]) => Effect.gen(function* () {
  const script = yield* Effect.promise(() => workerOf(version, which))
  const mf = new Miniflare({
    modules: true, scriptPath: script, modulesRoot: join(script, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: store
  })
  const env = ShemProvider.remote({ actors }).pipe(
    Layer.provideMerge(Http.provider("http://shem", { fetch: (input, init) => mf.dispatchFetch(input, init) })), Layer.provide(Logger.layer([])))
  return yield* Effect.ensuring(Effect.provide(program, env), Effect.promise(() => mf.dispose()))
})
