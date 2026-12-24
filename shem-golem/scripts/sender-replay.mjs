// A sender (`ShemSender("pool-2-<n>")`, src/shem-golem.ts) never activates an agent that may be deleted or made
// under it. Golem 1.6.4 fails a durable agent for good when it replays a call to another agent whose activation it
// recorded and whose result it did not (stopped while the call was under way: for a trigger, while Golem dispatches
// it), if that agent's incarnation has changed since ("RPC target activation fingerprint changed during replay",
// `activate_rpc_target`, `durable_host/rpc/target.rs`; `run_invoke` activates the target as it dispatches the trigger,
// not when the client is made). A sender so failed holds one sixteenth of all routing. So a sender calls an actor's
// agent itself only when it is there (an actor's agent there is never deleted), and has a relay send any other wire.
// - sender-replay-absent-target: a sender sent a wire for an actor id never created (`deliver`, by Golem's CLI, so that
//   no creator makes its agent first) records no activation of it in its oplog, and answers.
// - sender-relay-never: a relay that never answers (traced only: the Reaper's `forward` parks for good on a wire that
//   says `x-shem-test-relay-never`) holds its sender at most `FIRST_START`: the sender answers that it may have sent
//   the wire (its caller then ends the call as a timed-out send), within that bound and 15 s, then answers its next
//   invocation. The relay carries a deadline (`until`, `FIRST_START` less `DISPATCH_ALLOWANCE`, 200 ms: the longest
//   activation and dispatch measured, 149 ms, plus a quarter; README), past which it sends nothing, so the call's
//   interrupt, sent after, never reaches the actor before the wire.
// - relay-late-sends-nothing: a relay (the Reaper's `forward`: actor, key, wire, until, scheduled false; by Golem's CLI) asked to send a wire to an echoer that
//   is there, past its deadline, answers "late" and sends nothing, then or after: the echoer's oplog never shows the
//   wire. Its control: the same with a deadline still ahead answers "" and the echoer's oplog shows the wire, within
//   the same look's 10 s (after which an ephemeral invocation that has answered has nothing left to send).
// - sender-relay-done-while-stopped: a sender stopped (Golem's interrupt) while its relay is under way, the relay
//   finishing meanwhile (traced only: `x-shem-test-relay-hold: <ms>` in the wire, the relay holding that long before
//   it answers), then resumed, goes on: not failed, its send ended, and it answers its next invocation. A durable
//   agent resumed after the ephemeral agent it awaited (`invoke_and_await`) finished hangs for good, Running and
//   silent, its own timeouts never firing (Golem 1.6.4, G30); so a sender never awaits a relay, it triggers it and
//   awaits a Golem promise the relay completes.
// Run: node scripts/sender-replay.mjs <run> [<name>: that check alone]. Prints `ok - <name>` or `not ok - <name>: ...`.
import { bound } from "./src-bounds.mjs"
import { envelope } from "./envelope.mjs"
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"
import { items } from "./oplog-items.mjs"

const run = Number(process.argv[2])
const only = process.argv[3]
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const golem = (...args) => execFileSync("golem", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 })
const main = (() => { const out = golem("component", "get", "-L", "shemgolem:effect-main", "--format", "json"); return JSON.parse(out.slice(out.indexOf("{"))).componentId })()
const worker = (name) => `${api}/v1/components/${main}/workers/${encodeURIComponent(name)}`
const oplog = async (name) => {
  const entries = []
  for (let from = 1; ; from += 100) {
    const got = items((await (await fetch(`${worker(name)}/oplog?from=${from}&count=100`, { headers: auth, signal: AbortSignal.timeout(10_000) })).json())?.entries)
    entries.push(...got)
    if (got.length < 100) break
  }
  return entries
}
const status = async (name) => (await (await fetch(worker(name), { headers: auth, signal: AbortSignal.timeout(10_000) })).json())?.status
const said = (e) => String(e.stderr ?? e.message).split("\n").filter((l) => l.trim() !== "").slice(0, 6).join(" | ")

let failed = false
const check = async (name, f) => {
  if (only !== undefined && name !== only) return
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ").slice(0, 1500)}`) }
}

