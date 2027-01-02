/**
 * An actor's history from Golem's oplog (ticket 69), Node-free (Golem's router bundles it): the oplog's entries as
 * `golem agent oplog --format json` prints them (`OplogDocument`), or as Golem's host oplog API gives them
 * (`oplogDocumentOfHost`, its WIT entries turned into the same shape), mapped to Shem's turns (`historyOfOplog`).
 * `shem history --golem` reads the first; Golem's router, for `GET /<actor>/<key>/history`, the second.
 */
import { Exit, Schema } from "effect"
import { eventOfLog, keptCall, unreadCall, type HistoryTurn, type HistoryWire, type ListedCall } from "./inspection.js"

/** One document `golem agent oplog --format json` prints per entry (`$type` `agent.oplog`): its index and its entry
 *  (`{"type":"Omitted","entryType","timestamp","size"}` for one whose body Golem left out). */
export interface OplogDocument { readonly index: number; readonly entry: Record<string, any> }

/** The JSON documents a text holds, one after another (whatever separates them; text outside a document skipped). */
export const jsonDocuments = (text: string): Array<unknown> => {
  const docs: Array<unknown> = []
  let i = 0
  while (i < text.length) {
    const start = text.indexOf("{", i)
    if (start < 0) break
    let depth = 0, inString = false, escaped = false, end = -1
    for (let j = start; j < text.length && end < 0; j++) {
      const c = text[j]!
      if (inString) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') inString = false; continue }
      if (c === '"') inString = true
      else if (c === "{" || c === "[") depth++
      else if ((c === "}" || c === "]") && --depth === 0) end = j + 1
    }
    if (end < 0) break
    try { docs.push(JSON.parse(text.slice(start, end))) } catch { /* not a document: skipped */ }
    i = end
  }
  return docs
}
/** The oplog's entries among a text's documents, in index order. */
export const oplogDocuments = (text: string): Array<OplogDocument> =>
  jsonDocuments(text).filter((d): d is OplogDocument => typeof d === "object" && d !== null && (d as { $type?: unknown }).$type === "agent.oplog"
    && typeof (d as OplogDocument).index === "number" && typeof (d as OplogDocument).entry === "object" && (d as OplogDocument).entry !== null)
    .sort((a, b) => a.index - b.index)

/** The last index among an oplog's entries (0 for none): where a later read starts what is new. */
export const lastOplogIndex = (docs: ReadonlyArray<OplogDocument>): number => docs.reduce((m, d) => Math.max(m, d.index), 0)
/** Whether Golem's oplog records an interruption after index `after` (an `Interrupted` entry, or one Golem left out as
 *  `Omitted` of that type): what `shem restart` reads to say whether its interrupt cut an invocation (decision 708).
 *  An interrupt of an idle agent is dropped, and records nothing. */
export const interruptedAfter = (docs: ReadonlyArray<OplogDocument>, after: number): boolean =>
  docs.some((d) => d.index > after && (d.entry.type === "Interrupted" || (d.entry.type === "Omitted" && /^interrupted$/i.test(String(d.entry.entryType ?? "")))))

/** Every string in a value (Golem's typed values carry a Shem wire as a string). */
/**
 * shem-golem's envelope (decision 566): every Shem-to-Shem method takes `{ p, body, refuseTo }`, in that order, its
 * body JSON. FROZEN, whatever the protocol (decision 569). A copy of shem-golem's `Envelope` (src/wire-bodies.ts; core
 * does not import a provider): shem-golem's scripts/wire-shapes.mjs fails when the two differ.
 */
export const GOLEM_ENVELOPE = { p: Schema.Number, body: Schema.String, refuseTo: Schema.String }
const decodeEnvelope = Schema.decodeUnknownExit(Schema.Struct(GOLEM_ENVELOPE))
/**
 * The protocols of shem-golem's bodies this reader knows (its `PROTOCOL`), each with the methods whose body carries a
 * wire and the field that carries it: an actor's `deliver`, a sender's `deliver` and a function's `run` (`wire`), an
 * inbox's `finish` (`value`, the end it is handed). shem-golem's scripts/wire-shapes.mjs fails when its `PROTOCOL` is
 * not here, or a field named here is not a string of that method's body in that protocol's recorded shapes.
 */
