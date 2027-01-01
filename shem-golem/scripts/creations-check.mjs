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
//   - said: `sayOwnCreations` says each of the check's own creations answered, and none of another request's.
// Mutants (--mutants), each must fail: count-all (every creation counted as own), no-net (the bound never net),
// since-last (the wait runs while any creation is answered, from the last one's end), sum-not-union (overlapping
// creations summed), never-shows-waits (a wait with no own creation never over), say-any (every creation said).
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
        for (let i = 0; i < 100 && lines.length === others; i++) await new Promise((r) => setTimeout(r, 100))
        console.log = log0
        if (others !== 0) out.push(`said: another request's creation said as the check's own: ${lines[0]}`)
        else if (lines.length !== 1 || !/^# c: 1 creation\(s\) of its own agents answered, the last in 120 ms$/.test(lines[0])) out.push(`said: ${JSON.stringify(lines)}, not its one own creation`)
      } finally { console.log = log0; stop() }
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
}

const plain = await check(SRC)
if (plain.length > 0) { console.log(`not ok - creations: ${plain.join("; ")}`); process.exit(1) }
console.log("ok - creations: a bound net of its own creations only (read, own-net, own-stall-amid-others, never-shows, union, named, signal, said)")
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
