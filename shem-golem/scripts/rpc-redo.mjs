// Invariant Q's fact F1 over agent-to-agent RPC (research note `shem-golem-deletion-safety.md`, "V1 over RPC"): a
// sender's trigger made again, with the key the target already has, while the target is being deleted, is refused
// safely; a trigger with a new key in the same place is G32's window (the server aborts).
//
// `RedoSender.send` triggers `RedoTarget.poke` (src/rpc-redo-probe.ts, no Shem code). Once a sender has sent, its oplog
// holds the trigger's host call: a Start (`golem::rpc::wasm-rpc::invoke`) and its End. Golem's revert of the sender
// to the Start's index (`RevertToOplogIndex`) drops the End: the sender is replayed, and makes the trigger again live,
// under the key Golem derives from the Start's index, so the same key the target already has (the replayed-sender
// redo of production, made at a chosen moment). Reverted to the index before the Start, the trigger is made again under
// a new Start, so a new key (the control).
//
//   node scripts/rpc-redo.mjs sanity             no deletion: `same` leaves the target's pokes at 1 (the redo is refused
//                                                as a repeat), `new` makes them 2 (the redo is delivered): the revert
//                                                makes the redo, with the key each variant says
//   node scripts/rpc-redo.mjs <same|new> <rounds> [senders]
//                                                each round: a new target, `senders` new senders (default 10) that each
//                                                trigger it once; then all senders reverted, woken at once, and the
//                                                target's REST DELETE at an offset drawn from -30..+50 ms of the
//                                                wakes; the server must answer after each round
//   node scripts/rpc-redo.mjs <m1|m1-fork> <rounds> [pairs]
//                                                V3, Invariant Q's M1 (the deleter is the only sender): each round,
//                                                `pairs` (default 10) targets made, and a sender each that triggers
//                                                it, then waits on its gate (`RedoGate`), then deletes it by REST from
//                                                its own code (`RedoSender.sendDelete`). While it waits, the sender is
//                                                reverted to its trigger's Start and its gate opened: its replay makes
//                                                the trigger again, live, with the key the target has, and deletes
//                                                right after (one gate read between). The server must stay up, the
//                                                replay finish, and each target be gone. (Reverting after the DELETE
//                                                instead fails the sender for good, G21: its replayed activation of a
//                                                deleted target.) `m1-fork`, the mutant: the DELETE from a second
//                                                fiber, beside the trigger (expected to abort)
// (in scripts/golem-server.mjs --deploy: SHEM_GOLEM_API_URL set, the app deployed)
import { execFileSync } from "node:child_process"
import assert from "node:assert/strict"
import { items, methodOf } from "./oplog-items.mjs"
import "./env.mjs"