export const GOLEM_WIRE_FIELDS: Readonly<Record<number, Readonly<Record<string, string>>>> = {
  5: { deliver: "wire", run: "wire", finish: "value" },
  6: { deliver: "wire", run: "wire", finish: "value" },
  7: { deliver: "wire", run: "wire", finish: "value" },
  8: { deliver: "wire", run: "wire", finish: "value" },
  9: { deliver: "wire", run: "wire", finish: "value" },
  10: { deliver: "wire", run: "wire", finish: "value" },
  11: { deliver: "wire", run: "wire", finish: "value" },
  12: { deliver: "wire", run: "wire", finish: "value" },
  13: { deliver: "wire", run: "wire", finish: "value" },
  14: { deliver: "wire", run: "wire", finish: "value" },
  15: { deliver: "wire", run: "wire", finish: "value" }
}
/**
 * The control wires of each protocol of shem-golem's bodies this reader knows: the `deliver`s an agent sends itself
 * or another of Shem's own agents (a waker's `~tick`, an inbox's `~room`, a wire due later, `~later`, a cancel's
 * `~cancelBy`, a watch's `~watch`, a reader's `~closed`, a kept end's letting go, `~receipts`; from protocol 12, the
 * input bound's `~inwait`, a sender asking to hear what an actor has applied of its elements, ticket 111), which are
 * Shem's own
 * wake-ups, not wires of an actor's protocol. As on Cluster and Cloudflare, whose wake-ups are no turn and no event, a
 * history shows none of them, as a turn or as a wire sent, and no listing shows one queued; the wires such a wake-up
 * applies (a timer it fires) are turns of their own, from their event lines, and a `~later`'s wire is shown sent, as
 * the wire it carries. A tag not here is no wire of this reader's, never one of these (`unread` names a protocol it
 * does not know, decision 573): shem-golem's scripts/wire-shapes.mjs fails when its source sends or reads a `~` tag
 * not listed for its `PROTOCOL`.
 */
export const GOLEM_CONTROL_WIRES: Readonly<Record<number, ReadonlyArray<string>>> = {
  5: ["~cancelBy", "~closed", "~later", "~receipts", "~room", "~tick", "~watch"],
  6: ["~cancelBy", "~closed", "~later", "~receipts", "~room", "~tick", "~watch"],
  7: ["~cancelBy", "~closed", "~later", "~receipts", "~room", "~tick", "~watch"],
  8: ["~cancelBy", "~closed", "~later", "~receipts", "~room", "~tick", "~watch"],
  9: ["~cancelBy", "~closed", "~later", "~receipts", "~room", "~tick", "~watch"],
  10: ["~cancelBy", "~closed", "~later", "~receipts", "~room", "~tick", "~watch"],
  11: ["~cancelBy", "~closed", "~later", "~receipts", "~room", "~tick", "~watch"],
  12: ["~cancelBy", "~closed", "~inwait", "~later", "~receipts", "~room", "~tick", "~watch"],
  13: ["~cancelBy", "~closed", "~inwait", "~later", "~receipts", "~room", "~tick", "~watch"],
  14: ["~cancelBy", "~closed", "~inwait", "~later", "~receipts", "~room", "~tick", "~watch"],
  15: ["~cancelBy", "~closed", "~inwait", "~later", "~receipts", "~room", "~tick", "~watch"]
}
/** A Golem typed value (`{ kind, value }`, as an oplog shows a method's input or a host call's request) as plain JSON:
 *  a record or tuple its fields in order, a list its elements, a variant its payload, a scalar its value. */
const plainOf = (x: unknown): unknown => {
  const t = x as { readonly kind?: unknown; readonly value?: any } | null
  if (t === null || typeof t !== "object" || typeof t.kind !== "string") return undefined
  switch (t.kind) {
    case "record": return Array.isArray(t.value?.fields) ? t.value.fields.map(plainOf) : undefined
    case "tuple": case "list": return Array.isArray(t.value?.elements) ? t.value.elements.map(plainOf) : undefined
    case "variant": case "option": return t.value?.payload === undefined ? null : plainOf(t.value.payload)
    default: return t.value
  }
}
/** A method's body read through the envelope: its fields (`body`), or why it is not read (`unread`: a named entry in a
 *  history, never skipped, and never read as another protocol's). */
type Opened = { readonly body: Readonly<Record<string, unknown>>; readonly p: number } | { readonly unread: string }
const opened = (args: unknown): Opened => {
  const keys = Object.keys(GOLEM_ENVELOPE)
  if (!Array.isArray(args) || args.length !== keys.length) return { unread: "no envelope, unread" }
  const e = decodeEnvelope(Object.fromEntries(keys.map((k, i) => [k, args[i]])))
  if (Exit.isFailure(e)) return { unread: "no envelope, unread" }
  if (GOLEM_WIRE_FIELDS[e.value.p] === undefined) return { unread: `protocol ${e.value.p}, unread`, }
  try {
    const body = JSON.parse(e.value.body) as unknown
    return typeof body === "object" && body !== null && !Array.isArray(body) ? { body: body as Record<string, unknown>, p: e.value.p } : { unread: `protocol ${e.value.p}, a body that is no object, unread` }
  } catch { return { unread: `protocol ${e.value.p}, a body that is no JSON, unread` } }
}
/** The bare method name Golem records (`deliver`, or qualified, `shem-counter.{deliver}`). */
const bareMethod = (m: string): string => /([A-Za-z0-9]+)\}?$/.exec(m)?.[1] ?? m
/** The wire a method's input carries (its arguments, plain, in the envelope's order), from its declared field: the
 *  wire's text (`undefined` for a method that carries none), or why it is not read. */