await check("sender-replay-absent-target", async () => {
  const sender = `ShemSender("pool-2-${run % 16}")`
  const key = `arg:{"never":${run}}`
  const before = (await oplog(sender)).length
  let answer
  try { answer = golem("agent", "invoke", "-L", "--no-stream", sender, "deliver", ...envelope({ actor: "echoer", key, wire: JSON.stringify({ t: "~tick", at: 0, p: 1 }) })).trim() }
  catch (e) { throw new Error(`the sender did not answer: ${said(e)}`) }
  // (the entries of this invocation that name the echoer's agent: its activation, if the sender made one)
  const named = (await oplog(sender)).slice(before).map((e) => JSON.stringify(e)).filter((j) => j.includes(`never\\\\\\":${run}`) || j.includes(`never\\":${run}`) || j.includes(`never":${run}`))
  const kinds = named.map((j) => { const o = JSON.parse(j); return o.entry?.type ?? o.entryType ?? "?" })
  const activated = named.filter((j) => JSON.parse(j).entry?.functionName === "golem::rpc::wasm-rpc::activate")
  console.log(`# ${sender} answered ${answer.slice(0, 300).split("\n").join(" ")}; its entries naming the echoer: ${kinds.join(", ") || "none"}`)
  if (activated.length > 0) throw new Error(`the sender activated the absent echoer's agent: ${activated[0].slice(0, 600)}`)
})
await check("sender-relay-never", async () => {
  const FIRST_START = bound("FIRST_START")
  const sender = `ShemSender("pool-2-${(run + 1) % 16}")`
  const key = `arg:{"never":${run + 1}}`
  const wire = JSON.stringify({ t: "~tick", at: 0, p: 1, test: "x-shem-test-relay-never" })
  const t = Date.now()
  let answer
  try {
    answer = execFileSync("golem", ["agent", "invoke", "-L", "--no-stream", "--format", "json", sender, "deliver", ...envelope({ actor: "echoer", key, wire })],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: FIRST_START + 30_000 })
  } catch (e) { throw new Error(`the sender did not answer within ${Date.now() - t} ms: ${said(e)}`) }
  const ms = Date.now() - t
  const text = answer.split("\n").filter((l) => l.trim() !== "").join(" ")
  if (!/may have sent/i.test(text)) throw new Error(`the sender answered ${text.slice(0, 300)} in ${ms} ms, not that it may have sent the wire`)
  if (ms > FIRST_START + 15_000) throw new Error(`the sender answered after ${ms} ms, past ${FIRST_START} ms and 15 s`)
  try { golem("agent", "invoke", "-L", "--no-stream", sender, "ready", ...envelope({})) } catch (e) { throw new Error(`the sender did not answer ready after: ${said(e)}`) }
  console.log(`# ${sender}: ${text.slice(0, 160)} in ${ms} ms, then ready answered`)
})
await check("relay-late-sends-nothing", async () => {
  const key = `arg:{"late":${run}}`
  const target = `ShemEchoer(${JSON.stringify(key)})`
  golem("agent", "new", "-L", target)
  const forward = (mark, until) => {
    try { return golem("agent", "invoke", "-L", "--no-stream", "--format", "json", "ShemReaper()", "forward", JSON.stringify("echoer"), JSON.stringify(key), JSON.stringify(JSON.stringify({ t: "~tick", at: 0, p: 1, test: mark })), String(until), "false").split("\n").filter((l) => l.trim() !== "").join(" ") }
    catch (e) { throw new Error(`forward did not answer: ${said(e)}`) }
  }
  const seen = async (mark) => (await oplog(target)).some((e) => JSON.stringify(e).includes(mark))
  const late = `x-shem-test-late-${run}`, ahead = `x-shem-test-ahead-${run}`
  const a1 = forward(late, Date.now() - 1)
  const a2 = forward(ahead, Date.now() + 60_000)
  if (!/late/.test(a1)) throw new Error(`past its deadline, forward answered ${a1.slice(0, 300)}, not "late"`)
  if (/late|absent/.test(a2)) throw new Error(`with its deadline ahead, forward answered ${a2.slice(0, 300)}, not ""`)
  let control = false
  for (const until = Date.now() + 10_000; Date.now() < until;) {
    if (await seen(late)) throw new Error(`the wire forward answered "late" for reached the echoer`)
    control ||= await seen(ahead)
    await new Promise((res) => setTimeout(res, 500))
  }
  if (await seen(late)) throw new Error(`the wire forward answered "late" for reached the echoer`)
  if (!control) throw new Error(`the control's wire, sent with its deadline ahead, never showed in the echoer's oplog within 10 s: the look sees nothing`)
  console.log(`# forward past its deadline: ${a1.slice(0, 80)}, nothing reached the echoer; ahead: ${a2.slice(0, 80)}, seen`)
})
await check("sender-relay-done-while-stopped", async () => {
  const FIRST_START = bound("FIRST_START"), HOLD = 15_000
  const sender = `ShemSender("pool-2-${(run + 2) % 16}")`
  const key = `arg:{"stopped":${run}}`
  const wire = JSON.stringify({ t: "~tick", at: 0, p: 1, test: `x-shem-test-relay-hold: ${HOLD}` })
  // (the relay under way: the sender's oplog, as Golem's CLI shows it, names one more call of `forward` than before;
  // the REST oplog does not carry the method's name for these entries)
  const forwards = () => (golem("agent", "oplog", "-L", sender).match(/"forward"/g) ?? []).length
  const before = forwards()
  golem("agent", "invoke", "-L", "--no-stream", "--trigger", sender, "deliver", ...envelope({ actor: "echoer", key, wire }))
  for (const until = Date.now() + 30_000; ;) {
    if (forwards() > before) break
    if (Date.now() > until) throw new Error(`the sender ${sender} never called its relay within 30 s`)
    await new Promise((res) => setTimeout(res, 250))
  }
  golem("agent", "interrupt", "-L", sender)
  // (the relay finishes while the sender is stopped)
  await new Promise((res) => setTimeout(res, HOLD + 5_000))
  golem("agent", "resume", "-L", sender)
  const t = Date.now()
  try {
    execFileSync("golem", ["agent", "invoke", "-L", "--no-stream", sender, "ready", ...envelope({})], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: FIRST_START + 30_000 })
  } catch (e) { throw new Error(`the sender did not answer within ${Date.now() - t} ms of its resume (hung on the relay it awaited?): ${said(e)}`) }
  const s = await status(sender)
  if (s === "Failed") throw new Error(`the sender is Failed after its resume`)
  console.log(`# ${sender}: resumed after its relay finished, answered ready in ${Date.now() - t} ms, ${s}`)
})
process.exit(failed ? 1 : 0)
