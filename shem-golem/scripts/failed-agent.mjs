// A crashed turn on Golem, and an actor whose Golem agent failed for good (ticket 489, decision 1082).
// - router-crashed-turn (part 2a): a defect raised in Shem's own code around an actor's turn (the actor's `deliver`)
//   is dropped as core's host drops a crashed turn (host.ts `crashed`; `crashedTurn` in src/shem-golem.ts): the turn's
//   writes undone, the defect reported, its call ended interrupted, and the actor goes on. An hbnote's `set` whose
//   wire says `x-shem-test-fail-invocation;` (traced only) dies after its turn's write: that call ends 409 interrupted,
//   a `get` then answers the note set before it (the write dropped), the agent is not Failed, and a later `set` and
//   `get` answer as any do.
// - router-awaited-crash (part 2b): a defect in a method other agents await (the actor's `look`, a reader's first
//   look at a submitted call's record) is dropped as a crashed turn is, and its caller hears it typed, the declared
//   `Refused` marked as a defect (`awaitedTurn`, `calleeDefect`): an hbnote whose key says `x-shem-test-fail-look;` (traced only) has
//   a `set` submitted; the attach to it is answered within 120 s, never a hang; the agent is not Failed; and a `get`
//   then answers the note the submitted set wrote.
// - router-failed-agent (part 1): Golem leaves an agent Failed once an invocation of it fails outside what Shem can
//   catch, as its own trap in a host call does (G43, ticket 502), and runs none of its invocations after it, refusing
//   each with "Previous invocation failed". The router answered a later call to such an actor 500, "the router
//   failed" (f4-sets take D, GFT14's collateral). An hbnote's `set` whose wire says `x-shem-test-trap-invocation;`
//   (traced only) ends its invocation with an interruption raised out of it, no defect: the agent is Failed. That call
//   ends 409 interrupted, once the router's look at the actor's agent finds it Failed (before, its caller heard nothing
//   within 120 s); a later `get` is answered 503 `Unavailable`, `NotHosted`, `ran: false`, naming the actor and its
//   key, and never 500.
// - router-failed-agent-untraced: the knobs are for tests only, read only where the component's own trace setting is
//   "1" (`traced()`: this app's golem.yaml sets SHEM_GOLEM_TRACE for the main component alone; a deploy that sets none,
//   as a default deploy does, and whose cards grant no read of it, never reads it). The other component's `ofail`,
//   untraced, is sent both knobs' words: it answers them as any call, then a second call, and its agent is not Failed.
// Mutants, in scripts/receipt-retention-mutants.mjs: steady-no-catch (no crashed turn: the fail knob fails the agent),
// state-not-restored (the dropped turn's write survives), carried-call-not-ended (its call is not ended), all caught
// by router-crashed-turn; defect-untyped (a crashed awaited turn raised, untyped: the agent Failed) caught by
// router-awaited-crash; failed-agent-500 answers the later get as before; failed-agent-unwatched drops the router's
// look, so the trapping set is unanswered; fail-knob-untraced reads the knob with no trace, which the third must
// refuse. Run by test.sh's guard part:
//   node scripts/failed-agent.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure.
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const json = (text) => { try { return JSON.parse(text) } catch { return undefined } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const componentId = (component = "shemgolem:effect-main") => {
  const out = execFileSync("golem", ["component", "get", "-L", component, "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 })
  return JSON.parse(out.slice(out.indexOf("{"))).componentId
}
/** An agent's status as Golem keeps it (tests only, a REST read). */
const statusOf = async (component, agent) => {
  const m = json(await (await fetch(`${api}/v1/components/${componentId(component)}/workers/${encodeURIComponent(agent)}`, { headers: auth, signal: AbortSignal.timeout(10_000) })).text())
  return m?.status ?? m?.metadata?.status
}
const call = async (key, method, body, at = `${base}/hbnote`) => {
  const t = Date.now()
  const r = await fetch(`${at}/${encodeURIComponent(key)}/${method}`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(120_000) })
  return { status: r.status, text: await r.text(), ms: Date.now() - t }
}

await check("router-crashed-turn", async () => {
  const key = `arg:${JSON.stringify({ name: `crashed-turn-${run}` })}`
  const first = await call(key, "set", { text: "before" })
  if (first.status !== 200) throw new Error(`the note's first set: ${first.status} ${first.text.slice(0, 300)}`)
  let crashing
  try { crashing = await call(key, "set", { text: "x-shem-test-fail-invocation;" }) }
  catch (e) { throw new Error(`the crashing set had no answer within 120 s: ${String(e?.message ?? e)}`) }
  console.log(`# the crashing set: ${crashing.status} ${crashing.text.slice(0, 200)} in ${crashing.ms} ms`)
  if (crashing.status !== 409 || json(crashing.text)?.interrupted !== true) throw new Error(`the crashing set answered ${crashing.status}, not 409 interrupted: ${crashing.text.slice(0, 300)}`)
  const got = await call(key, "get")
  if (got.status !== 200 || json(got.text) !== "before") throw new Error(`the get after the crashed turn: ${got.status} ${got.text.slice(0, 300)}, not 200 "before" (the crashed turn's write kept)`)
  const status = await statusOf("shemgolem:effect-main", `ShemHbnote(${JSON.stringify(key)})`)
  if (status === undefined || status === "Failed") throw new Error(`the note's agent is ${status ?? "unread"} after the crashed turn`)
  const again = await call(key, "set", { text: "after" })
  const last = await call(key, "get")
  if (again.status !== 200 || last.status !== 200 || json(last.text) !== "after") throw new Error(`the set and get after it: ${again.status}, ${last.status} ${last.text.slice(0, 300)}`)
  console.log(`# after the crashed turn: get ${got.status} in ${got.ms} ms, the agent ${status}, then set and get answered`)
})
await check("router-awaited-crash", async () => {
  const key = `arg:${JSON.stringify({ name: `x-shem-test-fail-look;-${run}` })}`
  const sub = await call(key, "set/receipts", { text: "submitted" })
  if (sub.status !== 202) throw new Error(`the submit: ${sub.status} ${sub.text.slice(0, 300)}`)
  const handle = json(sub.text)?.handle
  let attach
  try { attach = await call(key, `set/receipts/${encodeURIComponent(handle)}`) }
  catch (e) { throw new Error(`the attach had no answer within 120 s: ${String(e?.message ?? e)}`) }
  console.log(`# the attach, its look crashed: ${attach.status} ${attach.text.slice(0, 300)} in ${attach.ms} ms`)
  const status = await statusOf("shemgolem:effect-main", `ShemHbnote(${JSON.stringify(key)})`)
  if (status === undefined || status === "Failed") throw new Error(`the actor's agent is ${status ?? "unread"} after its look crashed`)
  let got
  for (const until = Date.now() + 60_000; ; await sleep(1_000)) {
    got = await call(key, "get")
    if (got.status === 200 && json(got.text) === "submitted") break
    if (Date.now() > until) throw new Error(`the get after the crashed look: ${got.status} ${got.text.slice(0, 300)}, not 200 "submitted"`)
  }
  console.log(`# after the crashed look: the agent ${status}, get ${got.status} in ${got.ms} ms`)
})
await check("router-failed-agent", async () => {
  const key = `arg:${JSON.stringify({ name: `failed-agent-${run}` })}`
  const first = await call(key, "set", { text: "before" })
  if (first.status !== 200) throw new Error(`the note's first set: ${first.status} ${first.text.slice(0, 300)}`)
  // (the invocation fails, and Golem leaves the agent Failed within a second or so: the call ends interrupted, 409,
  // as a crash ends it in Shem's actor host, within the router's watch pace, never silent until the request's limit)
  let failing
  try { failing = await call(key, "set", { text: "x-shem-test-trap-invocation;" }) }
  catch (e) { throw new Error(`the failing set had no answer within 120 s: ${String(e?.message ?? e)}`) }
  console.log(`# the failing set: ${failing.status} ${failing.text.slice(0, 200)} in ${failing.ms} ms`)
  if (failing.status !== 409 || json(failing.text)?.interrupted !== true) throw new Error(`the failing set answered ${failing.status}, not 409 interrupted: ${failing.text.slice(0, 300)}`)
  // (the agent's metadata, as Golem keeps it: Failed, once Golem has given up on the invocation)
  let status
  for (const until = Date.now() + 120_000; ; await sleep(1_000)) {
    status = await statusOf("shemgolem:effect-main", `ShemHbnote(${JSON.stringify(key)})`)
    if (status === "Failed") break
    if (Date.now() > until) throw new Error(`the note's agent is ${status ?? "unread"}, not Failed, 120 s after the failing set`)
  }
  const later = await call(key, "get")
  const u = json(later.text)?.unavailable
  const wrong = []
  if (later.status !== 503) wrong.push(`answered ${later.status}, not 503`)
  if (u?.kind !== "actor" || u?.name !== "hbnote" || u?.reason?._tag !== "NotHosted" || u?.ran !== false) wrong.push(`its unavailable is ${JSON.stringify(u)}, not the actor hbnote's NotHosted, ran false`)
  if (!String(u?.reason?.detail ?? "").includes(key) || !String(u?.reason?.detail ?? "").includes("Previous invocation failed")) wrong.push("its detail names not the key and Golem's words")
  if (wrong.length > 0) throw new Error(`${wrong.join("; ")}: ${later.text.slice(0, 400)}`)
  console.log(`# the later get: ${later.status} in ${later.ms} ms`)
})
await check("router-failed-agent-untraced", async () => {
  const other = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem-other/ofail`
  const key = `arg:${JSON.stringify({ run: `failed-agent-untraced-${run}` })}`
  let knob
  for (const words of ["x-shem-test-fail-invocation;", "x-shem-test-trap-invocation;"]) {
    knob = await call(key, "say", { text: words }, other)
    if (knob.status !== 200 || json(knob.text) !== words) throw new Error(`the knob's call, untraced (${words}): ${knob.status} ${knob.text.slice(0, 300)} (should be 200, its text)`)
  }
  const after = await call(key, "say", { text: "after" }, other)
  if (after.status !== 200 || json(after.text) !== "after") throw new Error(`the call after it: ${after.status} ${after.text.slice(0, 300)}`)
  const status = await statusOf("shemgolem:effect-other", `ShemOfail(${JSON.stringify(key)})`)
  if (status === undefined || status === "Failed") throw new Error(`the untraced actor's agent is ${status ?? "unread"}`)
  console.log(`# untraced: the knob answered in ${knob.ms} ms, the call after in ${after.ms} ms; its agent ${status}`)
})
process.exit(failed ? 1 : 0)
