// An actor's agent, or another component's inbox, is made by its component's creator (`ShemCreator`, which passes it
// no environment), asked by the component's sender for the agent (`Sender`'s `create` and `makeInbox`): the sender
// triggers the creator, never awaits it, and looks for the agent in Golem's metadata until `CREATE_VISIBLE`; its
// caller awaits the sender (never deleted), bounded by `FIRST_START` or its request's deadline. The creator deletes
// nothing (scripts/q-gate.mjs's rule 12 refuses any awaited call to it, or a deletion in it, statically). Run by
// test.sh's shared part, last, so that its senders' oplogs hold the creations of the checks before it, under the suite's load.
// - creation-under-load: 24 new counters through the router and 24 new relays through the other component's router,
//   each relay's bump making a new counter of its own (an actor's creation, through the other component's sender),
//   all at once: each answered its value. Then every trigger-to-visible time the senders of both components logged
//   (`x-shem-test-create-visible-ms: <ms> <agent>`, with the component's creation times on, SHEM_GOLEM_TEST_TIMES and
//   SHEM_GOLEM_TEST_TIMES_OTHER in golem.yaml, src/cards.ts's testTimesVariable, never read from the wire: this run's
//   creations so far, the checks before this one's and this one's) is said, as its median, p99, p99.9 and longest, and
//   the longest must be within `CREATE_VISIBLE`. Its own 72 creations (24 counters, 24 relays, and each relay's
//   counter) must each be there by its agent's name: window8 found 48 of them, the other component's senders, untraced,
//   logging none (the time was gated on the trace, which the other component keeps off), and a count let it pass as
//   "48 at least". Mutant `create-time-unlogged` (the log line dropped) fails it, naming the creations missing.
// - creator-bound-below-p50: the mutant of that bound: 12 new counters, the sender's bound on their creation set
//   (traced only, `x-shem-test-create-bound`) to half the measured median: each is answered its value or 503
//   Unavailable, `NotStarted`, `ran: false` (the creation not seen in time, its call not sent), never anything else,
//   and at least one is the 503.
// - creator-deletes-nothing: no creator agent of either component was deleted while these checks ran (Golem's DEBUG
//   server log, `delete_worker`; a fallback to the static gate, which is the check that holds).
// - sender-invocations-per-call: the senders' invocations a call costs, for the rotating sender's baseline (each
//   invocation grows a sender's oplog for good, G33): a router's call to a new counter costs two at its sender
//   (`create`, then `deliver`), to the same counter again one (`deliver`); a function call's (`desk.quote`) and a call
//   across components (`relay.bump` to a new relay and counter) are counted over all 32 senders and said.
// Run: node scripts/creator-checks.mjs <run> [<name>: that check alone]. Prints `ok - <name>` or `not ok - <name>: ...`.
import { need } from "./env.mjs"
import { forEachRecord, agentOf } from "./golem-log.mjs"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { statSync } from "node:fs"
import { items } from "./oplog-items.mjs"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const run = Number(process.argv[2])
const only = process.argv[3]
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const base = `${http}/shem`, otherBase = `${http}/shem-other`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
// (src/shem-golem.ts's, read from the source so that they cannot drift)
const source = (await import("node:fs")).readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8")
const CREATE_VISIBLE = Number(/^const CREATE_VISIBLE = ([\d_]+)/m.exec(source)[1].replace(/_/g, ""))
const POOL_SIZE = 16
let failed = false
const check = async (name, f) => {
  if (only !== undefined && name !== only) return
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const json = (text) => { try { return JSON.parse(text) } catch { return undefined } }
const componentId = (name) => {
  const out = execFileSync("golem", ["component", "get", "-L", name, "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 })
  return JSON.parse(out.slice(out.indexOf("{"))).componentId
}
const components = { main: componentId("shemgolem:effect-main"), other: componentId("shemgolem:effect-other") }
const senders = [...Array.from({ length: POOL_SIZE }, (_, n) => ({ c: components.main, name: `ShemSender("pool-2-${n}")` })),
  ...Array.from({ length: POOL_SIZE }, (_, n) => ({ c: components.other, name: `ShemOtherSender("pool-2-${n}")` }))]
/** A sender's oplog entries from `from` on, every page read by its cursor (a page is cut by size as well as count, so
 *  one shorter than its count is not the last); none for a sender not yet made; any other answer throws, naming it. */
const oplog = async ({ c, name }, from = 1) => {
  const entries = []
  for (let at = from; ;) {
    const r = await fetch(`${api}/v1/components/${c}/workers/${encodeURIComponent(name)}/oplog?from=${at}&count=100`, { headers: auth, signal: AbortSignal.timeout(30_000) })
    if (r.status === 404) break
    if (r.status !== 200) throw new Error(`${name}'s oplog from ${at}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    const got = items(j?.entries)
    entries.push(...got)
    if (!j.next || got.length === 0) break
    at = j.next.nextOplogIndex
  }
  return entries
}
/** The index after a sender's last oplog entry (1 if none): where what is sent from now on begins. */
const endOf = async (s) => (await oplog(s)).reduce((m, e) => Math.max(m, Number(e.oplogIndex) + 1), 1)
/** Each sender's next oplog index, as of now. */
const ends = async () => new Map(await Promise.all(senders.map(async (s) => {
  const es = await oplog(s)
  return [s.name, es.length === 0 ? 1 : Math.max(...es.map((e) => e.oplogIndex)) + 1]
})))
/** The invocations each sender began since `from` (`ends`), with their entries' text. */
const invokedSince = async (from) => (await Promise.all(senders.map(async (s) =>
  (await oplog(s, from.get(s.name) ?? 1)).filter((e) => e.entry?.type === "AgentInvocationStarted").map((e) => ({ sender: s.name, text: JSON.stringify(e.entry) }))))).flat()
/** A sender's slot for a target, as src/shem-golem.ts's `senderSlot`. */
const slotOf = (agent) => parseInt(createHash("sha256").update(agent).digest("hex").slice(0, 8), 16) % POOL_SIZE
const counterKey = (start) => `arg:${JSON.stringify({ start })}`
const post = async (url, body, headers = {}) => {
  const r = await fetch(url, { method: "POST", body, headers, signal: ownSignal(90_000, routeOwn(url)) })
  return { status: r.status, text: await r.text() }
}
const next = (start, headers) => post(`${base}/counter/${encodeURIComponent(counterKey(start))}/next`, "", headers)
const bump = (relay, start) => post(`${otherBase}/relay/${encodeURIComponent(`arg:${JSON.stringify({ run: relay })}`)}/bump`, JSON.stringify({ start }))
const answered = (r, value) => r.status === 200 && new RegExp(`(^|[^\\d])${value}([^\\d]|$)`).test(r.text)
const quantile = (xs, q) => xs[Math.min(xs.length - 1, Math.ceil(q * xs.length) - 1)]

let logFrom
const serverLog = (() => {
  if (process.env.SHEM_GOLEM_SERVER_LOG) return process.env.SHEM_GOLEM_SERVER_LOG
  try {
    const pid = execFileSync("lsof", ["-nP", `-iTCP:${new URL(api).port || "80"}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split("\n")[0]
    return /^n(\/.+)$/m.exec(execFileSync("lsof", ["-nP", "-a", "-p", pid, "-d", "1", "-Fn"], { encoding: "utf8" }))?.[1]
  } catch { return undefined }
})()
try { logFrom = serverLog === undefined ? undefined : statSync(serverLog).size } catch { logFrom = undefined }

// (this run's own starts: far from test.sh's counters, `{ start: run }` and up)
const S = run * 10 + 3_000_000
let median
await check("creation-under-load", async () => {
  // (the times are the run's so far, by design, the checks before this one's too; the guard that this check's own
  // creations were seen counts only what follows these indexes, the senders being shared by every creation)
  const starts = new Map()
  for (const s of senders) starts.set(s, await endOf(s))
  const counters = Array.from({ length: 24 }, (_, i) => S + i * 1000)
  const relays = Array.from({ length: 24 }, (_, i) => ({ relay: S + i, start: S + 100_000 + i * 1000 }))
  const got = await Promise.all([...counters.map(async (start) => ({ what: `counter ${start}`, ok: answered(await next(start), start + 1), r: undefined })),
    ...relays.map(async ({ relay, start }) => { const r = await bump(relay, start); return { what: `relay ${relay}`, ok: answered(r, start + 1), r } })])
  const wrong = got.filter((g) => !g.ok)
  if (wrong.length > 0) throw new Error(`${wrong.length} of ${got.length} not answered their value: ${wrong.slice(0, 3).map((g) => `${g.what}: ${g.r?.status ?? ""} ${g.r?.text?.slice(0, 200) ?? ""}`).join("; ")}`)
  const ms = [], missed = [], seen = new Set()
  // (this check's own creations, each by its agent type and the number in its name: S-based, unique to it)
  const want = [...counters.map((n) => `ShemCounter ${n}`), ...relays.map(({ relay }) => `ShemRelay ${relay}`), ...relays.map(({ start }) => `ShemCounter ${start}`)]
  for (const s of senders) for (const e of await oplog(s)) {
    const t = JSON.stringify(e.entry ?? {})
    const named = /x-shem-test-create-(?:not-)?visible-ms: \d+ (Shem\w+)\(.*?(\d{7,})/.exec(t)
    if (Number(e.oplogIndex) >= starts.get(s) && named) seen.add(`${named[1]} ${named[2]}`)
    const m = /x-shem-test-create-visible-ms: (\d+)/.exec(t)
    if (m) ms.push(Number(m[1]))
    const n = /x-shem-test-create-not-visible-ms: (\d+)/.exec(t)
    if (n) missed.push(Number(n[1]))
  }
  ms.sort((a, b) => a - b)
  const absent = want.filter((w) => !seen.has(w))
  if (absent.length > 0) throw new Error(`${absent.length} of this check's ${want.length} creations have no time in the senders' oplogs since it began, by name: ${absent.slice(0, 6).join(", ")}${absent.length > 6 ? ", ..." : ""} (${ms.length + missed.length} times this run)`)
  median = quantile(ms, 0.5)
  console.log(`# trigger-to-visible over ${ms.length} creations (this run's, the senders of both components): median ${median} ms, p99 ${quantile(ms, 0.99)} ms, p99.9 ${quantile(ms, 0.999)} ms, longest ${ms.at(-1)} ms; bound ${CREATE_VISIBLE} ms; ${missed.length} not seen in time${missed.length > 0 ? ` (${missed.join(", ")} ms)` : ""}`)
  if (ms.at(-1) > CREATE_VISIBLE || missed.length > 0) throw new Error(`a creation took longer than CREATE_VISIBLE (${CREATE_VISIBLE} ms): the longest ${ms.at(-1)} ms, ${missed.length} not seen in time`)
})

await check("creator-bound-below-p50", async () => {
  const bound = Math.max(1, Math.floor((median ?? 40) / 2))
  const starts = Array.from({ length: 12 }, (_, i) => S + 500_000 + i * 1000)
  const got = await Promise.all(starts.map(async (start) => ({ start, r: await next(start, { "x-shem-test-create-bound": String(bound) }) })))
  const refused = got.filter(({ r }) => r.status === 503 && json(r.text)?.unavailable?.ran === false && json(r.text)?.unavailable?.reason?._tag === "NotStarted")
  const other = got.filter((g) => !answered(g.r, g.start + 1) && !refused.includes(g))
  if (other.length > 0) throw new Error(`answered neither its value nor 503 NotStarted, ran false: ${other.slice(0, 3).map(({ start, r }) => `${start}: ${r.status} ${r.text.slice(0, 300)}`).join("; ")}`)
  if (refused.length === 0) throw new Error(`a bound of ${bound} ms (half the median ${median} ms) refused no creation: the bound is not what ends the wait`)
  console.log(`# a bound of ${bound} ms: ${refused.length} of ${got.length} refused 503 NotStarted, ran false; the rest answered`)
})

await check("sender-invocations-per-call", async () => {
  const start = S + 900_000
  const slot = `pool-2-${slotOf(`counter/${counterKey(start)}`)}`
  const sender = senders.find((s) => s.name === `ShemSender("${slot}")`)
  const mentions = async (from) => (await oplog(sender, from)).filter((e) => e.entry?.type === "AgentInvocationStarted" && JSON.stringify(e.entry).includes(String(start))).length
  const from1 = (await oplog(sender)).length + 1
  const first = await next(start)
  if (!answered(first, start + 1)) throw new Error(`the new counter: ${first.status} ${first.text.slice(0, 200)}`)
  const newCost = await mentions(from1)
  const from2 = (await oplog(sender)).length + 1
  const again = await next(start)
  if (!answered(again, start + 2)) throw new Error(`the counter again: ${again.status} ${again.text.slice(0, 200)}`)
  const againCost = await mentions(from2)
  // (over all 32 senders, the fewest of three calls: other traffic only adds)
  const fewest = async (call) => {
    let least = Infinity
    for (let i = 0; i < 3; i++) {
      const at = await ends()
      await call(i)
      least = Math.min(least, (await invokedSince(at)).length)
    }
    return least
  }
  const quote = await fewest(async () => { const r = await post(`${base}/desk/arg%3A/quote`, JSON.stringify({ item: "tea", waitMillis: 10000 })); if (!r.text.includes("tea: 300")) throw new Error(`a quote: ${r.status} ${r.text.slice(0, 200)}`) })
  const across = await fewest(async (i) => { const r = await bump(S + 100 + i, S + 950_000 + i * 1000); if (!answered(r, S + 950_000 + i * 1000 + 1)) throw new Error(`a bump: ${r.status} ${r.text.slice(0, 200)}`) })
  console.log(`# sender invocations a call costs: a router's call to a new counter ${newCost} (create, deliver), to the same counter again ${againCost} (deliver); a function call (desk.quote) ${quote}; a call across components to a new relay and counter ${across}`)
  if (newCost !== 2 || againCost !== 1) throw new Error(`a call to a new counter cost its sender ${newCost} invocations (should be 2), to the same counter again ${againCost} (should be 1)`)
})

await check("creator-deletes-nothing", async () => {
  if (serverLog === undefined || logFrom === undefined) throw new Error("no server log to read (SHEM_GOLEM_SERVER_LOG, or the server's output file)")
  const deleted = []
  forEachRecord(serverLog, logFrom, (rec) => {
    if (!/delete_worker|Deleting (agent|worker)/i.test(rec.msg) && !rec.spans.some((s) => /delete_worker/.test(s))) return
    const agent = agentOf(rec) ?? /Shem(?:Other)?Creator\([^)]*\)/.exec(rec.msg)?.[0]
    if (agent !== undefined && /^Shem(Other)?Creator\(/.test(agent)) deleted.push(agent)
  })
  if (deleted.length > 0) throw new Error(`creators deleted: ${[...new Set(deleted)].slice(0, 5).join(", ")}`)
})
process.exit(failed ? 1 : 0)
