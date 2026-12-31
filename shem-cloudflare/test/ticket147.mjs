// Ticket 147 on Cloudflare (decision 1036), on Miniflare: a function call whose caller's interruption stops it is held
// by its function object until its interrupted run has ended, so an uninterruptible part of the run (a write, say)
// never runs on after the call is forgotten. Before, the object forgot the call at once (`fcall:` and its keys
// deleted) and only asked its fiber to stop, as the in-process system forgot its port (core's test/ticket147.ts).
//
// T147-CF1: an actor's invocation awaits a function whose run is in an uninterruptible part of 1 500 ms; the
// invocation is interrupted (`kill`); the call's keys stay while the part runs, and once they are gone the part has
// ended. Its mutant, `forgotten-at-once` (test/ticket147-mutants.mjs), puts back the old order. A run that never ends
// leaves the wait to the runner's deadline: no bound of its own.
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
import { Actor, Call, Fn, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const runs = (globalThis.__runs147 ??= {})
const Tail = Fn.define("tail147", { argument: { id: Schema.String }, result: Schema.String })
// (the run's last 1 500 ms are uninterruptible, as WorkspaceLocal's writes are)
const tail = Fn.implement(Tail)(({ id }) => Effect.andThen(
  Effect.sync(() => { runs[id] = { inTail: false, ended: false } }),
  Effect.uninterruptible(Effect.andThen(Effect.sync(() => { runs[id].inTail = true }), Effect.andThen(Effect.sleep(1500), Effect.sync(() => { runs[id].ended = true; return "done" }))))))
const Hold = Actor.define("hold147", { methods: { go: { argument: { id: Schema.String }, result: Schema.String }, kill: { result: Schema.Number } } })
const hold = Actor.implement(Hold)({
  methods: {
    go: Method.implement(Hold.methods.go)({
      calls: { t: Call.one(Tail) },
      on: {
        start: ({ argument, request }) => [request.t(argument)],
        response: { t: ({ response, succeed }) => [succeed(response._tag === "Success" ? response.value : "ended")] }
      }
    }),
    kill: ({ serving, interrupt, succeed }) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed(Object.keys(serving.go).length)]
  }
})
const hosted = host({ actors: [hold], functions: tail })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.raw = state }
  async fetch(request) {
    if (new URL(request.url).pathname === "/keys147") return Response.json([...(await this.raw.storage.list()).keys()])
    return super.fetch(request)
  }
}
const sha256 = async (text) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("")
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === "/runs147") return Response.json(runs)
    if (url.pathname === "/fnkeys147") return env.SHEM.get(env.SHEM.idFromName("shem.fn/" + await sha256(url.searchParams.get("name")))).fetch("https://shem/keys147")
    return hosted.worker.fetch(request, env, ctx)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-147-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_CF147_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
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
const get = async (path) => (await mf.dispatchFetch(`http://shem${path}`)).json()
const post = async (path, body) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) })
  return `${r.status} ${await r.text()}`
}
/** Look again every 20 ms until `f()` holds (no bound of its own: the runner's deadline). */
const until = async (f) => { for (;;) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 20)) } }

try {
  await check("T147-CF1 a function call its caller's interruption stops is held until its run's uninterruptible part has ended, then forgotten", async () => {
    const name = "hold147/arg:", key = encodeURIComponent("arg:")
    const go = post(`/hold147/${key}/go`, { id: "a" })
    await until(async () => (await get("/runs147")).a?.inTail === true)
    const fcall = async () => (await get(`/fnkeys147?name=${encodeURIComponent(name)}`)).some((k) => k.startsWith("fcall:"))
    assert.equal(await fcall(), true, "the call is not kept while it runs")
    assert.equal(await post(`/hold147/${key}/kill`), "200 1")
    // (the moment the call's keys are gone, its run must have ended)
    await until(async () => !(await fcall()))
    const run = (await get("/runs147")).a
    assert.equal(run.ended, true, `the call was forgotten while its run's uninterruptible part still ran: ${JSON.stringify(run)}`)
    const answered = await go
    assert.doesNotMatch(answered, /^200 "?done/, `the interrupted invocation answered its function's result: ${answered}`)
  })
} finally {
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
