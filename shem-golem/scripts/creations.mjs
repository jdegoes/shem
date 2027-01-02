// A check's bound net of the time Golem spent creating the check's own agents (ticket 467, ticket 492, G78).
// Golem 1.6.5 creates agents slowly under load: 6 to 29 s each on a shared server, where a fresh one takes 30 to
// 80 ms, and every HTTP request makes one (its router, decision 414). A check's wall bound for an answer therefore
// fails on Golem's creation time, not on Shem's. Here a bound is judged net of that time, and only that time: the
// creations of the agents the check's own request made or waits on, named by the check (its request's path, whose
// router Golem creates; agents it names by their ids), read from Golem's own records in the server's log
// (SHEM_GOLEM_SERVER_LOG, at DEBUG: scripts/golem-server.mjs). Creations of any other agent do not count: on a shared
// server some creation is almost always under way, so counting them would make every bound vacuous.
// A creation is:
//   - a router's: the worker service's "Call to executor succeeded ... op: \"create_worker\"" record, logged at its end
//     with its `duration_ms`, in the `HTTP execute` span of its request (`uri: <path and query>`, as sent) and the
//     `http_invocation_session` span naming the agent;
//   - any agent's instance: "Creating the worker instance" to "Starting prepare_instance" (or "Failed to start the
//     worker"), records that name the agent (scripts/golem-log.mjs's `agentOf`).
// The time counted is the union of the own creations' intervals within the wait, so two at once count once.
// A bound with no own creation in the log is the bound unchanged: it is never longer than that, and a request that
// never shows its creation fails at its bound, as before. Without SHEM_GOLEM_SERVER_LOG every bound is unchanged.
// A wait (`ownDeadline`, `ownSignal`, `untilOwn`) is judged by its own agents' progress, which includes their creation
// (ticket 496, decision 1089): its bound runs from their last record in the log (`progressOf`, `stalledAt`, below).
// `creatingMs`, for a check that bounds a time it measured, stays net of the own creations only.
//   const r = await fetch(url, { ...init, signal: ownSignal(60_000, ownOf(url)) })
//   const v = await untilOwn("the note set", () => noteOf(name), 60_000, ownOf(url))
//   if (ms > FIRST_START + 20_000 + creatingMs(ownOf(url), t, t + ms)) ...
import { closeSync, openSync, readSync, statSync } from "node:fs"
import { agentOf, recordReader, uriOf } from "./golem-log.mjs"

/** A reader of creations from records in order: `see(rec)`, then `creations` (`{ agent, uri, from, to }`). */
export const creationReader = () => {
  const creations = [], starting = new Map()
  const see = (rec) => {
    if (rec.msg.startsWith("Call to executor succeeded") && rec.msg.includes('op: "create_worker"')) {
      const d = Number(/duration_ms: (\d+)/.exec(rec.msg)?.[1])
      if (Number.isFinite(d)) creations.push({ agent: agentOf(rec), uri: uriOf(rec), from: rec.t - d, to: rec.t })
      return
    }
    if (!rec.msg.startsWith("Creating the worker instance") && !/^(Starting prepare_instance|Failed to start the worker)/.test(rec.msg)) return
    const agent = agentOf(rec)
    if (agent === undefined) return
    if (rec.msg.startsWith("Creating the worker instance")) { if (!starting.has(agent)) starting.set(agent, rec.t); return }
    const s = starting.get(agent)
    if (s !== undefined) { creations.push({ agent, uri: undefined, from: s, to: rec.t }); starting.delete(agent) }
  }
  return { see, creations }
}

/** The check's own agents for a request to `url`: its router (the request's path and query, as sent), and the agents
 *  whose names match `agents` (a RegExp), if given. */
export const ownOf = (url, agents) => {
  const u = new URL(url)
  return { uris: [`${u.pathname}${u.search}`], agents }
}
/** Whether a creation is one of `own`'s (`{ uris, agents }`: `uris` each a path and query as sent, or a RegExp over
 *  them, for requests another program sends, such as the `shem` CLI's). */
export const isOwn = (c, own) =>
  (c.uri !== undefined && (own.uris ?? []).some((u) => typeof u === "string" ? u === c.uri : u.test(c.uri))) || (own.agents !== undefined && c.agent !== undefined && own.agents.test(c.agent))

