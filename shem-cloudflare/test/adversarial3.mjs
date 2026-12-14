// Adversarial regressions for the Cloudflare provider, pass 3, on Miniflare
// (as test/miniflare.mjs): bugs an adversarial read found (decision 185). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { Miniflare } from "./miniflare-temp.mjs"

const mf = new Miniflare({
  modules: true,
  scriptPath: new URL("../dist/worker.mjs", import.meta.url).pathname,
  compatibilityDate: "2026-08-01",
  compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const within = (ms, p) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms))])
const call = async (actor, key, method, argument) =>
  mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor, key, method, argument }) })
const lines = async (r) => (await r.text()).trim().split("\n").map((l) => JSON.parse(l))

try {
  // An actor that cannot start (its constructor, or its argument id, throws) does not exist: on the
  // memory, SQLite and Cluster... providers its caller hears interruption. In a Durable Object the
  // throw rejects the delivery, and the request waits for ever.
  await check("ADV3-CF1 a request to an actor that cannot start ends, rather than waiting for ever", async () => {
    // "arg:" without the workspace's constructor argument ({ name }): starting it throws
    const scribeKey = "arg:" + JSON.stringify({ instructions: "Scribe.", workspace: { actor: "workspace", key: "arg:" } })
    const events = await within(5000, call("scribe", scribeKey, "prompt", { text: "Note it." }).then(lines))
    const result = events.find((e) => e.element?.type === "result")
    assert.ok(result, `no tool result event: ${JSON.stringify(events)}`)
    assert.equal(result.element.failed, true, `the write succeeded: ${JSON.stringify(result)}`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
