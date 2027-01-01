// Ticket 513, on Miniflare: the Worker's `GET /<harness>/<key>` carries the harness's `spend`, what its running prompts
// have spent against its limit (unit `steps`, limit its `maxSteps`, each running prompt's serving handle and steps
// taken), as Http.handler on memory carries it for the same implementations (test/spend-app.mjs): the same `spend`
// and `serving` (decision 391). The prompts are held at a known step by the fixture's model, and each is read once
// its stream has given every tool result before that step. A counter has no `spend` key.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Effect, Layer, Scope } from "effect"
import { Http, ShemProvider } from "shem"
import { Miniflare } from "./miniflare-temp.mjs"
import { counter, definitions, model, spender, tick } from "./spend-app.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { host } from "./shem-cloudflare.js"
import { Layer } from "effect"
import { Http } from "shem"
import { counter, model, spender, tick } from "../test/spend-app.mjs"
const hosted = host({ actors: [spender, counter], functions: Layer.mergeAll(model, tick), inspection: Http.bearer({ token: "t513" }) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-t513-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, handleRuntimeStdio: (stdout, stderr) => { stdout.resume(); stderr.resume() }
})

// (Http.handler over the same implementations on memory, in this process, behind the same verifier)
const scope = Effect.runSync(Scope.make())
const env = Layer.mergeAll(ShemProvider.host(spender), ShemProvider.host(counter)).pipe(Layer.provideMerge(Layer.mergeAll(model, tick)), Layer.provideMerge(ShemProvider.memory))
const context = await Effect.runPromise(Layer.buildWithScope(env, scope))
const local = await Effect.runPromise(Effect.provideContext(Http.handler(...definitions, { inspection: Http.bearer({ token: "t513" }) }), context))

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const auth = { authorization: "Bearer t513" }
/** One server's view: its fetch, and the readers held open on its prompts' streams. */
const server = (fetch) => {
  const open = []
  const json = async (path, init) => { const r = await fetch(`http://x${path}`, { ...init, headers: auth }); return { status: r.status, body: await r.json() } }
  return {
    open,
    json,
    /** Submit a prompt and read its stream until it says it is held, leaving the stream open; its handle. */
    // (a prompt held at step n has streamed the n - 1 tool results before it: the turn that takes the last of them
    // starts step n, counting it, so once they are all heard the state counts n. A re-attach answered "still running"
    // gives every element again from the first, and is attached again, as the receipts protocol says, until they are)
    held: async (key, text, n) => {
      const handle = (await json(`/spender/${key}/prompt/receipts`, { method: "POST", body: JSON.stringify({ text }) })).body.handle
      for (;;) {
        const r = await fetch(`http://x/spender/${key}/prompt/receipts/${handle}`, { method: "POST", headers: auth })
        const reader = r.body.getReader()
        open.push(reader)
        let seen = ""
        for (;;) {
          const { value, done } = await reader.read()
          if (!done) seen += new TextDecoder().decode(value)
          const lines = seen.split("\n").filter((l) => l !== "")
          if (lines.filter((l) => l.includes('"type":"result"')).length >= n - 1) return handle
          if (done) {
            if (!lines.at(-1)?.startsWith('{"running"')) throw new Error(`the stream of ${text} ended before it was held: ${seen}`)
            break
          }
        }
      }
    },
    close: () => Promise.all(open.map((r) => r.cancel().catch(() => undefined)))
  }
}

const viewOf = async (s) => {
  const key = encodeURIComponent((await s.json("/spender", { method: "POST", body: JSON.stringify({ instructions: "Answer.", workspace: null }) })).body.key)
  const idle = (await s.json(`/spender/${key}`)).body
  const h3 = await s.held(key, "first, hold 3", 3)
  const h1 = await s.held(key, "second, hold 2", 2)
  const running = (await s.json(`/spender/${key}`)).body
  const c = encodeURIComponent((await s.json("/counter", { method: "POST" })).body.key)
  const other = (await s.json(`/counter/${c}`)).body
  return { idle: idle.spend, running, handles: { h3, h1 }, other }
}

try {
  const cf = server((url, init) => mf.dispatchFetch(url, init))
  const mem = server((url, init) => local(new Request(url, init)))
  const there = await viewOf(cf)
  const here = await viewOf(mem)
  await check("T513-CF1 the Worker's GET /<harness>/<key> carries spend: unit steps, limit its maxSteps (5), no prompt while none runs, then each running prompt by its serving handle with the steps it has taken (3 and 2, held there); a counter has no spend key", async () => {
    assert.deepEqual(there.idle, { unit: "steps", limit: 5, prompts: [] })
    const bySteps = [...there.running.spend.prompts].sort((a, b) => b.steps - a.steps)
    assert.deepEqual(bySteps, [{ handle: there.handles.h3, steps: 3 }, { handle: there.handles.h1, steps: 2 }])
    assert.deepEqual(new Set(there.running.serving.map((s) => s.handle)), new Set([there.handles.h3, there.handles.h1]))
    assert.equal(there.running.spend.limit, 5)
    assert.ok(!("spend" in there.other), "a counter has no spend")
  })
  await check("T513-CF2 the spend and serving are Http.handler's on memory for the same implementations and prompts (decision 391): the same limit, the same steps per prompt, each by the handle serving lists", async () => {
    const shape = (v) => ({ idle: v.idle, limit: v.running.spend.limit, unit: v.running.spend.unit, steps: v.running.spend.prompts.map((p) => [p.handle === v.handles.h3 ? "h3" : p.handle === v.handles.h1 ? "h1" : p.handle, p.steps]).sort(), serving: v.running.serving.map((s) => [s.handle === v.handles.h3 ? "h3" : s.handle === v.handles.h1 ? "h1" : s.handle, s.method]).sort(), other: "spend" in v.other })
    assert.deepEqual(shape(there), shape(here))
  })
  await cf.close(); await mem.close()
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
