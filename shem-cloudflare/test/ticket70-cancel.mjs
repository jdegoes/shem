// Ticket 70, on Miniflare: the Worker answers `POST /<actor>/<key>/<method>/receipts/<handle>/cancel`. A submitted
// call parked on a request (an alarm's hour-long timer) is interrupted: `{cancelled: true, end: {interrupted: true}}`,
// an attachment waiting ends interrupted (409), a later attach answers interrupted, and a second cancel answers
// `cancelled: false` with the same end. A call that had ended answers its end (`cancelled: false`) and its attach still
// does; a handle never submitted, and a receipt rebuilt with another method, answer
// `{cancelled: false, end: {interrupted: true}}`; 405, 404 an unknown actor or method, 400 a key its constructor
// refuses. Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { host } from "./shem-cloudflare.js"
import { alarm, counter } from "./app.js"
const hosted = host({ actors: [alarm, counter] })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-t70-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const saved = console.error
console.error = () => {}
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }
})
const send = (path, init = {}) => mf.dispatchFetch(`http://shem${path}`, { method: "POST", ...init, signal: AbortSignal.timeout(20000) })
const alarmPath = `/alarm/${encodeURIComponent("arg:")}`
const counterPath = `/counter/${encodeURIComponent(`arg:${JSON.stringify({ start: 0 })}`)}`
const submit = async (path, body) => {
  const r = await send(`${path}/receipts`, body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } })
  assert.equal(r.status, 202, await r.clone().text())
  return (await r.json()).handle
}
const cancel = async (path, handle) => {
  const r = await send(`${path}/receipts/${encodeURIComponent(handle)}/cancel`)
  assert.equal(r.status, 200, await r.clone().text())
  return r.json()
}
const attach = (path, handle) => send(`${path}/receipts/${encodeURIComponent(handle)}`)
try {
  await check("T70-CF1 a call parked on a request (an alarm's hour-long timer) is cancelled: cancelled true, the attachment waiting ends interrupted (409), a later attach answers interrupted, again cancelled false; a receipt rebuilt with another method interrupts nothing", async () => {
    const handle = await submit(`${alarmPath}/ring`, { millis: 3_600_000 })
    const waiting = attach(`${alarmPath}/ring`, handle)
    await new Promise((go) => setTimeout(go, 200))
    assert.deepEqual(await cancel(`${counterPath}/next`, handle), { cancelled: false, end: { interrupted: true } }, "another actor")
    assert.deepEqual(await cancel(`${alarmPath}/ring`, handle), { cancelled: true, end: { interrupted: true } })
    const w = await waiting
    assert.deepEqual([w.status, await w.json()], [409, { interrupted: true }])
    const later = await attach(`${alarmPath}/ring`, handle)
    assert.deepEqual([later.status, await later.json()], [409, { interrupted: true }])
    assert.deepEqual(await cancel(`${alarmPath}/ring`, handle), { cancelled: false, end: { interrupted: true } })
  })
  await check("T70-CF2 a call that had ended answers its end with cancelled false, and its attach still does; a handle never submitted answers cancelled false, interrupted; 405, 404 actor or method, 400 key", async () => {
    const handle = await submit(`${counterPath}/next`)
    const ended = await attach(`${counterPath}/next`, handle)
    assert.deepEqual([ended.status, await ended.json()], [200, 1])
    assert.deepEqual(await cancel(`${counterPath}/next`, handle), { cancelled: false, end: { result: 1 } })
    const again = await attach(`${counterPath}/next`, handle)
    assert.deepEqual([again.status, await again.json()], [200, 1])
    assert.deepEqual(await cancel(`${alarmPath}/ring`, "c-never-submitted"), { cancelled: false, end: { interrupted: true } })
    assert.equal((await send(`${alarmPath}/ring/receipts/x/cancel`, { method: "GET" })).status, 405)
    assert.equal((await send(`/alarn/${encodeURIComponent("arg:")}/ring/receipts/x/cancel`)).status, 404)
    assert.equal((await send(`${alarmPath}/rng/receipts/x/cancel`)).status, 404)
    assert.equal((await send(`/counter/${encodeURIComponent('arg:{"start":"x"}')}/next/receipts/x/cancel`)).status, 400)
  })
} finally {
  console.error = saved
  await mf.dispose()
}
if (failed) process.exit(1)
