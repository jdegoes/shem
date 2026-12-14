// Adversarial regressions for the Cloudflare provider, pass 92, on Miniflare
// (as test/adversarial89.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema, Exit } from "effect"
import { Actor, Workspace, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV92-CF1: an actor's whole host snapshot is one storage value (\`entries.host\` in ShemActor.deliver), and a
// Durable Object's storage refuses a value over its limit (2 MB on SQLite-backed objects, as Miniflare runs them:
// SQLITE_TOOBIG; 128 KiB on KV-backed ones). The refused put rejects inside \`serial\`, after \`host.receive\` has
// already advanced the in-memory host: the wire's outbox (the caller's answer) is never sent, so the call hangs, and
// every later wire to the actor fails the same put (its snapshot is still too big) and hangs too, until an eviction
// throws away the in-memory state. Memory, SQLite, Cluster and Golem keep such a state (Golem: checked with seven
// 450 KB writes). Here Workspace.files (its files are its state) takes two 1.2 MB files.
// ADV92-CF2: the same limit for a wire: a send to another actor is stored in the sender's outbox (\`out:<seq>\`) with
// its snapshot until it has gone, so a request carrying a large argument (a copier writing 2.5 MB into a workspace)
// failed the sender's put: the copier hung, and its write never left.
const Copier = Actor.define("copier", { methods: { copy: { argument: { name: Schema.String, content: Schema.String }, result: Schema.String } } })
const copier = Actor.implement(Copier)({
  methods: {
    copy: Method.implement(Copier.methods.copy)({
      calls: { write: Call.one(Workspace.Workspace.methods.write) },
      on: {
        start: ({ argument: state, request }) => [request.write({ path: "copy", content: state.content }, Actor.idFor(Workspace.Workspace)({ name: state.name }))],
        response: { write: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? "copied" : "failed")] }
      }
    })
  }
})
const { ShemActor, worker } = host({ actors: [Workspace.files, copier] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv92-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
// (persisted, so a restarted Miniflare restores each object from storage: its snapshot read back from its chunks)
const persist = tempDir(join(tmpdir(), "shem-cf-adv92-store-"))
const make = () => new Miniflare({
  modules: true, scriptPath: out, modulesRoot: join(out, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist
})
let mf = make()
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
// (a call that hangs is cut off after 10 s and reported as such)
const call = async (actor, key, method, argument) => {
  try {
    const r = await mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor, key, method, argument }), signal: AbortSignal.timeout(10_000) })
    return `${r.status} ${(await r.text()).trim().slice(0, 200)}`
  } catch (e) { return `no answer in 10 s (${e?.message ?? e})` }
}

try {
  await check("ADV92-CF1 an actor whose state outgrows one storage value keeps answering (Workspace.files with two 1.2 MB files)", async () => {
    const key = "arg:" + JSON.stringify({ name: `big-${Date.now()}` })
    assert.match(await call("workspace", key, "write", { path: "a", content: "a".repeat(1_200_000) }), /^200 .*Success/, "the first 1.2 MB write")
    const second = await call("workspace", key, "write", { path: "b", content: "b".repeat(1_200_000) })
    const listed = await call("workspace", key, "list", { path: "" })
    assert.match(second, /^200 .*Success/, `the second 1.2 MB write (the snapshot now over 2 MB): ${second}`)
    assert.match(listed, /^200 .*\["a","b"\]/, `a later call: ${listed}`)
    // restored from storage (a new runtime over the same store): both files are there, and a smaller state then
    // (one file shrunk) stores and restores too
    await mf.dispose(); mf = make()
    const read = await call("workspace", key, "read", { path: "b" })
    assert.ok(read.startsWith('200 {"_tag":"Success","value":"bbbb'), `after a restart: ${read.slice(0, 80)}`)
    assert.match(await call("workspace", key, "write", { path: "a", content: "small" }), /^200 .*Success/)
    assert.match(await call("workspace", key, "write", { path: "b", content: "small" }), /^200 .*Success/)
    await mf.dispose(); mf = make()
    assert.match(await call("workspace", key, "read", { path: "a" }), /^200 .*"small"/, "the shrunk state after a restart")
  })
  await check("ADV92-CF2 a request carrying a large argument leaves its sender (a 2.5 MB write from another actor)", async () => {
    const name = `copy-${Date.now()}`
    const copied = await call("copier", "arg:", "copy", { name, content: "c".repeat(2_500_000) })
    assert.match(copied, /^200 .*copied/, `the copier: ${copied}`)
    const read = await call("workspace", "arg:" + JSON.stringify({ name }), "read", { path: "copy" })
    assert.ok(read.startsWith('200 {"_tag":"Success","value":"cccc'), `the workspace: ${read.slice(0, 80)}`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
