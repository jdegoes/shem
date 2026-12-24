// A router's send to an actor goes through its component's sender for the actor's agent (`ShemSender`, `sendWire`),
// awaited and bounded. Slow (about 3.5 minutes in all): run in test.sh's deploy part.
// - router-deliver-stall: a send the sender never answers (`x-shem-test-stall-deliver` in the wire, traced only) holds
//   the router at most its request's budget (`REQUEST_BUDGET`), and its caller hears 500 Unavailable, `ran: true` (the
//   send may yet be made); then the desk answers a quote as usual. A trigger sent from the router would hold it for
//   good: Golem's host awaits a trigger's dispatch inline and does not race it against the sender's interrupt, as it
//   does an awaited call's (README, Behaviour worth knowing).
// - router-deliver-late-invoke: an invocation the sender holds past the router's budget (`x-shem-test-late-deliver:
//   <ms>` in the wire, traced only: the sender sleeps that long first), then sends: the caller hears 500, `ran: true`;
//   the invocation arrives late, and its interrupt, sent after it through the same sender, reaches the gate after it
//   (the gate's agent's oplog, as Golem keeps it) and ends it (`gate.hold` no longer parked): a send given up on ends
//   its call, and nothing of the call overtakes it.
// - router-deliver-late-element: an element of a call that receives, held past its bound (`ROUTER_WAIT`, a router's one wait, decision 706), ends the
//   call: its caller hears the elements before it, then interruption, and no later element is sent (none answered).
//   The held element reaches the actor after all, once its call's inbox is gone or going: its answer is lost, and the
//   actor goes on (a push refused by an inbox being deleted left the echoer's agent Failed for good, which no later
//   call or deploy could get past): once the element is in the echoer's oplog, a new call is answered.
// Run by test.sh: node scripts/deliver-stall.mjs <run> [<name>: that check alone]. Prints `ok - <name>` or `not ok - <name>: ...` for each.
import { need } from "./env.mjs"
import { bound } from "./src-bounds.mjs"
import { execFileSync } from "node:child_process"

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
// (read from src/shem-golem.ts, decision 705)
const REQUEST_BUDGET = bound("REQUEST_BUDGET"), ROUTER_WAIT = bound("ROUTER_WAIT")
let failed = false
const only = process.argv[3]
const check = async (name, f) => {
  if (only !== undefined && name !== only) return
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const json = (text) => { try { return JSON.parse(text) } catch { return undefined } }
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
let main
const mainId = () => {
  if (main === undefined) {
    const out = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 })
    main = JSON.parse(out.slice(out.indexOf("{"))).componentId
  }
  return main
}

await check("router-deliver-stall", async () => {
  const t = Date.now()
  const r = await fetch(`${base}/desk/arg%3A/quote`, { method: "POST", body: JSON.stringify({ item: `x-shem-test-stall-deliver-${run}`, waitMillis: 5000 }), signal: AbortSignal.timeout(REQUEST_BUDGET + 45_000) })
  const text = await r.text(), ms = Date.now() - t
  const after = await (await fetch(`${base}/desk/arg%3A/quote`, { method: "POST", body: JSON.stringify({ item: "tea", waitMillis: 10000 }), signal: AbortSignal.timeout(60_000) })).text()
  const wrong = []
  if (r.status !== 500 || json(text)?.unavailable?.ran !== true || !text.includes("Unavailable")) wrong.push(`the stalled quote: ${r.status} ${text.slice(0, 300)} (should be 500 Unavailable, ran true)`)
  if (ms < REQUEST_BUDGET - 1_000 || ms > REQUEST_BUDGET + 15_000) wrong.push(`the stalled quote ended in ${ms} ms, not within 15 s after ${REQUEST_BUDGET} ms`)
  if (!after.includes("tea: 300")) wrong.push(`the next quote: ${after.slice(0, 300)}`)
  if (wrong.length > 0) throw new Error(wrong.join("; "))
  console.log(`# the stalled quote: ${r.status} ${text.slice(0, 160)} in ${ms} ms; the next: ${after.slice(0, 100)}`)
})