const carried = (method: string, args: unknown): { readonly text: string } | { readonly unread: string } | Control | undefined => {
  const o = opened(args)
  if ("unread" in o) return o
  const name = bareMethod(method), field = GOLEM_WIRE_FIELDS[o.p]![name]
  if (field === undefined) return undefined
  const text = o.body[field]
  if (typeof text === "string" && wireIn(text) !== undefined) return { text }
  const control = typeof text === "string" ? controlIn(o.p, text) : undefined
  return control ?? { unread: `protocol ${o.p}, ${name}'s ${field} no wire, unread` }
}
/** A control wire (`GOLEM_CONTROL_WIRES`): its tag, and a `~later`'s wire, the wire it carries to be applied later. */
type Control = { readonly control: string; readonly later?: string }
/** The control wire of protocol `p` a string carries (`~keyed`, for an agent keyed by a hash, unwrapped), or none. */
const controlIn = (p: number, text: string): Control | undefined => {
  let o: { readonly t?: unknown; readonly wire?: unknown }
  try { o = golemJson(text) as typeof o } catch { return undefined }
  if (typeof o !== "object" || o === null) return undefined
  if (o.t === "~keyed" && typeof o.wire === "string") return controlIn(p, o.wire)
  if (typeof o.t !== "string" || !(GOLEM_CONTROL_WIRES[p] ?? []).includes(o.t)) return undefined
  return o.t === "~later" && typeof o.wire === "string" && wireIn(o.wire) !== undefined ? { control: o.t, later: o.wire } : { control: o.t }
}
/** An agent method's input (`functionInput`, Golem's typed value of the method's parameters) as plain arguments. */
const argsOfInput = (input: unknown): unknown => plainOf((input as { readonly value?: unknown } | undefined)?.value)
/** A Golem RPC host call's request (`golem::rpc::wasm-rpc::invoke`, `schedule_invocation`, ...: the target agent, an
 *  idempotency key, the method, its parameters), read: the target's name, the method and its plain arguments. */
const rpcOf = (functionName: unknown, request: unknown): { readonly to: string | undefined; readonly method: string; readonly args: unknown } | undefined => {
  if (typeof functionName !== "string" || !/wasm-rpc::/.test(functionName)) return undefined
  const f = plainOf((request as { readonly value?: unknown } | undefined)?.value)
  if (!Array.isArray(f) || typeof f[2] !== "string") return undefined
  const target = Array.isArray(f[0]) && typeof f[0][1] === "string" ? f[0][1] as string : undefined
  // (the parameters: a record of one list, each parameter's value in order)
  const params = Array.isArray(f[3]) && Array.isArray(f[3][0]) ? f[3][0] : undefined
  return { to: target, method: f[2], args: params }
}
/** JSON as shem-golem writes wires: 64-bit integers tagged `{"$bigint"}` (a number here where it is exact, else its
 *  digits), an object key of the user's starting with `$` escaped with another. */
const golemJson = (text: string): unknown => JSON.parse(text, (_k, x) => {
  if (x === null || typeof x !== "object" || Array.isArray(x)) return x
  const keys = Object.keys(x)
  if (keys.length === 1 && keys[0] === "$bigint" && typeof x.$bigint === "string") { const n = Number(x.$bigint); return Number.isSafeInteger(n) ? n : x.$bigint }
  return keys.some((k) => k.startsWith("$$")) ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k.startsWith("$$") ? k.slice(1) : k, y])) : x
})
const WIRES = ["init", "invoke", "call", "element", "end"]
type RawWire = { readonly t: string; readonly [k: string]: unknown }
/** A Shem wire a string carries (an agent's `deliver` input; `~keyed`, a wire for an agent keyed by a hash, unwrapped),
 *  or none. */
