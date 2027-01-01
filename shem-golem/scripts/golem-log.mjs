// Golem's server log, read as records: npm test and npm run properties run their throwaway server at DEBUG (`-vvv`,
// scripts/golem-server.mjs), where each record is a line `<time> <LEVEL> <target>: <message>`, an `at <source>` line,
// and one `in <span> with <fields>` line per span it was logged in, innermost first. Every record logged while Golem
// works for an agent carries that agent in a span's fields (`agent_id: <component>/<name>` in the executor's spans,
// `agent: Some(AgentId { ..., name: "<name>" })` in the worker service's, `uri: <path>` in an HTTP request's): so the
// records of one agent, or of one HTTP request, are Golem's own account of what it did for it, and when.
import { closeSync, openSync, readSync, statSync } from "node:fs"

const HEAD = /^\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.(\d+)Z)\s+([A-Z]+)\s+([\w:]+): (.*)$/
const SPAN = /^\s*in \S/
/** A log time as ms since the epoch, to the microsecond. */
export const timeOf = (s, frac) => Date.parse(s) + Number(frac.slice(3, 6).padEnd(3, "0")) / 1000

/** A reader of log lines into records, each to `each({ t, level, target, msg, spans })` (`spans`: the `in` lines'
 *  text, innermost first): `line(l)` for each line in order, then `end()`. */
export const recordReader = (each) => {
  let rec
  const end = () => { if (rec !== undefined) each(rec); rec = undefined }
  const line = (l) => {
    const clean = l.includes("\x1b") ? l.replace(/\x1b\[[0-9;]*m/g, "") : l
    const h = HEAD.exec(clean)
    if (h) { end(); rec = { t: timeOf(h[1], h[2]), level: h[3], target: h[4], msg: h[5], spans: [] }; return }
    if (rec === undefined) return
    const s = SPAN.exec(clean)
    if (s) rec.spans.push(clean.trim())
    else if (clean.trim() !== "" && !/^\s*at /.test(clean)) rec.msg += `\n${clean}`
  }
  return { line, end }
}

/** Each record of a log's `text` (an excerpt kept as evidence), in order, to `each` (`recordReader`). */
export const forEachRecordOf = (text, each) => {
  const { line, end } = recordReader(each)
  for (const l of text.split("\n")) line(l)
  end()
}

/** Each record of the log from byte `from` on, in order, to `each` (`recordReader`). Read in chunks: a test run's
 *  DEBUG log is gigabytes. */
export const forEachRecord = (path, from, each) => {
  const fd = openSync(path, "r")
  try {
    const size = statSync(path).size, CHUNK = 32 * 1024 * 1024
    const { line, end: flush } = recordReader(each)
    let pos = from, rest = ""
    while (pos < size) {
      const buffer = Buffer.alloc(Math.min(CHUNK, size - pos))
      const n = readSync(fd, buffer, 0, buffer.length, pos)
      if (n <= 0) break
      pos += n
      const text = rest + buffer.subarray(0, n).toString("utf8")
      const lines = text.split("\n")
      rest = lines.pop() ?? ""
      for (const l of lines) line(l)
    }
    if (rest !== "") line(rest)
    flush()
  } finally { closeSync(fd) }
}

/** The agent a record was logged for (its name, without the component), or undefined. */
export const agentOf = (rec) => {
  for (const s of [...rec.spans, rec.msg]) {
    // (an executor span's `agent_id`, `<component id>/<name>`: Display, bare, or Debug, quoted with `\"` inside)
    const e = /agent_id: ("[0-9a-f-]{36}\/(?:[^"\\]|\\.)*"|[0-9a-f-]{36}\/.*?)(?=, (?:agent_type|idempotency_key|otel\.kind|api_type|from|function|last_transferred_idx): |$)/.exec(s)
    if (e) { const id = e[1].startsWith("\"") ? e[1].slice(1, -1).replace(/\\(.)/g, "$1") : e[1]; return id.slice(37) }
    const w = /agent: Some\(AgentId \{.*?name: "((?:[^"\\]|\\.)*)" \}\)/.exec(s)
    if (w) return w[1].replace(/\\(.)/g, "$1")
  }
  return undefined
}
/** The HTTP request path a record was logged for (the worker service's `HTTP execute` span), or undefined. */
export const uriOf = (rec) => {
  for (const s of rec.spans) { const m = /HTTP execute with .*uri: (\S+)$/.exec(s); if (m) return m[1] }
  return undefined
}

/** A reader of the intervals Golem logged an agent as not running its code, by agent: `see(rec)` for each record in
 *  order, then `intervals` (a Map of agent to `{ from, to, why }`). Only records that name their agent count: waiting
 *  for room to run ("Re-acquiring concurrent-agent permit", in a span naming the agent, to the agent's next record,
 *  `permit`), and starting its instance (compiling its component included: "Creating the worker instance" to "Starting prepare_instance", or to its failure to start, `starting`: not its oplog's replay,
 *  which runs the agent's code, and which a resumed invocation continues live with no record of the switch). */
export const pauseReader = () => {
  const intervals = new Map(), waiting = new Map(), starting = new Map()
  const add = (agent, from, to, why) => { if (to > from) intervals.set(agent, [...(intervals.get(agent) ?? []), { from, to, why }]) }
  const see = (rec) => {
    const agent = agentOf(rec)
    if (agent === undefined) return
    const w = waiting.get(agent)
    if (w !== undefined) { add(agent, w, rec.t, "permit"); waiting.delete(agent) }
    if (rec.msg.startsWith("Re-acquiring concurrent-agent permit")) waiting.set(agent, rec.t)
    else if (rec.msg.startsWith("Creating the worker instance")) { if (!starting.has(agent)) starting.set(agent, rec.t) }
    else if (/^(Starting prepare_instance|Invocation queue loop started|Failed to start the worker|Stopping running worker)/.test(rec.msg)) {
      const s = starting.get(agent)
      if (s !== undefined) { add(agent, s, rec.t, "starting"); starting.delete(agent) }
    }
  }
  return { see, intervals }
}