await check("router-deliver-late-invoke", async () => {
  const LATE = REQUEST_BUDGET + 10_000
  const key = `arg:${JSON.stringify({ run })}`
  const gate = `${base}/gate/${encodeURIComponent(key)}`
  const parked = async () => {
    const r = await fetch(`${gate}/parked`, { method: "POST", body: "", signal: AbortSignal.timeout(REQUEST_BUDGET + 20_000) })
    const text = await r.text()
    if (r.status !== 200) throw new Error(`parked: ${r.status} ${text.slice(0, 300)}`)
    return JSON.parse(text)
  }
  await parked()
  const t = Date.now()
  const r = await fetch(`${gate}/hold`, { method: "POST", body: JSON.stringify({ tag: `x-shem-test-late-deliver: ${LATE}` }), signal: AbortSignal.timeout(LATE + 30_000) })
  const text = await r.text(), ms = Date.now() - t
  if (r.status !== 500 || json(text)?.unavailable?.ran !== true) throw new Error(`the held invocation: ${r.status} ${text.slice(0, 300)} in ${ms} ms (should be 500, ran true)`)
  // (its handle, from the router's trace)
  const handle = /invoke: sent \((http-[^ ,)"]+)/.exec(r.headers.get("x-shem-trace") ?? "")?.[1]
  if (handle === undefined) throw new Error(`no handle in the router's trace: ${r.headers.get("x-shem-trace")}`)
  // (the gate's agent's oplog, as Golem keeps it: where the invocation, sent late by its sender, and its interrupt
  // first appear; the invocation's wire names its method, `hold`, its interrupt's says `toCaller` and no method)
  const path = `${api}/v1/components/${mainId()}/workers/${encodeURIComponent(`ShemGate(${JSON.stringify(key)})`)}/oplog`
  const order = async () => {
    const entries = []
    for (let from = 1; ; from += 100) {
      const got = (await (await fetch(`${path}?from=${from}&count=100`, { headers: auth, signal: AbortSignal.timeout(10_000) })).json())?.entries ?? []
      entries.push(...got)
      if (got.length < 100) break
    }
    const first = (p) => entries.find((e) => { const j = JSON.stringify(e); return j.includes(handle) && p(j) })?.oplogIndex
    return { invoke: first((j) => j.includes("hold")), end: first((j) => j.includes("toCaller") && !j.includes("hold")) }
  }
  let o
  for (const until = Date.now() + LATE + 30_000; ;) {
    o = await order()
    if (o.invoke !== undefined && o.end !== undefined) break
    if (Date.now() > until) throw new Error(`the gate's oplog shows the invocation at ${o.invoke ?? "none"}, its interrupt at ${o.end ?? "none"}, ${Date.now() - t} ms after it was sent`)
    await new Promise((res) => setTimeout(res, 1000))
  }
  if (!(o.invoke < o.end)) throw new Error(`the interrupt (entry ${o.end}) reached the gate before the invocation (entry ${o.invoke})`)
  if ((await parked()).includes(handle)) throw new Error(`the late invocation ${handle} is still parked after its interrupt`)
  console.log(`# the held invocation: 503 in ${ms} ms; at the gate, it (entry ${o.invoke}) then its interrupt (entry ${o.end}); not parked after`)
})


await check("router-deliver-late-element", async () => {
  const LATE = ROUTER_WAIT + 5_000
  const body = [{ argument: { prefix: ">" } }, { element: "w0" }, { element: `x-shem-test-late-deliver: ${LATE}` }, { element: "w2" }, { element: "." }].map((o) => JSON.stringify(o)).join("\n") + "\n"
  const t = Date.now()
  const r = await fetch(`${base}/echoer/${encodeURIComponent(`arg:{"run":${run}}`)}/talk`, { method: "POST", body, headers: { "content-type": "application/x-ndjson" }, signal: AbortSignal.timeout(LATE + 60_000) })
  const lines = (await r.text()).trim().split("\n"), ms = Date.now() - t
  const wrong = []
  if (lines[0] !== '{"element":">W0"}') wrong.push(`the element before the held one was not heard first: ${lines.join("|").slice(0, 300)}`)
  if (lines.some((l) => l.includes("W2") || l.includes('"result"'))) wrong.push(`an element after the held one was answered: ${lines.join("|").slice(0, 300)}`)
  if (!/nterrupt/.test(lines.at(-1) ?? "")) wrong.push(`the call did not end interrupted: ${lines.join("|").slice(0, 300)}`)
  if (ms < ROUTER_WAIT - 1_000 || ms > LATE + 30_000) wrong.push(`it ended in ${ms} ms, not at the element's bound, ${ROUTER_WAIT} ms`)
  if (wrong.length > 0) throw new Error(wrong.join("; "))
  console.log(`# the call: ${r.status} ${lines.join("|").slice(0, 200)} in ${ms} ms`)
  // (the held element, sent late by its sender: in the echoer's agent's oplog, as Golem keeps it, then a new call)
  const path = `${api}/v1/components/${mainId()}/workers/${encodeURIComponent(`ShemEchoer(${JSON.stringify(`arg:${JSON.stringify({ run })}`)})`)}/oplog`
  const arrived = async () => {
    for (let from = 1; ; from += 100) {
      const got = (await (await fetch(`${path}?from=${from}&count=100`, { headers: auth, signal: AbortSignal.timeout(10_000) })).json())?.entries ?? []
      if (got.some((e) => JSON.stringify(e).includes("x-shem-test-late-deliver"))) return true
      if (got.length < 100) return false
    }
  }
  for (const until = t + LATE + 30_000; !(await arrived());) {
    if (Date.now() > until) throw new Error(`the held element was not in the echoer's oplog ${Date.now() - t} ms after it was sent`)
    await new Promise((res) => setTimeout(res, 1000))
  }
  const again = await fetch(`${base}/echoer/${encodeURIComponent(`arg:${JSON.stringify({ run })}`)}/talk`, { method: "POST",
    body: [{ argument: { prefix: "+" } }, { element: "a" }, { element: "." }].map((o) => JSON.stringify(o)).join("\n") + "\n",
    headers: { "content-type": "application/x-ndjson" }, signal: AbortSignal.timeout(60_000) }).then(async (x) => `${x.status} ${(await x.text()).trim().split("\n").join("|")}`, (e) => `no answer: ${e.name}`)
  if (again !== '200 {"element":"+A"}|{"result":1}') throw new Error(`after the held element reached the echoer, a new call: ${again.slice(0, 300)}`)
  console.log(`# after the held element reached the echoer, a new call: ${again}`)
})
process.exit(failed ? 1 : 0)