const wireIn = (text: string): RawWire | undefined => {
  if (!text.startsWith("{")) return undefined
  let o: unknown
  try { o = golemJson(text) } catch { return undefined }
  const w = o as RawWire
  if (typeof o !== "object" || o === null || typeof w.t !== "string") return undefined
  if (w.t === "~keyed" && typeof w.wire === "string") return wireIn(w.wire)
  return WIRES.includes(w.t) ? w : undefined
}
/** An end's outcome as a history shows it. */
const outcomeOf = (exit: unknown): unknown => {
  const e = exit as { readonly _tag?: string; readonly value?: unknown; readonly error?: unknown } | undefined
  if (e === undefined || e._tag === "Interrupt") return { interrupted: true }
  if (e._tag === "Success") return { result: e.value ?? null }
  if (e._tag === "Failure") return { error: e.error ?? null }
  const { _tag, ...rest } = e as Record<string, unknown>
  return { defect: { _tag, ...rest } }
}
/** A wire as a history shows it. */
const shownWire = (w: RawWire): HistoryWire => {
  const s = <K extends string>(k: K) => typeof w[k] === "string" ? { [k]: w[k] as string } : {}
  switch (w.t) {
    case "init": return { wire: "init", argument: w.argument ?? null }
    case "invoke": return { wire: "invoke", ...s("method"), ...s("handle"), argument: w.argument ?? null }
    case "call": return { wire: "call", ...s("name"), ...s("handle"), argument: w.argument ?? null }
    case "element": return { wire: "element", ...s("handle"), value: w.value ?? null }
    default: return { wire: w.t, ...s("handle"), end: outcomeOf(w.exit) }
  }
}
/** An oplog time as ISO 8601 (as Golem gives it, if it is no time). */
const isoOf = (t: unknown): string => {
  const ms = typeof t === "string" ? Date.parse(t) : NaN
  return Number.isNaN(ms) ? String(t ?? "") : new Date(ms).toISOString()
}
/** The actor's state in an actor agent's snapshot (shem-golem's `State`: `host`, the actor's `HostSnapshot` as JSON,
 *  whose tree's root holds its state as its state Schema encodes it; `null` for an agent that holds no actor), or
 *  `undefined` where it cannot be read. */
const stateOfSnapshot = (data: unknown): unknown => {
  let body: unknown = data
  const d = data as { readonly type?: string; readonly data?: unknown; readonly mimeType?: string }
  if (d?.type === "Json") body = d.data
  else if (d?.type === "Raw" && Array.isArray(d.data)) {
    try { body = JSON.parse(new TextDecoder().decode(Uint8Array.from(d.data as Array<number>))) } catch { return undefined }
  }
  // (the agent's state, wherever the snapshot's encoding put it: the object with its key and host)
  const find = (x: unknown, depth = 0): { readonly host: string | null } | undefined => {
    if (typeof x === "string" && depth < 3 && x.startsWith("{")) { try { return find(JSON.parse(x), depth + 1) } catch { return undefined } }
    if (typeof x !== "object" || x === null || depth > 6) return undefined
    const o = x as Record<string, unknown>
    if (typeof o.key === "string" && (typeof o.host === "string" || o.host === null)) return o as { readonly host: string | null }
    for (const v of Object.values(o)) { const f = find(v, depth + 1); if (f !== undefined) return f }
    return undefined
  }
  const s = find(body)
  if (s === undefined) return undefined
  if (s.host === null) return null
  try { return (JSON.parse(s.host) as { readonly node?: { readonly state?: unknown } }).node?.state ?? null } catch { return undefined }
}

/**
 * An actor's turns from its agent's oplog (ticket 69), numbered from 1 where the oplog starts:
 *
 * - each turn is a wire the agent applied: each `deliver` invocation's wire, from its start (or the size of one Golem
 *   left out); where an agent of an earlier deployment wrote event log lines (`shem-event`, ticket 68, no longer
 *   written: decision 502), the line for that wire is the same turn, and each other line (a wire it sent itself, or a
 *   timer's) a turn of its own, its kind and handle only;
 * - an element or end for an invocation the actor serves is a wire it sent its caller that is no actor (`external`,
 *   its end's tag only where only the log line shows it); a wire found in a host call's request during the turn
 *   (a `deliver` to another agent, an end handed to a caller's inbox) is one it sent, its value with it;
 * - the state after a turn is the snapshot the agent takes after each invocation (on the invocation's last turn), or
 *   `{"omitted": <bytes>}` where Golem left the snapshot's body out.
 *
 * `starts`: where the oplog starts (`creation`, or the first entry's index and kind).
 */
