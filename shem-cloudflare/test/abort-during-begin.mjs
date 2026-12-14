// A caller over a request that goes away at any moment interrupts its call, on Miniflare: also while the function
// object is still keeping the call (`/fncall`) or looking it up to run it again (`/fnattach`), before the caller is
// attached to it, and when it was gone before the object began. (The waiter was registered only once the call was kept,
// so an abort meanwhile found no one to stop, and one seen as it attached returned without stopping it: the call ran on
// to its end, its caller gone.)
//
// Miniflare passes a caller's abort to an object only once the object's answer has begun, so these checks hand the
// object's `/fncall` and `/fnattach` a signal of their own, aborted at the moment each check names, as workerd's
// `enable_request_signal` may abort it at any moment. (The Worker's port also sends the interruption by `/fn`, which
// the runtime may cancel once the caller outside has gone: the abort is what must not be lost.)
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Schema } from "effect"
import { Fn } from "shem"
import { host } from "./shem-cloudflare.js"
// (a call that sleeps, recording whether it ran to its end or was interrupted)
const Nap = Fn.define("napadb", { argument: { id: Schema.String, millis: Schema.Number }, result: Schema.String })
const nap = Fn.implement(Nap)(({ id, millis }) => Effect.suspend(() => {
  const run = (globalThis.__runsAdb ??= {})[id] = { started: true, done: false, interrupted: false }
  return Effect.sleep(millis).pipe(Effect.as("rested"), Effect.tap(() => Effect.sync(() => { run.done = true })), Effect.onInterrupt(() => Effect.sync(() => { run.interrupted = true })))
}))
const hosted = host({ actors: [], functions: nap })
// (the function object's storage held back while planned: \`put\` ms on each write of a call's record, \`get\` ms on
// each read of one)
const plan = (globalThis.__planAdb ??= { put: 0, get: 0 })
const slow = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return async (a, ...r) => { if (plan.put > 0 && typeof a === "object" && a !== null && Object.keys(a).some((x) => x.startsWith("fcall:"))) await new Promise((res) => setTimeout(res, plan.put)); return v.call(t, a, ...r) }
  if (k === "get") return async (a, ...r) => { if (plan.get > 0 && typeof a === "string" && a.startsWith("fcall:")) await new Promise((res) => setTimeout(res, plan.get)); return v.call(t, a, ...r) }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(slow(txn)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? slow(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env); this.raw = state }
  async fetch(request) {
    const url = new URL(request.url)
    // (evicted: its memory, the calls it runs with it, lost; what it keeps stays)
    if (url.pathname === "/evict") { this.raw.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/keys") return Response.json([...(await this.raw.storage.list()).keys()])
    // (the object's own /fncall or /fnattach, its signal aborted \`abort\` ms on (-1: before it begins); its answer read
    // until then)
    if (url.pathname === "/selftest") {
      const { route, id, millis, handle, abort } = await request.json()
      const controller = new AbortController()
      if (abort < 0) controller.abort()
      else setTimeout(() => controller.abort(), abort)
      const r = route === "fncall"
        ? await super.fetch(new Request("https://shem/fncall", { method: "POST", signal: controller.signal, body: JSON.stringify({ wire: { t: "call", handle, name: "napadb", argument: { id, millis }, key: "k-" + id, replyTo: { kind: "client", id: handle } } }) }))
        : await super.fetch(new Request("https://shem/fnattach", { method: "POST", signal: controller.signal, body: JSON.stringify({ handle }) }))
      const reader = r.body.getReader()
      let text = ""
      for (;;) {
        const next = await Promise.race([reader.read(), new Promise((res) => setTimeout(() => res({ timeout: true }), Math.max(abort, 0) + 50))])
        if (next.timeout || next.done) break
        text += new TextDecoder().decode(next.value)
      }
      return new Response(text)
    }
    return super.fetch(request)
  }
}
const object = (env) => env.SHEM.get(env.SHEM.idFromName("shem.fn/adb"))
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === "/runs") return new Response(JSON.stringify(globalThis.__runsAdb ?? {}))
    if (url.pathname === "/plan") { plan.put = Number(url.searchParams.get("put") ?? 0); plan.get = Number(url.searchParams.get("get") ?? 0); return new Response("planned") }
    if (url.pathname === "/selftest") return object(env).fetch("https://shem/selftest", { method: "POST", body: await request.text() })
    // (a call kept in the object whose caller was cut off by an eviction: begun, its run under way, then the object
    // evicted, which loses the run and the request attached to it, so nothing interrupts the call; it stays kept, to run
    // again, here from the /fnattach a check makes, before the watchdog alarm 10 s on. Answered "kept" once the object,
    // back, still keeps the call, and the run was not interrupted)
    if (url.pathname === "/keep") {
      const { id, millis, handle } = await request.json()
      const r = await object(env).fetch("https://shem/fncall", { method: "POST", body: JSON.stringify({ wire: { t: "call", handle, name: "napadb", argument: { id, millis }, key: "k-" + id, replyTo: { kind: "client", id: handle } } }) })
      const reader = r.body.getReader()
      await reader.read()
      try { await object(env).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {}
      await reader.cancel().catch(() => {})
      const keys = await (await object(env).fetch("https://shem/keys", { method: "POST", body: "{}" })).json()
      const run = (globalThis.__runsAdb ?? {})[id]
      if (!keys.includes("fcall:" + handle) || run === undefined || run.interrupted) return new Response("not kept: " + JSON.stringify({ keys, run }))
      return new Response("kept")
    }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-adb-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_CF_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const get = async (path) => (await mf.dispatchFetch(`http://shem${path}`)).text()
const post = async (path, body) => (await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body: JSON.stringify(body) })).text()
const runs = async () => JSON.parse(await get("/runs"))
const interrupted = (run, what) => assert.ok(run !== undefined && run.interrupted && !run.done, `${what}: the call ran on after its caller went away: ${JSON.stringify(run)}`)
const saved = console.error
try {
  console.error = () => {}
  await check("ADB-CF1 the control: a call whose caller stays to its end runs to its end; one whose caller goes away once attached is interrupted", async () => {
    assert.match(await post("/selftest", { route: "fncall", id: "stays", millis: 200, handle: "hf-stays", abort: 1000 }), /^{"run":"[^"]+"}\n{"_tag":"Success","value":"rested","n":0}\n$/)
    assert.deepEqual((await runs()).stays, { started: true, done: true, interrupted: false })
    await post("/selftest", { route: "fncall", id: "attached", millis: 1500, handle: "hf-attached", abort: 300 })
    await sleep(2000)
    interrupted((await runs()).attached, "attached")
  })
  await check("ADB-CF2 a /fncall aborted while its call is still being kept (its record's write held 800 ms) is interrupted", async () => {
    assert.equal(await get("/plan?put=800"), "planned")
    await post("/selftest", { route: "fncall", id: "keeping", millis: 2500, handle: "hf-keeping", abort: 300 })
    await sleep(1200)
    assert.equal(await get("/plan"), "planned")
    await sleep(2500)
    interrupted((await runs()).keeping, "keeping")
  })
  await check("ADB-CF3 a /fncall whose caller was gone before the object began (its signal aborted already) is interrupted", async () => {
    await post("/selftest", { route: "fncall", id: "early", millis: 1500, handle: "hf-early", abort: -1 })
    await sleep(2000)
    interrupted((await runs()).early, "early")
  })
  await check("ADB-CF4 a /fnattach aborted while the call kept is still being looked up (its record's read held 800 ms) is interrupted", async () => {
    assert.equal(await post("/keep", { id: "attaching", millis: 3000, handle: "hf-attaching" }), "kept")
    await sleep(200)
    assert.equal(await get("/plan?get=800"), "planned")
    await post("/selftest", { route: "fnattach", handle: "hf-attaching", abort: 300 })
    await sleep(1200)
    assert.equal(await get("/plan"), "planned")
    await sleep(2500)
    interrupted((await runs()).attaching, "attaching")
  })
  await check("ADB-CF5 a /fnattach whose caller was gone before the object began is interrupted", async () => {
    assert.equal(await post("/keep", { id: "gone", millis: 2000, handle: "hf-gone" }), "kept")
    await sleep(200)
    await post("/selftest", { route: "fnattach", handle: "hf-gone", abort: -1 })
    await sleep(2500)
    interrupted((await runs()).gone, "gone")
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
