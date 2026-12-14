// Adversarial regressions for the Cloudflare provider, on Miniflare (as
// test/miniflare.mjs): bugs an adversarial read found (decision 183). Each check prints `ok - <name>` or `not ok - <name>`;
// any failure exits non-zero.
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
const call = async (actor, key, method, argument) =>
  mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor, key, method, argument }) })
const lines = async (r) => (await r.text()).trim().split("\n").map((l) => JSON.parse(l))

try {
  // A created actor exists only once created (the Worker's /call answers 404 for one that was
  // not, and the memory, SQLite and Cluster providers interrupt an invocation that reaches one).
  // A request from another actor to such an id must not bring an actor into existence.
  await check("ADV-CF1 an actor's request to a created id that was never created does not create it", async () => {
    assert.equal((await call("workspace", "create:never-made", "read", { path: "note.md" })).status, 404)  // as CF7: not there
    // the scribe harness writes note.md through its workspace: here, one that was never created
    const scribeKey = "arg:" + JSON.stringify({ instructions: "Scribe.", workspace: { actor: "workspace", key: "create:never-made" } })
    const events = await lines(await call("scribe", scribeKey, "prompt", { text: "Note it." }))
    const result = events.find((e) => e.element?.type === "result")
    assert.ok(result, `no tool result event: ${JSON.stringify(events)}`)
    assert.equal(result.element.failed, true, `the write to a workspace that does not exist succeeded: ${JSON.stringify(result)}`)
    const after = await call("workspace", "create:never-made", "read", { path: "note.md" })
    assert.equal(after.status, 404, `the workspace create:never-made now exists: ${after.status} ${await after.text()}`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