export const historyOfOplog = (docs: ReadonlyArray<OplogDocument>): { readonly turns: Array<HistoryTurn>; readonly starts?: string } => {
  type Turn = { turn: number; at: string; input: HistoryWire; sent: Array<HistoryWire & { to: string }>; state?: unknown }
  const turns: Array<Turn> = []
  const served = new Set<string>()
  // (the invocation under way: what it is, the wire its `deliver` carried, and the turns it made)
  // (`shown`: its wire is its first turn already, made at its start; an event log line for it, which an agent of a
  // deployment before decision 502 wrote, is that turn, not another)
  let current: { readonly kind: string; readonly given: RawWire | undefined; readonly givenOmitted?: number; readonly at: string; made: number; shown?: boolean } | undefined
  let stateless: Turn | undefined
  const turn = (at: string, input: HistoryWire) => {
    const t: Turn = { turn: turns.length + 1, at, input, sent: [] }
    turns.push(t)
    if (current !== undefined) current.made++
    if (input.wire === "invoke" && input.handle !== undefined) served.add(input.handle)
    stateless = t
    return t
  }
  /** A `deliver` that ends with no event line (a deployment before them): its wire is its turn (or the size of an
   *  input Golem left out). */
  const closeDeliver = () => {
    if (current?.kind !== "deliver" || current.made > 0) return
    if (current.given !== undefined) turn(current.at, shownWire(current.given))
    else if (current.givenOmitted !== undefined) turn(current.at, { omitted: current.givenOmitted })
  }
  const last = () => current !== undefined && current.made > 0 ? turns[turns.length - 1] : undefined
  const snapshot = (state: unknown) => {
    if (stateless === undefined || state === undefined) return
    stateless.state = state
    stateless = undefined
  }
  for (const { entry: e } of docs) {
    const at = isoOf(e.timestamp)
    switch (e.type) {
      case "AgentInvocationStarted": {
        const inv = e.invocation as { readonly type?: string; readonly methodName?: string; readonly functionInput?: { readonly value?: unknown } } | undefined
        const method = inv?.type === "AgentMethodInvocation" ? String(inv.methodName ?? "") : String(inv?.type ?? "")
        const isDeliver = /(^|[.:/])deliver$/.test(method)
        const c = isDeliver ? carried(method, argsOfInput(inv?.functionInput)) : undefined
        const given = c !== undefined && "text" in c ? wireIn(c.text) : undefined
        // (a control wire, Shem's own wake-up: no turn; what it applies, a turn of its own from its event line)
        current = { kind: c !== undefined && "control" in c ? "control" : isDeliver ? "deliver" : method, given, at, made: 0 }
        // (a `deliver`'s wire is a turn from its start, so the wires it sends in the turn are found with it; one not
        // read, a turn named so)
        if (current.kind === "deliver" && given !== undefined) { turn(at, shownWire(given)); current.shown = true }
        else if (c !== undefined && "unread" in c) { turn(at, { unread: c.unread }); current.made = 1 }
        break
      }
      case "Log": {
        const line = typeof e.message === "string" ? eventOfLog(e.message) : undefined
        if (line === undefined) break
        // (an element or end for an invocation this actor serves: sent to its caller)
        if ((line.wire === "element" || line.wire === "end") && line.handle !== undefined && served.has(line.handle)) {
          const t = last() ?? turns[turns.length - 1]
          if (t !== undefined && !t.sent.some((s) => s.wire === line.wire && s.handle === line.handle && s.to === "external"))
            t.sent.push({ to: "external", wire: line.wire, handle: line.handle, ...(line.end === undefined ? {} : { end: line.end }) })
          break
        }
        const g = current?.given
        const same = g !== undefined && g.t === line.wire && (g.t === "init" || g.handle === line.handle)
        if (current?.shown === true && (same || current.given === undefined)) {
          current.shown = false
          // (one whose wire Golem left out: the line says what it was)
          if (!same) { const t = turns[turns.length - 1]!; t.input = { wire: line.wire, ...(line.method === undefined ? {} : { method: line.method }), ...(line.handle === undefined ? {} : { handle: line.handle }), ...(line.end === undefined ? {} : { end: line.end }) }; if (line.wire === "invoke" && line.handle !== undefined) served.add(line.handle) }
          break
        }
        turn(at, same ? shownWire(g!) : { wire: line.wire, ...(line.method === undefined ? {} : { method: line.method }), ...(line.handle === undefined ? {} : { handle: line.handle }), ...(line.end === undefined ? {} : { end: line.end }) })
        break
      }
      case "Start": {
        const t = last()
        if (t === undefined) break
        const r = rpcOf(e.functionName, e.request)
        const c = r === undefined ? undefined : carried(r.method, r.args)
        if (r === undefined || c === undefined) break
        // (a control wire sent: none shown, but a `~later`'s wire, sent to be applied at its time)
        if ("control" in c && c.later === undefined) break
        if ("unread" in c) {
          const sent = { to: r.to ?? "agent", unread: c.unread }
          if (!t.sent.some((s) => JSON.stringify(s) === JSON.stringify(sent))) t.sent.push(sent)
          break
        }
        {
          const w = wireIn("control" in c ? c.later! : c.text)!
          const shown = shownWire(w)
          // (an end or element to a caller that is no actor goes to its inbox: `external`, as a history shows it)
          const named = r.to
          const to = w.toCaller === true && (named === undefined || /^Shem[A-Za-z0-9]*Inbox\(/.test(named)) ? "external" : named ?? "agent"
          // (an end its caller's log line named already: its value added there)
          const known = t.sent.find((s) => s.to === "external" && s.wire === shown.wire && s.handle === shown.handle && typeof s.end !== "object")
          if (known !== undefined && w.toCaller === true) Object.assign(known, shown)
          else if (!t.sent.some((s) => JSON.stringify(s) === JSON.stringify({ to, ...shown }))) t.sent.push({ to, ...shown })
        }
        break
      }
      case "AgentInvocationFinished": {
        closeDeliver()
        if (e.result?.type === "SaveSnapshot") snapshot(stateOfSnapshot(e.result.snapshot))
        current = undefined
        break
      }
      case "Snapshot": snapshot(stateOfSnapshot(e.data)); break
      case "Omitted": {
        const size = typeof e.size === "number" ? e.size : 0
        if (e.entryType === "Snapshot" || (e.entryType === "AgentInvocationFinished" && current?.kind === "SaveSnapshot")) snapshot({ omitted: size })
        else if (e.entryType === "AgentInvocationStarted") { current = { kind: "deliver", given: undefined, givenOmitted: size, at, made: 0 }; turn(at, { omitted: size }); current.shown = true }
        if (e.entryType === "AgentInvocationFinished") { closeDeliver(); current = undefined }
        break
      }
    }
  }
  const first = docs[0]
  const starts = first === undefined ? undefined : first.entry.type === "Create" ? "creation" : `oplog entry ${first.index} (${first.entry.type === "Omitted" ? first.entry.entryType : first.entry.type})`
  return { turns, ...(starts === undefined ? {} : { starts }) }
}


/** A WIT tag (`agent-invocation-started`) as the CLI's JSON names it (`AgentInvocationStarted`). */
const pascalTag = (tag: string): string => tag.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("")
/** A WIT datetime (`{ seconds, nanoseconds }`) as ISO 8601. */
const isoOfHost = (t: unknown): string | undefined => {
  const d = t as { readonly seconds?: bigint | number; readonly nanoseconds?: number } | undefined
  if (d === undefined || d.seconds === undefined) return undefined
  return new Date(Number(d.seconds) * 1000 + Math.floor((d.nanoseconds ?? 0) / 1_000_000)).toISOString()
}
/** A WIT snapshot (`{ data: bytes, mimeType }`), as the CLI's JSON gives one: its JSON where its bytes are JSON. */
const snapshotOfHost = (s: unknown): unknown => {
  const d = s as { readonly data?: Uint8Array; readonly mimeType?: string } | undefined
  if (d?.data === undefined) return undefined
  try { return { type: "Json", data: JSON.parse(new TextDecoder().decode(d.data)) } } catch { return { type: "Raw", data: [], mimeType: d.mimeType ?? "" } }
}
/**
 * One entry as Golem's host oplog API gives it (`golem:api/oplog`'s `PublicOplogEntry`, `{ tag, val }`), at its
 * index, in the shape `golem agent oplog --format json` prints, as far as the mapping reads it: an invocation's start
 * (its method and input) and finish (a saved snapshot), a log line, a host call's request, a snapshot; any other
 * entry by its kind and time only.
 */
export const oplogDocumentOfHost = (index: number, entry: { readonly tag: string; readonly val?: unknown }): OplogDocument => {
  const v = (entry.val ?? {}) as Record<string, any>
  const timestamp = isoOfHost(v.timestamp) ?? isoOfHost(entry.val)
  const base = { type: pascalTag(entry.tag), ...(timestamp === undefined ? {} : { timestamp }) }
  switch (entry.tag) {
    case "agent-invocation-started": {
      const inv = v.invocation as { readonly tag: string; readonly val?: Record<string, any> } | undefined
      return { index, entry: { ...base, invocation: inv?.tag === "agent-method-invocation"
        ? { type: "AgentMethodInvocation", methodName: inv.val?.methodName, idempotencyKey: inv.val?.idempotencyKey, functionInput: inv.val?.functionInput }
        : { type: pascalTag(inv?.tag ?? "") } } }
    }
    case "agent-invocation-finished": {
      const r = v.result as { readonly tag: string; readonly val?: Record<string, any> } | undefined
      return { index, entry: { ...base, methodName: v.methodName, result: r?.tag === "save-snapshot" ? { type: "SaveSnapshot", snapshot: snapshotOfHost(r.val?.snapshot) } : { type: pascalTag(r?.tag ?? "") } } }
    }
    case "log": return { index, entry: { ...base, message: v.message } }
    case "start": return { index, entry: { ...base, functionName: v.functionName, request: v.request } }
    case "snapshot": return { index, entry: { ...base, data: snapshotOfHost(v.data) } }
    default: return { index, entry: base }
  }
}
/**
 * One item of a page of Golem's REST API's oplog (`GET /v1/components/<component>/workers/<agent>/oplog`, its
 * `entries`), in the shape `golem agent oplog --format json` prints: an included entry
 * (`{"type":"Included","oplogIndex","attribution","entry"}`) is its entry as it is, the CLI's own; one the page left out
 * for its size (`{"type":"Omitted","oplogIndex","entryType","timestamp","size","componentRevision"}`) is described as
 * the CLI describes it (`{"type":"Omitted","entryType","timestamp","size"}`). `undefined` for an item of neither kind.
 */
export const oplogDocumentOfRest = (item: unknown): OplogDocument | undefined => {
  const i = item as { readonly type?: unknown; readonly oplogIndex?: unknown; readonly entry?: unknown; readonly entryType?: unknown; readonly timestamp?: unknown; readonly size?: unknown } | null
  const index = Number(i?.oplogIndex)
  if (i === null || typeof i !== "object" || !Number.isSafeInteger(index)) return undefined
  if (i.type === "Included" && typeof i.entry === "object" && i.entry !== null) return { index, entry: i.entry as Record<string, any> }
  if (i.type === "Omitted") return { index, entry: { type: "Omitted", entryType: i.entryType, timestamp: i.timestamp, size: i.size } }
  return undefined
}

/** A Shem wire a string carries, as `wireIn` reads it, with the actor's key where the wire came `~keyed` (an agent
 *  whose id holds a hash of its key). */
const keyedWireIn = (text: string): { readonly wire: RawWire; readonly key?: string } | undefined => {
  const wire = wireIn(text)
  if (wire === undefined) return undefined
  try {
    const o = golemJson(text) as { readonly t?: unknown; readonly key?: unknown }
    return o.t === "~keyed" && typeof o.key === "string" ? { wire, key: o.key } : { wire }
  } catch { return { wire } }
}
/** A `deliver` invocation's wire (and key, where `~keyed`), from an oplog entry's `invocation`, or none. */
const deliverOf = (inv: unknown): { readonly wire: RawWire; readonly key?: string } | { readonly unread: string } | Control | undefined => {
  const i = inv as { readonly type?: string; readonly methodName?: unknown; readonly functionInput?: { readonly value?: unknown } } | undefined
  // (the method as Golem names it: `deliver`, or qualified, `shem-counter.{deliver}`)
  if (i?.type !== "AgentMethodInvocation" || !/(^|[.:/{])deliver\}?$/.test(String(i.methodName ?? ""))) return undefined
  const c = carried(String(i.methodName), argsOfInput(i.functionInput))
  return c === undefined ? undefined : "text" in c ? keyedWireIn(c.text) : c
}
/** A wire as one call: the same wire, whichever entry carries it. */
const sameWire = (a: RawWire, b: RawWire): boolean => a.t === b.t && a.handle === b.handle && JSON.stringify(a) === JSON.stringify(b)
/**
 * The calls an actor's agent has queued and not yet run (ticket 67), from its oplog: each `deliver` Golem queued
 * (`PendingAgentInvocation`) that no later entry started (`AgentInvocationStarted` with the same Golem idempotency key,
 * or, where an entry carries none, the same wire) or dropped (`CancelPendingInvocation` with its key); its wire, when
 * it was queued (`at`, ISO 8601), and the actor's key where the wire came `~keyed`; in the order queued. A queued entry
 * whose body Golem left out for its size is given as `omitted` (its size, time and index: its wire and key are not
 * known, G59), and a start left out removes nothing, so a call whose start Golem left out may still be listed until the
 * oplog is read again after its end. A `deliver`
 * whose envelope names a protocol the reader does not know is listed too, by its Golem key, as `unread` (its reason,
 * `protocol 4, unread`), its wire not read (decision 573). A control wire queued (`GOLEM_CONTROL_WIRES`, Shem's own
 * wake-up) is given as `control` (its tag, time and Golem key): no call, so `queuedCallsOfOplog` lists none, but one
 * of the agent's pending invocations Golem counts.
 */
export const queuedOfOplog = (docs: ReadonlyArray<OplogDocument>): Array<{ readonly wire: RawWire; readonly at: string; readonly key?: string } | { readonly unread: string; readonly at: string; readonly golemKey?: string } | { readonly omitted: number; readonly at: string; readonly index: number } | { readonly control: string; readonly at: string; readonly golemKey?: string }> => {
  type Queued = { readonly golemKey?: string; readonly at: string } & ({ readonly wire: RawWire; readonly key?: string } | { readonly unread: string } | { readonly omitted: number; readonly index: number } | { readonly control: string })
  const queued: Array<Queued> = []
  const golemKeyOf = (x: unknown): string | undefined => typeof x === "string" && x !== "" ? x : undefined
  const drop = (i: number) => { if (i >= 0) queued.splice(i, 1) }
  for (const { index, entry: e } of docs) {
    switch (e.type) {
      // (one whose body Golem left out for its size: its index, time and size only, no key, G59; kept to the end, as no
      // later entry can be tied to it: `queuedCallsOfOplog` bounds it by Golem's count of the agent's pending calls)
      case "Omitted": {
        if (e.entryType === "PendingAgentInvocation") queued.push({ omitted: typeof e.size === "number" ? e.size : 0, at: isoOf(e.timestamp), index })
        break
      }
      case "PendingAgentInvocation": {
        const d = deliverOf(e.invocation)
        if (d === undefined) break
        const golemKey = golemKeyOf(e.invocation?.idempotencyKey)
        // (one not read, of a protocol the reader does not know: listed as it is, by Golem's key, never skipped)
        if ("unread" in d) { queued.push({ ...(golemKey === undefined ? {} : { golemKey }), unread: d.unread, at: isoOf(e.timestamp) }); break }
        if ("control" in d) { queued.push({ ...(golemKey === undefined ? {} : { golemKey }), control: d.control, at: isoOf(e.timestamp) }); break }
        queued.push({ ...(golemKey === undefined ? {} : { golemKey }), wire: d.wire, at: isoOf(e.timestamp), ...(d.key === undefined ? {} : { key: d.key }) })
        break
      }
      case "AgentInvocationStarted": {
        const golemKey = golemKeyOf(e.invocation?.idempotencyKey)
        const byKey = golemKey === undefined ? -1 : queued.findIndex((q) => q.golemKey === golemKey)
        if (byKey >= 0) { drop(byKey); break }
        const d = deliverOf(e.invocation)
        if (d !== undefined && "wire" in d) drop(queued.findIndex((q) => (golemKey === undefined || q.golemKey === undefined) && "wire" in q && sameWire(q.wire, d.wire)))
        else if (d !== undefined && "control" in d) drop(queued.findIndex((q) => (golemKey === undefined || q.golemKey === undefined) && "control" in q && q.control === d.control))
        break
      }
      case "CancelPendingInvocation": {
        const golemKey = golemKeyOf(e.idempotencyKey)
        if (golemKey !== undefined) drop(queued.findIndex((q) => q.golemKey === golemKey))
        break
      }
    }
  }
  return queued.map((q) => "omitted" in q ? { omitted: q.omitted, at: q.at, index: q.index }
    : "control" in q ? { control: q.control, at: q.at, ...(q.golemKey === undefined ? {} : { golemKey: q.golemKey }) }
    : "unread" in q ? { unread: q.unread, at: q.at, ...(q.golemKey === undefined ? {} : { golemKey: q.golemKey }) }
    : { wire: q.wire, at: q.at, ...(q.key === undefined ? {} : { key: q.key }) })
}
/**
 * The calls an actor's agent has queued (`queuedOfOplog`) as a listing shows them (Golem's router, `GET /?calls`,
 * ticket 67): a trigger no caller waits on as `keptCall` lists a kept wire (a request a caller waits on is no kept call),
 * its queued time as `submitted`; one of a protocol the reader does not know as `unreadCall`, by its agent and Golem's
 * idempotency key, never skipped (decision 573). `key`: the actor's key where the agent's name holds it (else the one a
 * `~keyed` wire carries).
 *
 * A queued entry whose body Golem left out for its size (G59: no key, and no later entry tied to it) is listed as
 * `unread` (`body not recorded by Golem (<bytes> bytes) (G59: its start can't be matched)`), its handle the oplog index
 * it was queued at, never skipped. As its start cannot be found, it is listed while Golem's count of the agent's pending
 * invocations (`pending`, its metadata's) is above those the oplog shows queued by key: at most that many of them, the
 * newest (Golem starts its pending invocations oldest first). A count Golem's other pending invocations (a manual
 * update, a call to another method) raise lists more, never fewer. `pending` unknown: each is listed. TODO(ticket 107,
 * Golem report G59): a bound, not a match; match the start by its key once Golem's page gives one.
 */
// (`asKept`: the provider's reading of a queued wire before `keptCall` lists it, Golem's keyed trigger, whose reply-to is
// a sink that answers no one, read as the trigger it is, ticket 141)
export const queuedCallsOfOplog = (docs: ReadonlyArray<OplogDocument>, actor: string, agent: string, key: string | undefined, pending?: number, asKept: (wire: unknown) => unknown = (w) => w): Array<ListedCall> => {
  const queued = queuedOfOplog(docs)
  const omitted = queued.filter((q) => "omitted" in q)
  const room = pending === undefined ? omitted.length : Math.max(0, pending - (queued.length - omitted.length))
  const kept = new Set(omitted.slice(Math.max(0, omitted.length - room)))
  return queued.flatMap((q) => {
    const made = Date.parse(q.at), when = Number.isNaN(made) ? undefined : made
    if ("omitted" in q) return kept.has(q) ? [unreadCall({ agent, actor, ...(key === undefined ? {} : { key }) }, String(q.index), `body not recorded by Golem (${q.omitted} bytes) (G59: its start can't be matched)`, when)] : []
    // (a control wire, Shem's own wake-up: no call, as on Cluster and Cloudflare)
    if ("control" in q) return []
    if ("unread" in q) return [unreadCall({ agent, actor, ...(key === undefined ? {} : { key }) }, q.golemKey ?? "", q.unread, when)]
    const k = q.key ?? key
    const c = k === undefined ? undefined : keptCall({ kind: "actor", actor, key: k }, asKept(q.wire) as never, undefined, when)
    return c === undefined ? [] : [c]
  })
}
