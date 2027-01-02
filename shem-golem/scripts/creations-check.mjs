// scripts/creations.mjs's laws (ticket 467), offline, on records in Golem 1.6.5's own format:
//   - read: a router's creation is its `create_worker` record's interval (its end less `duration_ms`), with its
//     request's `uri` and agent; an instance's is "Creating the worker instance" to "Starting prepare_instance";
//   - own-net: a wait's bound is net of the time its own creations were under way, and of nothing more;
//   - own-stall-amid-others: creations of other requests and agents under way the whole wait do not lengthen it: the
//     check's own path stalled among them fails at its bound;
//   - never-shows: a wait whose own creation never appears in the log is over at its bound, not after;
//   - union: two own creations at once count once;
//   - named: an agent the check names by id counts, one it does not name does not;
//   - signal: `ownSignal` over a log with none of the request's creations aborts, and not before its bound;
//   - said: `sayOwnCreations` says each of the check's own creations answered, and none of another request's;
//   - answer-progress (ticket 566): `answerOwn` takes an answer that comes after its bound while its own agents log
//     all along, and says none came once they stop, not before its bound.
// signal-progress and answer-progress feed their own records from a 100 ms interval, which under load fires late and
// skips, so each is judged by its feed's progress, not by the wall (tickets 607 and 618, decision 1416): its answer
// comes, and its feed stops, once the feed has written records spanning 1.2 s; a cut that came under the bound after the
// feed's last record fails at once; one that came later was right, the feed having stalled, and the sample goes on from
// the feed's next record, waiting on the feed with no count (a feed that never writes again is stopped as hung by the
// silence guard, the line said before the wait naming it).
// Mutants (--mutants), each must fail: count-all (every creation counted as own), no-net (the bound never net),
// since-last (the wait runs while any creation is answered, from the last one's end), sum-not-union (overlapping
// creations summed), never-shows-waits (a wait with no own creation never over), say-any (every creation said), answer-fixed (`answerOwn` a
// fixed race with its bound, as DR-10's wait was before ticket 566), signal-short (`ownSignal` aborting a third of its
// bound after its own records stop, ticket 607), signal-blind (`ownSignal` blind to its own records, so it aborts at
// its bound while they still come: signal-progress's early branch, ticket 618), judged-unread (`ownDeadline` judging
// without reading what its feed wrote since it began, ticket 618).
//   node scripts/creations-check.mjs [--mutants]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { forEachRecordOf } from "./golem-log.mjs"

const SRC = readFileSync(new URL("./creations.mjs", import.meta.url), "utf8")
const GOLEM_LOG = new URL("./golem-log.mjs", import.meta.url).href

const T0 = Date.parse("2027-01-01T07:32:43.000Z")
const at = (ms) => new Date(T0 + ms).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z")
const router = (endMs, duration, uri, agent) => [
  `  ${at(endMs)}  INFO golem_worker_service::service::worker::routing_logic: Call to executor succeeded, duration_ms: ${duration}, pod: "Some(Pod { ip: 127.0.0.1, port: 60130 })", op: "create_worker"`,
  "    at golem-worker-service/src/service/worker/routing_logic.rs:592",
  '    in golem_worker_service::service::worker::routing_logic::call_on_executor_retry with executor_kind: "AgentId", attempt: 1',
  `    in golem_worker_service::custom_api::http_session::http_invocation_session with agent: Some(AgentId { component_id: Some(ComponentId { value: Some(Uuid { high_bits: 1, low_bits: 2 }) }), name: "${agent}" }), idempotency_key: "k"`,
  "    in golem_worker_service::custom_api::request_handler::handle_route with domain: shem.localhost:60127, method: POST, route: shem",
  `    in golem_worker_service::custom_api::poem_endpoint::HTTP execute with api: "execute", api_type: "http", otel.kind: "server", method: POST, uri: ${uri}`,
]
const C = "01a2d02a-3453-7fa0-bf33-729bceb7376b"
const instance = (fromMs, toMs, agent) => [
  `  ${at(fromMs)} DEBUG golem_worker_executor::worker::invocation_loop::startup: Creating the worker instance`,
  `    in golem_worker_executor::worker::invocation_loop::startup::create_instance with agent_id: ${C}/${agent}, agent_type: X`,
  `  ${at(toMs)} DEBUG golem_worker_executor::durable_host::recovery: Starting prepare_instance`,
  `    in golem_worker_executor::worker::invocation_loop::startup::create_instance with agent_id: ${C}/${agent}, agent_type: X`,
]

