// router-deleted (test.sh, decision 586): a router's agent deleted while its call's writer watches it is gone, an
// answer: the writer ends the call, as it does for a router Golem has ended (interrupt-prompt), never keeps it open.
// A `hangs.hang` call through the router, its caller still connected; once the hangs actor's oplog names the call's
// router (its wire's invocation context, `ShemHttp()[<uuid>]`), that router's agent is deleted through Golem's REST API.
// The actor's watch reads the router's metadata (absent: Golem's host call answers no agent, `routerEnded`), so the
// invocation must end (the actor's `open` 0) within the watch's gap in force at the delete plus PROMPT, and the
// actor's last look at the router must come after the delete. Mutant `deleted-router-kept` (`routerEnded` reading a
// router's absent metadata as not ended) keeps the call open. PROMPT is interrupt-prompt's: a turn of the actor's,
// brought by its waker, and a host call.
//   node scripts/router-deleted.mjs <run>
import { need } from "./env.mjs"
import { gapAt } from "../src/watch-pace.ts"
import { execFileSync } from "node:child_process"
import { items } from "./oplog-items.mjs"

const PROMPT = 1000, NAMED = 30_000
const run = Number(process.argv[2]) + 90
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const path = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem/hangs/${encodeURIComponent(`arg:{"run":${run}}`)}`
const agent = `ShemHangs(${JSON.stringify(`arg:{"run":${run}}`)})`
const fail = (why) => { console.log(`not ok - router-deleted: ${why}`); process.exit(1) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const comp = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o).componentId })()
const strings = (x, out = []) => { if (typeof x === "string") { out.push(x); if (/^[{[]/.test(x)) try { strings(JSON.parse(x), out) } catch {} } else if (x && typeof x === "object") for (const v of Object.values(x)) strings(v, out); return out }
/** The hangs actor's oplog, each entry's time, function, invocation's strings and whole text. */
const oplog = async () => {
  const entries = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) })
    if (r.status !== 200) fail(`the actor's oplog answered ${r.status}: ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    entries.push(...items(j.entries).map((e) => ({ i: Number(e.oplogIndex), t: Date.parse((e.entry ?? e).timestamp), fn: (e.entry ?? {}).functionName ?? "", input: strings((e.entry ?? {}).invocation ?? "").join(" "), all: JSON.stringify(e) })))
    if (!j.next || (j.entries ?? []).length === 0) return entries
    from = j.next.nextOplogIndex
  }
}
const open = () => fetch(`${path}/open`, { method: "POST", signal: AbortSignal.timeout(10_000) }).then((r) => r.text()).then(Number, () => -1)

if (await open() !== 0) fail("the actor has open calls before the check")
// (only the actor's oplog past this index, read before the hang is sent, is this check's: its router is found there,
// and must be the one router a hang call past it names, so another check's call on the same actor (a shared key,
// ticket 120) is never taken for this one's)
const start = (await oplog()).reduce((m, e) => Math.max(m, e.i + 1), 1)
const caller = new AbortController()
const began = Date.now()
const asked = fetch(`${path}/hang`, { method: "POST", signal: caller.signal }).then((r) => `${r.status}`, (e) => e?.name === "AbortError" ? "aborted" : `failed: ${e?.message ?? e}`)
try {
  // (the call's router, as the actor's oplog names it)
  let router
  let routers = []
  for (const until = Date.now() + NAMED; routers.length === 0 && Date.now() < until; await sleep(250))
    routers = (await oplog()).filter((e) => e.i >= start).map((e) => /\\?"method\\?":\\?"hang/.test(e.input) ? /ShemHttp\(\)\[([0-9a-f-]+)\]/.exec(e.input) : null).filter((m) => m)
  if (routers.length === 0) fail(`no hang call in ${agent}'s oplog past index ${start} within ${NAMED} ms`)
  if (new Set(routers.map((m) => m[0])).size !== 1) fail(`hang calls past index ${start} name ${new Set(routers.map((m) => m[0])).size} routers, not this check's one: ${[...new Set(routers.map((m) => m[0]))].join(", ")}`)
  router = routers[0]
  if (await open() !== 1) fail("the hang call is not open")
  const deletedAt = Date.now()
  const d = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(router[0])}`, { method: "DELETE", headers: auth, signal: AbortSignal.timeout(30_000) })
  if (d.status !== 200) fail(`the router's delete answered ${d.status}: ${(await d.text()).slice(0, 300)}`)
  const bound = gapAt(deletedAt - began, 500) + PROMPT
  let left = 1
  for (const until = deletedAt + bound; left !== 0 && Date.now() < until; await sleep(100)) left = await open()
  const ended = Date.now() - deletedAt
  if (left !== 0) fail(`the call is still open ${ended} ms after its router ${router[0]} was deleted (bound ${bound} ms: the watch's gap then, plus ${PROMPT})`)
  const last = (await oplog()).filter((e) => /get_agent_metadata/.test(e.fn) && e.all.includes(router[1])).at(-1)
  if (last === undefined || last.t < deletedAt) fail(`the actor's last look at its router ${router[0]} is not after the delete: the call was not ended by its look`)
  console.log(`ok - router-deleted: the call ended ${ended} ms after its router's agent was deleted (bound ${bound} ms), by its actor's look at it (the caller's request: ${await Promise.race([asked, sleep(5000).then(() => "still open")])})`)
} finally { caller.abort() }