/** The time within [from, to] in which at least one of `own`'s creations was under way: the union of their intervals,
 *  clipped to the window. */
export const creatingIn = (creations, own, from, to) => {
  const spans = creations.filter((c) => isOwn(c, own)).map((c) => [Math.max(from, c.from), Math.min(to, c.to)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])
  let ms = 0, end = -Infinity
  for (const [a, b] of spans) {
    if (b <= end) continue
    ms += b - Math.max(a, end)
    end = b
  }
  return ms
}
/** Whether a wait begun at `start` with `bound` is over at `now`: past its bound net of its own creations' time. */
export const overAt = (creations, own, bound, start, now) => now - start > bound + creatingIn(creations, own, start, now)

// Progress (ticket 496, decision 1089): a wait's bound runs from its own agents' last record in the server's log, not
// from its start. Any record of an own agent counts: a host call, an invoke, its kv database made, its creation. Own
// agents are 1081's: the request's router, by its path and query (the worker service's records in the request's
// `HTTP execute` span, `uriOf`), then by the agent those records name (`agentOf`: the router's own records, in the
// executor, carry its id, not the path); and the agents the check names by id (`own.agents`). A router moving a call
// along every 164 ms is progressing (G78's third observation); one silent for the bound has stalled, and fails. Other
// agents' records never count, and a wait with no own record fails at its bound, unchanged.
/** Whether `rec` is one of `own`'s, adding to `routers` the agents named in the own request's records. */
export const ownRecord = (rec, own, routers) => {
  const agent = agentOf(rec), uri = uriOf(rec)
  const byUri = uri !== undefined && (own.uris ?? []).some((u) => typeof u === "string" ? u === uri : u.test(uri))
  if (byUri && agent !== undefined) routers.add(agent)
  return byUri || (agent !== undefined && (routers.has(agent) || (own.agents !== undefined && own.agents.test(agent))))
}
/** A wait's own progress: `see(rec)` for each record from its start on; `last`, the time of its last own record
 *  (-Infinity before one), and `n`, how many. */
export const progressOf = (own) => {
  const routers = new Set(), w = { last: -Infinity, n: 0, see: (rec) => { if (ownRecord(rec, own, routers)) { w.last = Math.max(w.last, rec.t); w.n++ } } }
  return w
}
/** Whether a wait begun at `start` with `bound`, its own last record at `last`, has stalled at `now`: silent past its
 *  bound since the later of the two. */
export const stalledAt = (bound, start, last, now) => now - Math.max(start, last) > bound

// The server log, followed from where it stood when first asked (a test run's DEBUG log is gigabytes), one reader per
// process. `poll()` reads what the server has written since.
let follower
const follow = () => {
  if (follower !== undefined) return follower
  const path = process.env.SHEM_GOLEM_SERVER_LOG
  const reader = creationReader(), watching = new Set()
  let pos = 0, rest = "", lines
  try { pos = path === undefined ? 0 : statSync(path).size } catch { pos = 0 }
  if (path !== undefined) lines = recordReader((rec) => { reader.see(rec); for (const w of watching) w.see(rec) })
  const poll = () => {
    if (lines === undefined) return
    let size
    try { size = statSync(path).size } catch { return }
    if (size <= pos) return
    const fd = openSync(path, "r")
    try {
      while (pos < size) {
        const buffer = Buffer.alloc(Math.min(32 * 1024 * 1024, size - pos))
        const n = readSync(fd, buffer, 0, buffer.length, pos)
        if (n <= 0) break
        pos += n
        const all = (rest + buffer.subarray(0, n).toString("utf8")).split("\n")
        rest = all.pop() ?? ""
        for (const l of all) lines.line(l)
      }
    } finally { closeSync(fd) }
  }
  // (a record is whole once the next one begins: the last one read waits for it, as the server logs on)
  // (`watch(own)`: a wait's progress, fed every record read from now on, after what was written before is read, so
  // that none before the wait counts; `unwatch` when the wait ends)
  const watch = (own) => { poll(); const w = progressOf(own); watching.add(w); return w }
  follower = { poll, creations: reader.creations, logged: path !== undefined, watch, unwatch: (w) => watching.delete(w) }
  return follower
}
/** Starts following the server's log now, so creations from here on are seen (call it before a wait begins). */
export const followLog = () => { follow() }

