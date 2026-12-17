/**
 * An actor's history from Golem's oplog (ticket 69), Node-free (Golem's router bundles it): the oplog's entries as
 * `golem agent oplog --format json` prints them (`OplogDocument`), or as Golem's host oplog API gives them
 * (`oplogDocumentOfHost`, its WIT entries turned into the same shape), mapped to Shem's turns (`historyOfOplog`).
 * `shem history --golem` reads the first; Golem's router, for `GET /<actor>/<key>/history`, the second.
 */
import { eventOfLog, type HistoryTurn, type HistoryWire } from "./inspection.js"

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

/** Every string in a value (Golem's typed values carry a Shem wire as a string). */
const stringsIn = (x: unknown, out: Array<string> = []): Array<string> => {
  if (typeof x === "string") out.push(x)
  else if (Array.isArray(x)) for (const v of x) stringsIn(v, out)
  else if (typeof x === "object" && x !== null) for (const v of Object.values(x)) stringsIn(v, out)
  return out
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
        const given = /(^|[.:/])deliver$/.test(method) ? stringsIn(inv?.functionInput?.value).map(wireIn).find((w) => w !== undefined) : undefined
        current = { kind: /(^|[.:/])deliver$/.test(method) ? "deliver" : method, given, at, made: 0 }
        // (a `deliver`'s wire is a turn from its start, so the wires it sends in the turn are found with it)
        if (current.kind === "deliver" && given !== undefined) { turn(at, shownWire(given)); current.shown = true }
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
        for (const text of stringsIn(e.request?.value)) {
          const w = wireIn(text)
          if (w === undefined) continue
          const shown = shownWire(w)
          // (an end or element to a caller that is no actor goes to its inbox: `external`, as a history shows it)
          const named = stringsIn(e.request?.value).find((x) => /^Shem[A-Za-z0-9]*\(/.test(x))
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
        ? { type: "AgentMethodInvocation", methodName: inv.val?.methodName, idempotencyKey: inv.val?.idempotencyKey, functionInput: { value: inv.val?.functionInput } }
        : { type: pascalTag(inv?.tag ?? "") } } }
    }
    case "agent-invocation-finished": {
      const r = v.result as { readonly tag: string; readonly val?: Record<string, any> } | undefined
      return { index, entry: { ...base, methodName: v.methodName, result: r?.tag === "save-snapshot" ? { type: "SaveSnapshot", snapshot: snapshotOfHost(r.val?.snapshot) } : { type: pascalTag(r?.tag ?? "") } } }
    }
    case "log": return { index, entry: { ...base, message: v.message } }
    case "start": return { index, entry: { ...base, functionName: v.functionName, request: { value: v.request } } }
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
const deliverOf = (inv: unknown): { readonly wire: RawWire; readonly key?: string } | undefined => {
  const i = inv as { readonly type?: string; readonly methodName?: unknown; readonly functionInput?: { readonly value?: unknown } } | undefined
  // (the method as Golem names it: `deliver`, or qualified, `shem-counter.{deliver}`)
  if (i?.type !== "AgentMethodInvocation" || !/(^|[.:/{])deliver\}?$/.test(String(i.methodName ?? ""))) return undefined
  for (const text of stringsIn(i.functionInput?.value)) { const w = keyedWireIn(text); if (w !== undefined) return w }
  return undefined
}
/** A wire as one call: the same wire, whichever entry carries it. */
const sameWire = (a: RawWire, b: RawWire): boolean => a.t === b.t && a.handle === b.handle && JSON.stringify(a) === JSON.stringify(b)
/**
 * The calls an actor's agent has queued and not yet run (ticket 67), from its oplog: each `deliver` Golem queued
 * (`PendingAgentInvocation`) that no later entry started (`AgentInvocationStarted` with the same Golem idempotency key,
 * or, where an entry carries none, the same wire) or dropped (`CancelPendingInvocation` with its key); its wire, when
 * it was queued (`at`, ISO 8601), and the actor's key where the wire came `~keyed`; in the order queued. A queued entry
 * whose body Golem left out for its size is not listed (its wire is not known), and a start left out removes nothing,
 * so a call whose start Golem left out may still be listed until the oplog is read again after its end.
 */
export const queuedOfOplog = (docs: ReadonlyArray<OplogDocument>): Array<{ readonly wire: RawWire; readonly at: string; readonly key?: string }> => {
  const queued: Array<{ readonly golemKey?: string; readonly wire: RawWire; readonly at: string; readonly key?: string }> = []
  const golemKeyOf = (x: unknown): string | undefined => typeof x === "string" && x !== "" ? x : undefined
  const drop = (i: number) => { if (i >= 0) queued.splice(i, 1) }
  for (const { entry: e } of docs) {
    switch (e.type) {
      case "PendingAgentInvocation": {
        const d = deliverOf(e.invocation)
        if (d === undefined) break
        const golemKey = golemKeyOf(e.invocation?.idempotencyKey)
        queued.push({ ...(golemKey === undefined ? {} : { golemKey }), wire: d.wire, at: isoOf(e.timestamp), ...(d.key === undefined ? {} : { key: d.key }) })
        break
      }
      case "AgentInvocationStarted": {
        const golemKey = golemKeyOf(e.invocation?.idempotencyKey)
        const byKey = golemKey === undefined ? -1 : queued.findIndex((q) => q.golemKey === golemKey)
        if (byKey >= 0) { drop(byKey); break }
        const d = deliverOf(e.invocation)
        if (d !== undefined) drop(queued.findIndex((q) => (golemKey === undefined || q.golemKey === undefined) && sameWire(q.wire, d.wire)))
        break
      }
      case "CancelPendingInvocation": {
        const golemKey = golemKeyOf(e.idempotencyKey)
        if (golemKey !== undefined) drop(queued.findIndex((q) => q.golemKey === golemKey))
        break
      }
    }
  }
  return queued.map(({ wire, at, key }) => ({ wire, at, ...(key === undefined ? {} : { key }) }))
}