/** A feed of a check's own records, `write(now)` every `every` ms (ticket 618): `last()`, its latest write's time (its
 *  start before any); `before(at)`, its last write at or before `at`; `next()`, its next write; `reach(t)`, its first
 *  write at or after `t`; `stop()`. Judged by these, a check waits on what its feed wrote, not on the wall. */
const feedOf = (write, every) => {
  const writes = [Date.now()], waiters = []
  const timer = setInterval(() => { const now = Date.now(); write(now); writes.push(now); for (const w of waiters.splice(0)) w(now) }, every)
  const next = () => new Promise((r) => waiters.push(r))
  const reach = async (t) => { while (writes.at(-1) < t) await next() }
  return { last: () => writes.at(-1), before: (at) => writes.filter((w) => w <= at).at(-1) ?? writes[0], next, reach, stop: () => clearInterval(timer) }
}
const check = async (src) => {
  const dir = mkdtempSync(join(tmpdir(), "creations-"))
  let m
  try {
    const file = join(dir, "creations.mjs")
    writeFileSync(file, src.replace('"./golem-log.mjs"', JSON.stringify(GOLEM_LOG)))
    m = await import(pathToFileURL(file).href)
  } finally { rmSync(dir, { recursive: true, force: true }) }
  const out = []
  const OWN_URI = "/shem/hbnote/arg%3A%7B%22name%22%3A%22dr8-1%22%7D/get"
  const own = { uris: [OWN_URI] }
  // read
  {
    const r = m.creationReader()
    forEachRecordOf([...router(2100, 2000, OWN_URI, "ShemHttp()[7f57]"), ...instance(300, 1800, 'ShemHbnote("arg:{\\"name\\":\\"dr8-1\\"}")')].join("\n"), r.see)
    const [a, b] = r.creations
    if (r.creations.length !== 2 || a.uri !== OWN_URI || a.agent !== "ShemHttp()[7f57]" || a.to - a.from !== 2000 || a.to !== T0 + 2100)
      out.push(`read: the router's creation read as ${JSON.stringify(a)}`)
    if (b === undefined || b.agent !== 'ShemHbnote("arg:{\\"name\\":\\"dr8-1\\"}")' || b.from !== T0 + 300 || b.to !== T0 + 1800)
      out.push(`read: the instance's creation read as ${JSON.stringify(b)}`)
  }
  const span = (from, to, uri, agent = "ShemHttp()[x]") => ({ agent, uri, from: T0 + from, to: T0 + to })
  // own-net
  {
    const cs = [span(100, 2100, OWN_URI)]
    if (m.overAt(cs, own, 1000, T0, T0 + 2900)) out.push("own-net: over at 2,900 ms, though 2,000 ms of its 1,000 ms bound's wait were its own creation's")
    if (!m.overAt(cs, own, 1000, T0, T0 + 3100)) out.push("own-net: not over at 3,100 ms, past its bound net of its creation")
  }
  // own-stall-amid-others
  {
    const cs = [span(-500, 800, "/shem/fn/stamp"), span(700, 1600, "/shem/later/arg%3A/plan"), span(1500, 3000, "/shem/fn/stamp", "ShemCall(\"x\")"), span(0, 2500, undefined, "ShemWaker(\"w\")")]
    if (!m.overAt(cs, own, 1000, T0, T0 + 1050)) out.push("own-stall-amid-others: not over at 1,050 ms of a 1,000 ms bound, other requests' creations under way the whole time")
  }
  // never-shows
  {
    if (!m.overAt([], own, 1000, T0, T0 + 1001)) out.push("never-shows: not over at 1,001 ms of a 1,000 ms bound with no creation of its own")
    if (m.overAt([], own, 1000, T0, T0 + 999)) out.push("never-shows: over at 999 ms, before its bound")
  }
  // union
  {
    const ms = m.creatingIn([span(0, 1000, OWN_URI), span(500, 1500, OWN_URI), span(2000, 2100, OWN_URI)], own, T0, T0 + 5000)
    if (ms !== 1600) out.push(`union: ${ms} ms for creations under way 0 to 1,500 and 2,000 to 2,100 ms, not 1,600`)
    const clipped = m.creatingIn([span(-1000, 400, OWN_URI)], own, T0, T0 + 5000)
    if (clipped !== 400) out.push(`union: ${clipped} ms for a creation begun before the wait and ended 400 ms into it, not 400`)
  }
  // named
  {
    const named = { uris: [OWN_URI], agents: /^ShemHbnote\("arg:\{\\"name\\":\\"dr8-1\\"\}"\)$/ }
    const cs = [span(0, 700, undefined, 'ShemHbnote("arg:{\\"name\\":\\"dr8-1\\"}")'), span(0, 900, undefined, 'ShemHbnote("arg:{\\"name\\":\\"dr9-1\\"}")')]
    const ms = m.creatingIn(cs, named, T0, T0 + 5000)
    if (ms !== 700) out.push(`named: ${ms} ms, not the 700 ms of the one agent named`)
  }
  // progress-own (ticket 496): the own request's records count, by its path, then by the router they name, whose own
  // executor records carry its id and no path; another request's and another agent's never do
  {
    const w = m.progressOf(own)
    forEachRecordOf([...router(100, 50, "/shem/other", "ShemHttp()[o]"), ...instance(200, 300, "ShemHttp()[o]")].join("\n"), w.see)
    if (w.n !== 0) out.push(`progress-own: ${w.n} records of another request and its router counted as own`)
    forEachRecordOf(router(400, 50, OWN_URI, "ShemHttp()[m]").join("\n"), w.see)
    if (w.n !== 1 || w.last !== T0 + 400) out.push(`progress-own: the own request's record read as ${w.n} own, the last at ${w.last - T0} ms, not 1 at 400 ms`)
    forEachRecordOf(instance(900, 1500, "ShemHttp()[m]").join("\n"), w.see)
    if (w.n !== 3 || w.last !== T0 + 1500) out.push(`progress-own: its router's own records (no path, its id) read as ${w.n} own, the last at ${w.last - T0} ms, not 3 at 1,500 ms`)
    const named = m.progressOf({ uris: [], agents: /^ShemHbnote\("n"\)$/ })
    forEachRecordOf([...instance(100, 200, 'ShemHbnote("n")'), ...instance(300, 400, 'ShemHbnote("x")')].join("\n"), named.see)
    if (named.n !== 2 || named.last !== T0 + 200) out.push(`progress-own: a named agent's records read as ${named.n}, the last at ${named.last - T0} ms, not 2 at 200 ms`)
  }
  // since-last: the bound runs from the last own record
  {
    if (m.stalledAt(1000, T0, T0 + 5000, T0 + 5900)) out.push("since-last: stalled 900 ms after its last own record, with a 1,000 ms bound")
    if (!m.stalledAt(1000, T0, T0 + 5000, T0 + 6100)) out.push("since-last: not stalled 1,100 ms after its last own record, with a 1,000 ms bound")
  }
  // own-stall-amid-others: others' records all along do not move it
  {
    const w = m.progressOf(own)
    forEachRecordOf(Array.from({ length: 20 }, (_, k) => router(k * 100, 20, "/shem/fn/stamp", `ShemHttp()[s${k}]`)).flat().join("\n"), w.see)
    if (!m.stalledAt(1000, T0, w.last, T0 + 1050)) out.push("own-stall-amid-others: not stalled at 1,050 ms of a 1,000 ms bound, others' records logged every 100 ms")
  }
  // never-shows (progress): no own record at all: stalled at its bound, not before
  {
    const w = m.progressOf(own)
    if (!m.stalledAt(1000, T0, w.last, T0 + 1001)) out.push("never-shows: not stalled at 1,001 ms of a 1,000 ms bound with no record of its own")
    if (m.stalledAt(1000, T0, w.last, T0 + 999)) out.push("never-shows: stalled at 999 ms, before its bound")
  }
  // signal
  {
    const dir = mkdtempSync(join(tmpdir(), "creations-log-"))
    const log = join(dir, "server.log")
    writeFileSync(log, router(0, 50, "/shem/other", "ShemHttp()[o]").join("\n") + "\n")
    const saved = process.env.SHEM_GOLEM_SERVER_LOG
    process.env.SHEM_GOLEM_SERVER_LOG = log
    try {
      const dir2 = mkdtempSync(join(tmpdir(), "creations-"))
      const file = join(dir2, "creations.mjs")
      writeFileSync(file, src.replace('"./golem-log.mjs"', JSON.stringify(GOLEM_LOG)))
      const fresh = await import(`${pathToFileURL(file).href}?signal`)
      rmSync(dir2, { recursive: true, force: true })
      const t = Date.now()
      const signal = fresh.ownSignal(300, own)
      // (others' creations logged meanwhile must not hold it)
      const more = setInterval(() => writeFileSync(log, router(Date.now() - T0, 200, "/shem/other", "ShemHttp()[o]").join("\n") + "\n", { flag: "a" }), 50)
      // (HANG: not a bound on the signal's lateness, which load moves, but the check's own end: a signal that has not
      // aborted by then never will, as with never-shows-waits, and the check says so rather than hang)
      const HANG = 30_000
      let hang
      const aborted = await Promise.race([
        new Promise((r) => signal.addEventListener("abort", () => r(true), { once: true })),
        new Promise((r) => { hang = setTimeout(() => r(false), HANG) }),
      ])
      clearTimeout(hang)
      clearInterval(more)
      const ms = Date.now() - t
      // (said: `sayOwnCreations` says a creation of the check's own, and not one of another request's)
      const lines = [], log0 = console.log
      console.log = (l) => lines.push(String(l))
      const stop = fresh.sayOwnCreations("c", own, 50)
      try {
        writeFileSync(log, router(Date.now() - T0, 100, "/shem/other", "ShemHttp()[o]").join("\n") + "\n", { flag: "a" })
        await new Promise((r) => setTimeout(r, 300))
        const others = lines.length
        writeFileSync(log, [...router(Date.now() - T0, 120, OWN_URI, "ShemHttp()[m]"), ...router(Date.now() - T0, 5, "/shem/next", "ShemHttp()[n]")].join("\n") + "\n", { flag: "a" })
        // (its line waited for with no count, ticket 627: one that never comes is stopped as hung, named here)
        if (lines.length === others) log0("# creations: said: waiting for sayOwnCreations's line of its own creation")
        while (lines.length === others) await new Promise((r) => setTimeout(r, 100))
        console.log = log0
        if (others !== 0) out.push(`said: another request's creation said as the check's own: ${lines[0]}`)
        else if (lines.length !== 1 || !/^# c: 1 creation\(s\) of its own agents answered, the last in 120 ms$/.test(lines[0])) out.push(`said: ${JSON.stringify(lines)}, not its one own creation`)
      } finally { console.log = log0; stop() }
      // (signal-progress: the request's own records logged every 100 ms for 1.2 s hold a 300 ms signal all along; once
      // they stop, it aborts)
      {
        // (judged from the last record written, not from 1.2 s: under load the 100 ms interval fires late and skips, so
        // the last record can come well before 1.2 s, ticket 607)
        // (an abort within the 1.2 s judged the same way, from the feed's last record before it: one under 300 ms after
        // it fails at once; one later was right, the feed stalled, and the sample goes on from its next record, ticket 618)
        const feed = feedOf((now) => writeFileSync(log, instance(now - T0, now - T0 + 1, "ShemHttp()[m]").join("\n") + "\n" + router(now - T0, 5, OWN_URI, "ShemHttp()[m]").join("\n") + "\n", { flag: "a" }), 100)
        let p, t1, abortAt
        try {
          for (;;) {
            t1 = feed.last(); abortAt = undefined
            const q = fresh.ownSignal(300, own)
            const aborted = new Promise((r) => q.addEventListener("abort", () => { abortAt = Date.now(); r() }, { once: true }))
            await Promise.race([feed.reach(t1 + 1_200), aborted])
            if (!q.aborted) { p = q; p.aborted$ = aborted; break }
            const gap = abortAt - feed.before(abortAt)
            if (gap < 300) { out.push(`signal-progress: aborted ${abortAt - t1} ms in, ${gap} ms after its last own record, while they still came (${q.reason?.message})`); break }
            console.log(`# creations: signal-progress: aborted ${abortAt - t1} ms in, ${gap} ms after its feed's last record, rightly (its feed stalled); waiting for its feed's next record to go on`)
            await feed.next()
          }
        } finally { feed.stop() }
        if (p !== undefined) {
          const stoppedAt = feed.last()
          let hang2
          const later = await Promise.race([p.aborted$.then(() => true), new Promise((r) => { hang2 = setTimeout(() => r(false), HANG) })])
          clearTimeout(hang2)
          if (!later) out.push(`signal-progress: not aborted ${HANG / 1000} s after its own records stopped`)
          else if (abortAt - stoppedAt < 300) out.push(`signal-progress: aborted ${abortAt - t1} ms in, ${abortAt - stoppedAt} ms after its last own record (${stoppedAt - t1} ms in), under 300 ms`)
        }
      }
      // (answer-progress, ticket 566: an answer 1.2 s in, its own agents logging every 100 ms meanwhile, is taken with a
      // 300 ms bound; with none of their records, none came, at the bound and not before)
      // (its answer comes once its feed has written records spanning 1.2 s from the wait's start, not at a wall 1.2 s; a
      // cut under 300 ms after the feed's last record fails at once; one later was right, the feed stalled, and the
      // sample goes on from its next record, ticket 618)
      {
        const feed = feedOf((now) => writeFileSync(log, instance(now - T0, now - T0 + 1, "ShemHttp()[m]").join("\n") + "\n" + router(now - T0, 5, OWN_URI, "ShemHttp()[m]").join("\n") + "\n", { flag: "a" }), 100)
        try {
          for (;;) {
            const t3 = feed.last()
            const late = await fresh.answerOwn(feed.reach(t3 + 1_200).then(() => ({ status: 200, text: "late" })), 300, own)
            if (late.status === 200) break
            const endAt = Date.now(), gap = endAt - feed.before(endAt)
            if (gap < 300) { out.push(`answer-progress: an answer 1.2 s in, not taken: cut ${endAt - t3} ms in, ${gap} ms after its own agents' last record, while they still came: ${late.text}`); break }
            console.log(`# creations: answer-progress: cut ${endAt - t3} ms in, ${gap} ms after its feed's last record, rightly (its feed stalled); waiting for its feed's next record to go on`)
            await feed.next()
          }
        } finally { feed.stop() }
        const t2 = Date.now()
        let hang3
        const none = await Promise.race([fresh.answerOwn(new Promise(() => {}), 300, own), new Promise((r) => { hang3 = setTimeout(() => r(undefined), HANG) })])
        clearTimeout(hang3)
        if (none === undefined) out.push(`answer-progress: no answer said ${HANG / 1000} s on, its own agents silent, with a 300 ms bound`)
        else if (Date.now() - t2 < 300) out.push(`answer-progress: none said ${Date.now() - t2} ms in, before its 300 ms bound`)
        else if (!/no answer within 300 ms of the last progress/.test(none.text)) out.push(`answer-progress: said ${none.text}`)
      }
      if (!aborted) out.push(`signal: not aborted ${HANG / 1000} s on, with a 300 ms bound and none of its own creations logged`)
      else if (ms < 300) out.push(`signal: aborted after ${ms} ms, before its 300 ms bound`)
      else if (!/no answer within 300 ms/.test(String(signal.reason?.message))) out.push(`signal: aborted with ${signal.reason}`)
    } finally {
      if (saved === undefined) delete process.env.SHEM_GOLEM_SERVER_LOG; else process.env.SHEM_GOLEM_SERVER_LOG = saved
      rmSync(dir, { recursive: true, force: true })
    }
  }
  return out
}

const MUTANTS = {
  "count-all": ["export const isOwn = (c, own) =>\n", "export const isOwn = (c, own) => true ||\n"],
  "no-net": ["export const overAt = (creations, own, bound, start, now) => now - start > bound + creatingIn(creations, own, start, now)",
    "export const overAt = (creations, own, bound, start, now) => now - start > bound"],
  "since-last": ["export const overAt = (creations, own, bound, start, now) => now - start > bound + creatingIn(creations, own, start, now)",
    "export const overAt = (creations, own, bound, start, now) => now - Math.max(start, ...creations.map((c) => c.to)) > bound"],
  "sum-not-union": ["    if (b <= end) continue\n    ms += b - Math.max(a, end)\n    end = b\n", "    ms += b - a\n"],
  "say-any": ["    const mine = f.creations.filter((c) => c.to >= start && isOwn(c, own))", "    const mine = f.creations.filter((c) => c.to >= start)"],
  "never-shows-waits": ["export const overAt = (creations, own, bound, start, now) => now - start",
    "export const overAt = (creations, own, bound, start, now) => creations.some((c) => isOwn(c, own)) && now - start"],
  // (ticket 496's, on progress)
  "progress-count-all": ["  return byUri || (agent", "  return true || byUri || (agent"],
  "progress-since-start": ["export const stalledAt = (bound, start, last, now) => now - Math.max(start, last) > bound",
    "export const stalledAt = (bound, start, last, now) => now - start > bound"],
  "progress-never-shows-waits": ["export const stalledAt = (bound, start, last, now) => now - Math.max(start, last) > bound",
    "export const stalledAt = (bound, start, last, now) => last !== -Infinity && now - Math.max(start, last) > bound"],
  "routers-unlearned": ["  if (byUri && agent !== undefined) routers.add(agent)\n", ""],
  // (ticket 607's: a signal that aborts a third of its bound after its own records stop)
  "signal-short": ["  const cancel = ownDeadline(bound, own, (said) =>\n    c.abort(", "  const cancel = ownDeadline(bound / 3, own, (said) =>\n    c.abort("],
  // (ticket 618's: `ownSignal` blind to its own records, so it aborts at its bound while they still come)
  "signal-blind": ["  const cancel = ownDeadline(bound, own, (said) =>\n    c.abort(", "  const cancel = ownDeadline(bound, { uris: [] }, (said) =>\n    c.abort("],
  // (ticket 618's: `ownDeadline` judging without reading what its feed wrote since it began)
  "judged-unread": ["  const timer = setInterval(() => {\n    f.poll()\n    const now = Date.now()\n    if (!stalledAt(", "  const timer = setInterval(() => {\n    const now = Date.now()\n    if (!stalledAt("],
  // (ticket 566's: the wait as DR-10's was, a fixed race with its bound)
  "answer-fixed": ["  const cancel = ownDeadline(bound, own, (said) => resolve({ status: 0, text: `no answer within ${bound} ms of the last progress of its own agents (${said})` }))",
    "  const t = setTimeout(() => resolve({ status: 0, text: `no answer within ${bound} ms` }), bound), cancel = () => clearTimeout(t)"],
}

const plain = await check(SRC)
if (plain.length > 0) { console.log(`not ok - creations: ${plain.join("; ")}`); process.exit(1) }
console.log("ok - creations: a bound net of its own creations only, and a wait judged by its own progress (read, own-net, own-stall-amid-others, never-shows, union, named, progress-own, since-last, signal, signal-progress, said, answer-progress)")
if (process.argv.includes("--mutants")) {
  let bad = 0
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    if (!SRC.includes(from)) { console.log(`not ok - creations mutant ${name}: its edit no longer applies`); bad++; continue }
    const got = await check(SRC.replace(from, to))
    if (got.length === 0) { console.log(`not ok - creations mutant ${name}: not caught`); bad++ }
    else console.log(`ok - creations mutant ${name} caught: ${got[0].slice(0, 200)}`)
  }
  if (bad > 0) process.exit(1)
}
