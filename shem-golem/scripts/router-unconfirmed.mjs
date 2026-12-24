// router-unconfirmed (test.sh, the latency part, decision 596): a function call whose run's refusing fence is not
// answered by its deadline is answered `Unavailable` `Unconfirmed`, `ran: true`, never `NotStarted`: the router cannot
// tell whether the run began, so it says so, and its caller makes the call again only with its idempotency key.
//
// UC-1 router-unconfirmed: `x-shem-test-stall-first: fence-held` (traced only, src/shem-golem.ts `runFenced`'s
//   `held`): the router does not send the run (`stamp`), as "late" in router-first-call-stall, and at its deadline
//   less `FENCE_RESERVE` holds the call's pool inbox past the deadline before it sends the refusing fence, so the
//   fence is not answered in time. The call is answered 500 (it may have run, decision 635) within 15 s of its deadline, `Unconfirmed`, `ran: true`,
//   not passed on (no `via`), its message saying the outcome is not known. Then the check starts the run itself while
//   the hold lasts (as Golem might after the caller gave up): its outcome is one "it may have run" allows, so it runs
//   at most once (`stamp` writes to `TriggerLog`), and the call's slot is freed within 30 s after the hold ends. It runs
//   in the latency part, alone on its server, because the hold stalls every call of that pool inbox (a pool trades
//   isolation between calls for a bounded agent count, decision 591): no other check's call shares it.
//   Its judge's mutant runs offline (`--mutants`, test.sh's setup part): `unconfirmed-as-notstarted`, the answer the
//   router gave before decision 596 (`NotStarted`, `ran: true`), `ran-false`, `Unconfirmed` with `ran: false`, and
//   `unconfirmed-503`, the status it gave before decision 635; each must be refused, and is.
//   node scripts/router-unconfirmed.mjs <run>   |   node scripts/router-unconfirmed.mjs --mutants
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure.
import { spawnSync } from "node:child_process"
import { answerOf, envelope } from "./envelope.mjs"
import { need } from "./env.mjs"
import { notFailed } from "./agent-state.mjs"
import { runsOf, workerSlot } from "./pool-slots.mjs"
import { lateRunEnded } from "./call-judges.mjs"

const mutants = process.argv.includes("--mutants")
const run = Number(process.argv[2])
/** The router's numbers (src/shem-golem.ts): its deadline from its start, and the fence's reserve before it. */
const MOVE_BUDGET = 40_000, FENCE_RESERVE = 5_000
/** The hold `runFenced`'s `held` sets: twice what is left to the deadline, and 10 s. */
const HOLD = 2 * FENCE_RESERVE + 10_000
/** Each CLI call's own bound, as router-checks.mjs's. */
const CLI_BOUND = 3 * 34_000
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const json = (text) => { try { return JSON.parse(text) } catch { return undefined } }
/** UC-1's judge of the router's answer: what is wrong with it (none: an `Unconfirmed` 500, `ran: true`, in time; a call
 *  that may have run is 500, decision 635). */
const judged = ({ status, text, ms }) => {
  const wrong = [], b = json(text), u = b?.unavailable
  if (status !== 500) wrong.push(`answered ${status}, not 500`)
  if (u?.ran !== true) wrong.push(`its Unavailable's ran ${u?.ran}, not true`)
  if (u?.reason?._tag !== "Unconfirmed") wrong.push(`its reason ${u?.reason?._tag}, not Unconfirmed`)
  if (u?.via !== undefined) wrong.push(`passed on (via ${u.via}): the router met it itself`)
  if (!String(b?.defect).includes("cannot confirm the call's outcome")) wrong.push(`its message does not say the outcome is not known: ${b?.defect}`)
  if (ms < MOVE_BUDGET - 1_000 || ms > MOVE_BUDGET + 15_000) wrong.push(`answered in ${ms} ms, not within 15 s of its deadline (${MOVE_BUDGET} ms)`)
  return wrong
}

if (mutants) {
  const body = (reason, ran) => JSON.stringify({ defect: "Unavailable: the function stamp (its run's refusing fence was not answered by its deadline, so whether the run began is not known: the provider cannot confirm the call's outcome; it may have run, in part)", unavailable: { kind: "function", name: "stamp", reason: { _tag: reason, detail: "d" }, ran } })
  await check("router-unconfirmed judge: an Unconfirmed 500, ran true, in time, is taken", () => {
    const w = judged({ status: 500, text: body("Unconfirmed", true), ms: MOVE_BUDGET + 500 })
    if (w.length > 0) throw new Error(w.join("; "))
  })
  for (const [name, text, status] of [["unconfirmed-as-notstarted", body("NotStarted", true), 500], ["ran-false", body("Unconfirmed", false), 500], ["unconfirmed-503", body("Unconfirmed", true), 503]]) {
    await check(`router-unconfirmed mutant ${name}: refused`, () => {
      if (judged({ status, text, ms: MOVE_BUDGET + 500 }).length === 0) throw new Error("taken")
    })
  }
  process.exit(failed ? 1 : 0)
}

