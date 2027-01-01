// An actor whose Golem agent failed for good (ticket 489, decision 1082). Golem leaves an agent Failed once an
// invocation of it fails (a trap of Shem's own code in it; a crash of the actor's handler never does: Shem's actor host
// ends that call interrupted and goes on, decision 636), and runs none of its invocations after it, refusing each with
// "Previous invocation failed". The router answered a later call to such an actor 500, "the router failed", its own
// defect (f4-sets take D, GFT14's collateral). A caller now hears the actor's typed end: 503 `Unavailable`, `NotHosted`,
// `ran: false`, naming the actor and its key, as Http.provider decodes it.
// - router-failed-agent: an hbnote's `set` whose wire says `x-shem-test-fail-invocation;` (traced only) fails its
//   invocation, so Golem leaves the agent Failed (its metadata says so). That call ends interrupted, 409, as a crash
//   ends one in Shem's actor host, once the router's look at the actor's agent finds it Failed (before, its caller
//   heard nothing within 120 s); a later `get` through the router is answered 503 with that `Unavailable`, and never
//   500.
// - router-failed-agent-untraced: the knob is for tests only. It is read only where the component's own trace setting
//   is "1" (`traced()`: this app's golem.yaml sets SHEM_GOLEM_TRACE for the main component alone; a deploy that sets
//   none, as a default deploy does, and whose cards grant no read of it, never reads it). The other component's
//   `ofail`, untraced, is sent the same words: it answers them as any call, then a second call, and its agent is not
//   Failed.
// Mutants, in scripts/receipt-retention-mutants.mjs: failed-agent-500 answers the later get as before;
// failed-agent-unwatched drops the router's look, so the failing set is unanswered; fail-knob-untraced
// reads the knob with no trace, which the second must refuse. Run by test.sh's deploy part:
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
const call = async (key, method, body, at = `${base}/hbnote`) => {
  const t = Date.now()
  const r = await fetch(`${at}/${encodeURIComponent(key)}/${method}`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(120_000) })
  return { status: r.status, text: await r.text(), ms: Date.now() - t }
}

await check("router-failed-agent", async () => {
  const key = `arg:${JSON.stringify({ name: `failed-agent-${run}` })}`
  const first = await call(key, "set", { text: "before" })
  if (first.status !== 200) throw new Error(`the note's first set: ${first.status} ${first.text.slice(0, 300)}`)
  // (the invocation fails, and Golem leaves the agent Failed within a second or so: the call ends interrupted, 409,
  // as a crash ends it in Shem's actor host, within the router's watch pace, never silent until the request's limit)
  let failing
  try { failing = await call(key, "set", { text: "x-shem-test-fail-invocation;" }) }
  catch (e) { throw new Error(`the failing set had no answer within 120 s: ${String(e?.message ?? e)}`) }
  console.log(`# the failing set: ${failing.status} ${failing.text.slice(0, 200)} in ${failing.ms} ms`)
  if (failing.status !== 409 || json(failing.text)?.interrupted !== true) throw new Error(`the failing set answered ${failing.status}, not 409 interrupted: ${failing.text.slice(0, 300)}`)
  // (the agent's metadata, as Golem keeps it: Failed, once Golem has given up on the invocation)
  const path = `${api}/v1/components/${componentId()}/workers/${encodeURIComponent(`ShemHbnote(${JSON.stringify(key)})`)}`
  let status
  for (const until = Date.now() + 120_000; ; await sleep(1_000)) {
    const m = json(await (await fetch(path, { headers: auth, signal: AbortSignal.timeout(10_000) })).text())
    status = m?.status ?? m?.metadata?.status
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
  const knob = await call(key, "say", { text: "x-shem-test-fail-invocation;" }, other)
  if (knob.status !== 200 || json(knob.text) !== "x-shem-test-fail-invocation;") throw new Error(`the knob's call, untraced: ${knob.status} ${knob.text.slice(0, 300)} (should be 200, its text)`)
  const after = await call(key, "say", { text: "after" }, other)
  if (after.status !== 200 || json(after.text) !== "after") throw new Error(`the call after it: ${after.status} ${after.text.slice(0, 300)}`)
  const path = `${api}/v1/components/${componentId("shemgolem:effect-other")}/workers/${encodeURIComponent(`ShemOfail(${JSON.stringify(key)})`)}`
  const m = json(await (await fetch(path, { headers: auth, signal: AbortSignal.timeout(10_000) })).text())
  const status = m?.status ?? m?.metadata?.status
  if (status === undefined || status === "Failed") throw new Error(`the untraced actor's agent is ${status ?? "unread"}: ${JSON.stringify(m).slice(0, 300)}`)
  console.log(`# untraced: the knob answered in ${knob.ms} ms, the call after in ${after.ms} ms; its agent ${status}`)
})
process.exit(failed ? 1 : 0)
