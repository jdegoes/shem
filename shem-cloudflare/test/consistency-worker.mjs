// The consistency model's Worker (shem/test-properties/consistency), instrumented for the property suites
// (properties-consistency.mjs, properties-faults.mjs): a refused commit (the first put of cnsact whose snapshot's log
// holds an id in the REFUSE binding, once each), an eviction (EVICT: once, at cnsact's first commit applying another
// object's wire), and two routes: `/__faults` (what was refused, whether it evicted; with `?close`, refusing nothing from then on:
// the read before a restart, so a refusal either is in its answer or never comes) and `/__keys?name=<object name>`
// (the keys an object's storage holds, for the bookkeeping check). Echo's delays are drawn from a stream of the SEED
// binding (the property seed and the case, which every `make` names): a failing case replays.
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

export const buildWorker = async (prefix) => {
  const dir = tempDir(join(tmpdir(), prefix))
  const workerOut = join(dir, "worker.mjs")
  await build({
    stdin: { contents: `import { Effect, Schema } from "effect"
  import { Actor, Call, Fn, Method, Mode, Timer } from "shem"
  import { makeConsistency } from "shem/test-properties/consistency"
  import { rng, seedOf } from "shem/test-properties/shapes"
  import { host } from "./shem-cloudflare.js"
  const { cons, src, relay, Echo } = makeConsistency(Schema, Actor, Call, Method, Mode, Timer, Fn)
  // (Echo's delays: the stream of the SEED binding, set by the first request or object to see it)
  let rand
  const seeded = (env) => { if (rand === undefined) { if (!env.SEED) throw new Error("the consistency Worker needs its SEED binding"); rand = rng(seedOf(env.SEED)) } }
  const hosted = host({ actors: [cons, src, relay], functions: Fn.implement(Echo)(({ id }) => Effect.as(Effect.suspend(() => Effect.sleep(Math.floor(rand() * 3))), id)) })
  // (a refused commit: the first put of cnsact whose snapshot's log holds an id in REFUSE, once each; an eviction:
  // once, at cnsact's first commit applying another object's wire, when EVICT is set)
  // (closed: by the read before a restart. A refusal falling while that read was on its way, after its answer was
  // made, was lost with this Miniflare, and the message it refused, unexcused, judged lost)
  const refused = []
  let evicted = false, closed = false
  const logOf = (entries) => {
    const text = Object.values(entries).filter((v) => typeof v === "string").join("")
    const m = /"log":\\[([^\\]]*)\\]/.exec(text)
    try { return m ? JSON.parse("[" + m[1] + "]") : [] } catch { return [] }
  }
  // (cnsact's commits: they name the object, "cnsact/...", beside its snapshot's chunks)
  const isCons = (a) => "hostParts" in a && JSON.stringify(a).includes("cnsact/")
  const guarded = (storage, state, env) => new Proxy(storage, { get: (t, k) => {
    const v = Reflect.get(t, k, t)
    if (typeof v !== "function") return v
    if (k === "put") return (a, ...r) => {
      if (typeof a === "object" && a !== null && isCons(a)) {
        const log = logOf(a)
        if (!closed) for (const id of (env.REFUSE ? env.REFUSE.split(",") : [])) if (!refused.includes(id) && log.includes(id)) { refused.push(id); throw new Error("the storage is full (planned refusal of " + id + ")") }
        if (env.EVICT === "1" && !evicted && Object.keys(a).some((x) => x.startsWith("from:"))) { evicted = true; state.abort("evicted while applying a wire") }
      }
      return v.call(t, a, ...r)
    }
    if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(guarded(txn, state, env)), ...r)
    return v.bind(t)
  } })
  export class ShemActor extends hosted.ShemActor {
    constructor(state, env) {
      seeded(env)
      super(new Proxy(state, { get: (t, k) => k === "storage" ? guarded(t.storage, t, env) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env)
      const fetch = this.fetch.bind(this)
      this.fetch = async (request) => new URL(request.url).pathname === "/__keys" ? Response.json([...(await state.storage.list()).keys()]) : fetch(request)
    }
  }
  export default {
    fetch: (request, env, ctx) => {
      seeded(env)
      const url = new URL(request.url)
      if (url.pathname === "/__faults") { if (url.searchParams.has("close")) closed = true; return Response.json({ refused, evicted }) }
      if (url.pathname === "/__keys") return env.SHEM.get(env.SHEM.idFromName(url.searchParams.get("name"))).fetch("https://shem/__keys")
      return hosted.worker.fetch(request, env, ctx)
    },
    ...(hosted.worker.scheduled ? { scheduled: hosted.worker.scheduled } : {})
  }
  `, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
    bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022", outfile: workerOut, external: ["cloudflare:*"], logLevel: "error"
  })
  // (the bindings name SEED, the stream of Echo's delays, besides REFUSE and EVICT)
  const make = (persist, bindings) => new Miniflare({ modules: true, scriptPath: workerOut, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist, bindings })
  return { dir, make }
}