const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const golem = (args) => spawnSync("golem", args, { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", env: process.env, timeout: CLI_BOUND, killSignal: "SIGKILL" })
/** `golem agent invoke`: its exit status, all it printed, and the method's result. */
const invoke = (flags, agent, method, ...args) => {
  const r = golem(["agent", "invoke", "-L", "--format", "json", ...flags, agent, method, ...args])
  if (r.error !== undefined) return { status: null, output: `golem agent invoke ${agent} ${method}: ${String(r.error.message ?? r.error)} (bound ${CLI_BOUND} ms)`, value: undefined }
  const line = (r.stdout ?? "").split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  let value
  try { value = line === undefined ? undefined : answerOf(JSON.parse(line).resultJson?.value) } catch (e) { value = e.message }
  return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}`, value }
}
/** What `stamp`'s runs reported to `TriggerLog(<tag>)`. */
const stamped = (tag) => {
  const out = invoke([], `TriggerLog("${tag}")`, "list")
  if (out.value === undefined) throw new Error(`no TriggerLog result: ${out.output.slice(-300)}`)
  return JSON.parse(out.value)
}
/** Until `ok()` holds, at most `ms`: whether it does. */
const within = async (ms, ok) => {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(500)) if (ok()) return true
  return ok()
}
const meta = (agent) => {
  const r = golem(["agent", "get", "-L", "--format", "json", agent])
  if (r.error !== undefined) throw new Error(`golem agent get ${agent}: ${String(r.error.message ?? r.error)} (bound ${CLI_BOUND} ms)`)
  if (/"status"\s*:\s*"Failed"/.test(r.stdout ?? "")) notFailed(agent, { status: "Failed" })
  return r.stdout ?? ""
}
const freed = (pool, handle) => {
  const r = invoke([], pool, "held", JSON.stringify(handle))
  const line = r.output.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  try { return line !== undefined && JSON.parse(JSON.parse(line).resultJson.value.value) === null } catch { return false }
}

await check("router-unconfirmed", async () => {
  const t = Date.now()
  const r = await fetch(`${base}/fn/stamp`, { method: "POST", body: JSON.stringify({ run: `unc-${run}`, n: 3 }), headers: { "x-shem-test-stall-first": "fence-held" }, signal: AbortSignal.timeout(MOVE_BUDGET + 30_000) })
  const g = { status: r.status, text: await r.text(), ms: Date.now() - t }
  const answeredAt = Date.now()
  const wrong = judged(g)
  const lateHeader = r.headers.get("x-shem-test-late")
  if (lateHeader === null) wrong.push("the 503 carried no x-shem-test-late")
  else {
    const late = JSON.parse(decodeURIComponent(lateHeader))
    const pooled = new RegExp(`(pool-3-\\d+)~[^~]+~\\d+~\\d+~${late.handle}`).exec(JSON.stringify(late.wire))?.[1]
    if (pooled === undefined) wrong.push(`its wire names no slot of a pool inbox for ${late.handle}`)
    // (started while the hold lasts, triggered as every sender triggers a run; its end is the worker's going, or with
    // deletion off its run ending, decision 503)
    // (a late header without its worker or handle is said at once, naming what it held: no lookup of "undefined")
    if (typeof late.worker !== "string" || late.worker === "" || typeof late.handle !== "string" || late.handle === "") throw new Error(`x-shem-test-late names no worker or handle: ${JSON.stringify(late).slice(0, 300)}`)
    const worker = `ShemFunction("${late.worker}")`
    const holdEnds = t + MOVE_BUDGET - FENCE_RESERVE + HOLD
    // (its run's end: a run naming the call's handle, past those before the trigger, ended in the worker's oplog;
    // the worker is reused, decision 598, so its being Idle says nothing of this run: call-judges.mjs's lateRunEnded)
    const before = (await runsOf(worker, late.handle, ["-L"], { beforeTrigger: true })).length
    const started = invoke(["--trigger"], worker, "run", ...envelope({ wire: late.wire }))
    if (started.status !== 0) wrong.push(`the late start failed (exit ${started.status}): ${started.output.slice(-300)}`)
    // (a pooled worker is never deleted, decision 598: its run's end is its being idle, with deletion on or off, and
    // its claim slot freed of the call)
    else {
      let seen = { ended: false, count: before }
      for (const by = Date.now() + Math.max(0, holdEnds - Date.now()) + 30_000; !(seen = lateRunEnded(await runsOf(worker, late.handle), before)).ended && Date.now() < by;) await sleep(500)
      meta(worker)
      if (!seen.ended) wrong.push(`the late run on ${worker} (naming ${late.handle}) had not ended 30 s after the hold: ${seen.count} runs name it, ${before} before the trigger`)
      else if ((await workerSlot(worker))?.call?.handle === late.handle) wrong.push(`the late run on ${worker} ended, yet its claim slot still holds ${late.handle}`)
    }
    const ran = stamped(`unc-${run}`)
    if (ran.length > 1) wrong.push(`the late run ran ${ran.length} times: ${JSON.stringify(ran)}`)
    if (pooled !== undefined && !(await within(Math.max(0, holdEnds - Date.now()) + 30_000, () => freed(`ShemInbox(${JSON.stringify(pooled)})`, late.handle)))) wrong.push(`${late.handle}'s slot of ${pooled} was still held 30 s after the hold`)
    console.log(`# router-unconfirmed: ${g.status} in ${g.ms} ms; the late run, started ${Date.now() - answeredAt} ms before this line, ran ${ran.length} time(s)`)
  }
  if (wrong.length > 0) throw new Error(`${wrong.join("; ")} (answered: ${g.text.slice(0, 300)})`)
})
process.exit(failed ? 1 : 0)