const api = process.env.SHEM_GOLEM_API_URL.replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const [variant, roundsArg, sendersArg] = process.argv.slice(2)
if (!["sanity", "same", "new", "m1", "m1-fork"].includes(variant)) throw new Error("usage: rpc-redo.mjs <sanity|same|new|m1|m1-fork> [rounds] [senders|pairs]")
const rest = async (path, o = {}) => {
  const r = await fetch(`${api}/v1/${path}`, { ...o, headers: { authorization: `Bearer ${token}`, ...(o.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(30_000) })
  return { status: r.status, text: await r.text() }
}
const out = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8" })
const component = JSON.parse(out.slice(out.indexOf("{")))
const cid = component.componentId ?? component.id
const env = JSON.parse((await rest(`envs/${component.environmentId}`)).text)
const named = (v) => ({ kind: "record", value: { fields: [{ kind: "string", value: v }] } })
const invoke = (type, name, method, fields) => rest("agents/invoke-agent", { method: "POST", body: JSON.stringify({
  appName: "shemgolem", envName: env.name, agentTypeName: type, mode: "await", methodName: method,
  parameters: named(name), methodParameters: { kind: "record", value: { fields } } }) })
const agentPath = (type, name) => `components/${cid}/workers/${encodeURIComponent(`${type}(${JSON.stringify(name)})`)}`
const send = async (sender, target) => {
  const r = await invoke("RedoSender", sender, "send", [{ kind: "string", value: target }, { kind: "f64", value: 1 }])
  assert.equal(r.status, 200, `send: ${r.text.slice(0, 300)}`)
}
const pokes = async (target) => {
  const r = await invoke("RedoTarget", target, "pokes", [])
  assert.equal(r.status, 200, `pokes: ${r.text.slice(0, 300)}`)
  return JSON.parse(r.text).result.value.value
}
/** The index of the sender's trigger Start, its End's following it (Golem's REST oplog of an agent that has finished
 *  its invocation: polled until the End is there). */
const triggerStart = async (sender) => {
  for (let i = 0; i < 100; i++) {
    const r = await rest(`${agentPath("RedoSender", sender)}/oplog?from=0&count=200`)
    if (r.status === 200) {
      const entries = items(JSON.parse(r.text).entries)
      const start = entries.find((e) => e.entry.functionName === "golem::rpc::wasm-rpc::invoke")
      if (start !== undefined && entries.some((e) => e.oplogIndex > start.oplogIndex && e.entry.type === "AgentInvocationFinished")) return start.oplogIndex
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`no trigger Start in ${sender}'s oplog`)
}
// (a revert of an idle agent only records it; the agent's next invocation replays it, so makes the trigger again
// first: `ping` is that invocation, answered once the redo has been made)
const revert = (sender, index) => rest(`${agentPath("RedoSender", sender)}/revert`, { method: "POST", body: JSON.stringify({ type: "RevertToOplogIndex", lastOplogIndex: index }) })
const ping = (sender) => invoke("RedoSender", sender, "ping", []).catch((e) => ({ status: 0, text: String(e) }))
const up = () => fetch(`${api}/v1/components/${cid}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) }).then((r) => r.status, (e) => `down: ${e}`)
const started = Date.now()

if (variant === "sanity") {
  for (const v of ["same", "new"]) {
    const target = `sanity-${v}-${started}`, sender = `${target}-s`
    await send(sender, target)
    assert.equal(await pokes(target), 1)
    const at = await triggerStart(sender)
    const r = await revert(sender, v === "same" ? at : at - 1)
    assert.equal(r.status, 200, `revert: ${r.text.slice(0, 300)}`)
    const p = await ping(sender)
    assert.equal(p.status, 200, `ping: ${p.text.slice(0, 300)}`)
    // (the redo made: the sender's invocation finished again after the revert)
    let n, again = false
    for (let i = 0; i < 100 && !again; i++) {
      const o = items(JSON.parse((await rest(`${agentPath("RedoSender", sender)}/oplog?from=${at}&count=200`)).text).entries)
      const rev = o.find((e) => e.entry.type === "Revert")
      again = rev !== undefined && o.some((e) => e.oplogIndex > rev.oplogIndex && e.entry.type === "AgentInvocationFinished" && methodOf(e) === "send")
      if (i === 99) console.log(`${v}: entries after the Start: ${JSON.stringify(o.map((e) => [e.oplogIndex, e.entry.type ?? e.entry.functionName]))}`)
      if (!again) await new Promise((r) => setTimeout(r, 100))
    }
    assert.ok(again, `${v}: the sender did not run its invocation again after the revert`)
    // (the redo's delivery, or its refusal, has happened once the sender's trigger returned: F3)
    n = await pokes(target)
    console.log(`rpc-redo sanity ${v}: Start at ${at}, the target's pokes after the redo: ${n}`)
    assert.equal(n, v === "same" ? 1 : 2, `${v}: the target's pokes`)
  }
  console.log("ok rpc-redo-sanity")
  process.exit(0)
}

if (variant === "m1" || variant === "m1-fork") {
  const rounds = Number(roundsArg ?? 200), pairs = Number(sendersArg ?? 10), fork = variant === "m1-fork"
  const tally = {}
  const count = (what) => { tally[what] = (tally[what] ?? 0) + 1 }
  const sendDelete = (sender, target, mode) => rest("agents/invoke-agent", { method: "POST", body: JSON.stringify({
    appName: "shemgolem", envName: env.name, agentTypeName: "RedoSender", mode, methodName: "sendDelete", parameters: named(sender),
    methodParameters: { kind: "record", value: { fields: [{ kind: "string", value: target }, { kind: "bool", value: fork }, { kind: "bool", value: true }] } } }) }).catch((e) => ({ status: 0, text: String(e) }))
  /** The sender's trigger Start, once its End is stored too (the sender then waits on its gate). */
  const startStored = async (sender) => {
    for (let i = 0; i < 100; i++) {
      const r = await rest(`${agentPath("RedoSender", sender)}/oplog?from=0&count=200`)
      if (r.status === 200) {
        const es = items(JSON.parse(r.text).entries)
        const start = es.find((e) => e.entry.functionName === "golem::rpc::wasm-rpc::invoke")
        if (start !== undefined && es.some((e) => e.oplogIndex > start.oplogIndex)) return start.oplogIndex
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error(`${sender}: no stored trigger Start within 5 s`)
  }
  const down = async (round, what) => {
    const alive = await up()
    if (alive === 200) return false
    console.log(`not ok - rpc-redo-${variant}: round ${round}, ${what}: the server is down (${alive}); ${JSON.stringify(tally)}`)
    return true
  }
  for (let round = 0; round < rounds; round++) {
    const ps = Array.from({ length: pairs }, (_, j) => ({ sender: `${variant}-${started}-${round}-s${j}`, target: `${variant}-${started}-${round}-t${j}` }))
    // (each target made and resident first: a deletion closes a live state actor, G32's window)
    for (const p of ps) count(`made ${(await invoke("RedoTarget", p.target, "pokes", [])).status}`)
    // (each sender sends, and waits on its gate before its DELETE; reverted to its trigger's Start while it waits, and
    // its gate opened, it is replayed: the trigger made again, live, with the key the target has, then the DELETE, at
    // once (m1), or beside it (m1-fork))
    for (const r of await Promise.all(ps.map((p) => sendDelete(p.sender, p.target, "schedule")))) count(`sendDelete ${r.status}`)
    const starts = await Promise.all(ps.map((p) => startStored(p.sender)))
    const reverted = await Promise.all(ps.map((p, j) => revert(p.sender, starts[j])))
    for (const r of reverted) count(`revert ${r.status}`)
    for (const p of ps) count(`gate ${(await invoke("RedoGate", p.sender, "open", [])).status}`)
    // (ping queues behind the replayed sendDelete: answered once it has ended)
    const pinged = await Promise.all(ps.map((p) => ping(p.sender)))
    for (const r of pinged) count(`ping ${r.status}`)
    if (await down(round, "the redos and their deletes")) process.exit(2)
    for (const [j, p] of ps.entries()) {
      const m = await rest(agentPath("RedoTarget", p.target))
      const replays = items(JSON.parse((await rest(`${agentPath("RedoSender", p.sender)}/oplog?from=${starts[j]}&count=200`)).text).entries)
      const reran = replays.some((e) => e.entry.type === "Revert") && replays.filter((e) => e.entry.type === "AgentInvocationFinished" && methodOf(e) === "sendDelete").length >= 1
      count(`target after ${m.status}`)
      if (!fork && (pinged[j].status !== 200 || !reran || m.status !== 404)) {
        console.log(`not ok - rpc-redo-m1: round ${round}: ${p.sender}: ping ${pinged[j].status} ${pinged[j].text.slice(0, 200)}, replayed sendDelete ${reran}, its target ${m.status} after its DELETE`)
        process.exit(1)
      }
    }
  }
  console.log(`ok - rpc-redo-${variant}: ${rounds} rounds of ${pairs} pairs, the server up; ${JSON.stringify(tally)}`)
  process.exit(0)
}

const rounds = Number(roundsArg ?? 300), senders = Number(sendersArg ?? 10)
const tally = {}
const count = (what) => { tally[what] = (tally[what] ?? 0) + 1 }
for (let round = 0; round < rounds; round++) {
  const target = `${variant}-${started}-${round}`
  const ss = Array.from({ length: senders }, (_, j) => `${target}-s${j}`)
  for (const s of ss) await send(s, target)
  const starts = await Promise.all(ss.map(triggerStart))
  const offset = Math.round(-30 + Math.random() * 80)
  // (all senders reverted, then all woken at once: their redos reach the target together)
  for (const [j, s] of ss.entries()) count(`revert ${(await revert(s, variant === "same" ? starts[j] : starts[j] - 1)).status}`)
  const reverts = () => Promise.all(ss.map(ping))
  const del = () => rest(agentPath("RedoTarget", target), { method: "DELETE" }).catch((e) => ({ status: 0, text: String(e) }))
  const wait = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)))
  const [rs, d] = await Promise.all([wait(Math.max(0, -offset)).then(reverts), wait(Math.max(0, offset)).then(del)])
  for (const r of rs) count(`ping ${r.status}`)
  count(`delete ${d.status}`)
  const alive = await up()
  if (alive !== 200) {
    console.log(`rpc-redo ${variant}: round ${round} (delete at ${offset} ms of the wakes): the server is down (${alive}); ${JSON.stringify(tally)}`)
    process.exit(2)
  }
  // (a target made again by a redo that came after the deletion: deleted, so rounds stay apart)
  await del()
}
console.log(`ok rpc-redo-${variant}: ${rounds} rounds of ${senders} senders, the server up; ${JSON.stringify(tally)}`)