/** The time `own`'s creations were under way within [from, to], from the server's log. */
export const creatingMs = (own, from, to) => { const f = follow(); f.poll(); return creatingIn(f.creations, own, from, to) }

const EVERY = 250
/** What a stalled wait's failure says of its own progress. */
const progressSaid = (w, now, logged) => !logged ? "no server log to read" : w.n === 0 ? "no record of its own agents in the server's log" : `${w.n} records of its own agents, the last ${now - w.last} ms before`
/** `over(said, logged)` called once `own`'s agents have logged nothing for `bound` ms (`stalledAt`), from now, with what
 *  their progress was; returns its cancel. Its timer is unref'd. */
export const ownDeadline = (bound, own, over) => {
  const f = follow(), start = Date.now(), w = f.watch(own)
  const timer = setInterval(() => {
    f.poll()
    const now = Date.now()
    if (!stalledAt(bound, start, w.last, now)) return
    clearInterval(timer)
    f.unwatch(w)
    over(progressSaid(w, now, f.logged), f.logged)
  }, EVERY)
  timer.unref?.()
  return () => { clearInterval(timer); f.unwatch(w) }
}
/** An AbortSignal that aborts at `ownDeadline(bound, own)`; its reason names both. */
export const ownSignal = (bound, own) => {
  const c = new AbortController()
  const cancel = ownDeadline(bound, own, (said) =>
    c.abort(Object.assign(new Error(`no answer within ${bound} ms of the last progress of the request's own agents (${said})`), { name: "TimeoutError" })))
  c.signal.addEventListener("abort", cancel, { once: true })
  return c.signal
}
/** `answer` (a promise of an answer), or `{ status: 0, text }` saying none came once `own`'s agents have logged
 *  nothing for `bound` ms (`ownDeadline`, decision 1089): a wait for an answer judged by the progress of the agents
 *  that make it, not by the wall (ticket 566: DR-10's waiter, replayed under load, answered 14 s after its resume,
 *  logging all along, past a fixed 5 s). */
export const answerOwn = (answer, bound, own) => new Promise((resolve) => {
  const cancel = ownDeadline(bound, own, (said) => resolve({ status: 0, text: `no answer within ${bound} ms of the last progress of its own agents (${said})` }))
  answer.then((a) => { cancel(); resolve(a) }, (e) => { cancel(); resolve({ status: 0, text: String(e) }) })
})
/** A line `# <check>: <n> creations of its own agents answered, the last in <ms> ms` each time Golem answers one more
 *  of `own`'s creations (polled every `every` ms), so that a check waiting on many of its own agents is told from a
 *  hung one by progress.mjs's deadline for silence: it stays silent, and is stopped as hung, only while none of its own
 *  creations is answered. Returns its stop. Its timer is unref'd. */
export const sayOwnCreations = (check, own, every = 5_000) => {
  const f = follow(), start = Date.now()
  let said = 0
  const timer = setInterval(() => {
    f.poll()
    const mine = f.creations.filter((c) => c.to >= start && isOwn(c, own))
    if (mine.length <= said) return
    said = mine.length
    const last = mine.at(-1)
    console.log(`# ${check}: ${said} creation(s) of its own agents answered, the last in ${Math.round(last.to - last.from)} ms`)
  }, every)
  timer.unref?.()
  return () => clearInterval(timer)
}
/** `f()` asked every `every` ms until it gives a value other than undefined, which is returned; failing once `own`'s
 *  agents have logged nothing for `bound` ms (`stalledAt`). */
export const untilOwn = async (what, f, bound, own, every = 250) => {
  const fl = follow(), start = Date.now(), w = fl.watch(own)
  try {
    for (;;) {
      const v = await f()
      if (v !== undefined) return v
      fl.poll()
      const now = Date.now()
      if (stalledAt(bound, start, w.last, now)) throw new Error(`${what}: not within ${bound / 1000} s of the last progress of its own agents (${progressSaid(w, now, fl.logged)})`)
      await new Promise((r) => setTimeout(r, every))
    }
  } finally { fl.unwatch(w) }
}
