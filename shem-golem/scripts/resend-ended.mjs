// A handle runs at most once (ticket 32, the coordinator's ruling 3; the guide: "Each message is applied at least once
// ..., and a retry is deduplicated"). A submitted invocation (`POST .../add/receipts`, its record kept its retention
// after its end) ends, heard by attaching to its receipt; then the very invoke the actor was delivered, read from its
// own oplog (the `deliver` whose wire is the call's invoke), is delivered to it again through the CLI, as a sender's
// retry after the end would be. The actor does not run it again: its receipt holds the end, which an attach still
// answers, and the actor's log names the handle, "not run again"; the counter's state counts one `add`. (The host
// forgets a handle once it has ended, `incoming`, so before the fix the resent invoke ran again: a second `add`.)
//   node scripts/resend-ended.mjs <run> <main component id>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every request and process is bounded.
import { need } from "./env.mjs"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { items, methodOf } from "./oplog-items.mjs"
import { envelope } from "./envelope.mjs"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const [runText, component] = process.argv.slice(2)
const run = Number(runText)
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const golem = (args, ms = 120_000) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: ms, maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))
const post = async (path, body) => {
  const r = await fetch(`${base}${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), signal: ownSignal(60_000, routeOwn(`${base}${path}`)) })
  return { status: r.status, text: await r.text() }
}
/** An agent's oplog from `from` on, through Golem's REST API, paged by its cursor; a read that fails throws. */
const oplogOf = async (agent, from = 1) => {
  const all = []
  for (;;) {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
    if (r.status !== 200) throw new Error(`the oplog of ${agent} from ${from}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    all.push(...items(j.entries))
    if (!j.next || j.entries.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
/** The strings an invocation's input holds, in order. */
const stringsOf = (v, out = []) => {
  if (typeof v === "string") out.push(v)
  else if (v && typeof v === "object") for (const x of Object.values(v)) stringsOf(x, out)
  return out
}
const parsed = (s) => { try { return JSON.parse(s) } catch { return undefined } }
/** The wire a `deliver` body carries (the body itself, or its `wire`), or undefined. */
const wireOf = (body) => body?.t !== undefined ? body : typeof body?.wire === "string" ? parsed(body.wire) : body?.wire

const start = run % 1_000_000 * 10 + 3
const key = `arg:${JSON.stringify({ start })}`
const agent = `ShemCounter(${JSON.stringify(key)})`
const path = `/counter/${encodeURIComponent(key)}`

await check("resend-ended: a submitted invocation's invoke delivered again once it has ended is not run again; its receipt answers its end", async () => {
  const submitted = await post(`${path}/add/receipts`, { by: 5 })
  assert.equal(submitted.status, 202, `the submission: ${submitted.status} ${submitted.text.slice(0, 300)}`)
  const receipt = JSON.parse(submitted.text)
  const attach = () => post(`${path}/add/receipts/${encodeURIComponent(receipt.handle)}`)
  const first = await attach()
  assert.deepEqual([first.status, first.text], [200, String(start + 5)], `the attach: ${first.status} ${first.text.slice(0, 300)}`)
  // (the deliver that brought the call's invoke: its body, as the actor was given it)
  const ops = await oplogOf(agent)
  const delivered = ops.flatMap((e) => {
    if (e.entry?.type !== "AgentInvocationStarted" || methodOf(e) !== "deliver") return []
    const strings = stringsOf(e.entry.invocation.functionInput ?? e.entry.invocation)
    for (const s of strings) { const b = parsed(s), w = wireOf(b); if (w?.t === "invoke" && w.method === "add") return [{ index: e.oplogIndex, body: b, wire: w }] }
    return []
  })
  assert.equal(delivered.length, 1, `deliveries of the call's invoke in ${agent}'s oplog: ${delivered.length} (${JSON.stringify(delivered.map((d) => d.index))})`)
  const { body, wire } = delivered[0]
  const before = ops.at(-1).oplogIndex
  // (delivered again, awaited: the actor's answer to its sender)
  const again = await golem(["agent", "invoke", "-L", agent, "deliver", ...envelope(body)])
  assert.ok(again.ok, `the resend: ${again.err.slice(-400)}`)
  // (the actor's log names the handle, answered its kept end; the state counts one add)
  const since = await oplogOf(agent, before + 1)
  const logs = since.filter((e) => e.entry?.type === "Log").map((e) => JSON.stringify(e.entry))
  const next = await post(`${path}/next`)
  assert.deepEqual([next.status, next.text], [200, String(start + 6)], `after the resend, next answered ${next.status} ${next.text.slice(0, 200)}: ${Number(next.text) === start + 11 ? "the resent invoke ran add again" : "not one add's count plus one"} (the resent wire ${JSON.stringify(wire).slice(0, 400)}; the actor's log lines since: ${JSON.stringify(logs).slice(0, 1200)})`)
  const answered = logs.find((l) => l.includes(wire.handle) && l.includes("not run again"))
  assert.ok(answered, `no log line of ${agent} naming ${wire.handle}, not run again, after the resend (its log lines then: ${JSON.stringify(logs).slice(0, 600)})`)
  // (its receipt still answers the one run's end)
  const later = await attach()
  assert.deepEqual([later.status, later.text], [200, String(start + 5)], `the receipt after the resend: ${later.status} ${later.text.slice(0, 300)}`)
})

process.exit(failed ? 1 : 0)
