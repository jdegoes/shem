/**
 * The Invocations tab (guide §4.4, C8, C17; ticket 206): what an actor serves now, its receipts and their ends, the
 * calls it holds, and one invocation's sequence across actors or its steps' times. Host-free: the web's view draws
 * `invocationsScreenOf` (and the terminal's will, #350).
 *
 * - **What it reads.** The serving and the calls held come from the detail's `inspect` (its props); the receipts from
 *   `GET /?calls&actor&key&state=all` (the `ListCalls` Query), the listing `shem calls <actor> <key> --state all`
 *   prints. A running receipt is one the actor serves, so it is listed under Serving, once.
 * - **The sequence** of the invocation shown (the one picked with Enter, else the one under the cursor): its call from
 *   its caller, the calls the actor holds while it runs, and its end back to the caller. Enter moves the keys onto its
 *   steps; Enter on a step opens the receiving actor's History, and `h` goes back to the invocations.
 * - **Its times** (`v`): a waterfall, each bar offset by its start, when the steps fall within a minute; "Durations",
 *   each bar from zero beside its start time, when they are further apart.
 * - **Degraded, and said on screen** (the gains): Shem interrupts no invocation from outside yet (#247; cancel and
 *   restart, #216), so `x` on a running one is shown disabled with that reason; without richer events (#249) the steps
 *   are the receipt's and inspect's only, and their times the receipt's, submitted to ended; without the turn journal
 *   (#241) a step opens History, not the turn that took it.
 */
import { Effect, Schema } from "effect"
import { Component, Query, UiSchema } from "effect/ui"
import { ShemClient } from "./client.ts"
import { copy } from "./copy.ts"
import { CallPage, type ListedCall, ShemError } from "./domain.ts"
import { offered, same, Shown } from "./hints.ts"
import { fitCard, type Head, hiddenNote } from "./screens.ts"
import { space } from "./tokens.ts"

/** How many calls the tab reads: a page of `GET /?calls`, the listing's own default bound. */
export const CALLS_LIMIT = 100
/** Steps further apart than this are drawn as Durations, not a waterfall (guide §4.4). */
export const WATERFALL_SPAN_MS = 60_000

export class ListCalls extends Query.Service<ListCalls>()("shem-console/ListCalls", {
  args: { type: Schema.String, key: Schema.String, generation: Schema.Number },
  success: CallPage,
  error: ShemError,
  staleTime: "1 second"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return ({ type, key }) => client.calls(type, key, { state: "all", limit: CALLS_LIMIT })
  }))
}

// ---------------------------------------------------------------- what it shows

/** An invocation the actor serves (`inspect`'s serving), as the detail passes it. */
export const Served = Schema.Struct({ handle: Schema.String, method: Schema.String, caller: Schema.String })
export type Served = typeof Served.Type
/** A call the actor holds (`inspect`'s calls): its slot, key, callee (as inspect prints an address) and handle. */
export const Held = Schema.Struct({ slot: Schema.String, key: Schema.String, target: Schema.String, handle: Schema.String })
export type Held = typeof Held.Type

/** One invocation, served or ended: its caller as inspect prints an address (`external` for a receipt's). */
export interface Invocation {
  readonly handle: string
  readonly method: string
  readonly caller: string
  readonly opened: string | undefined
  readonly ended: string | undefined
  readonly end: string | undefined
  readonly running: boolean
}

/** An address as inspect prints it (`<type>/<key>`, `fn/<name>`, `external`) as an actor, where it is one. */
export const actorOf = (address: string): { readonly type: string; readonly key: string } | undefined => {
  const i = address.indexOf("/")
  return i <= 0 || address.startsWith("fn/") ? undefined : { type: address.slice(0, i), key: address.slice(i + 1) }
}
const laneOf = (address: string) => { const a = actorOf(address); return a === undefined ? address : `${a.type} ${a.key}` }

const methodOf = (c: ListedCall) => "method" in c.target ? c.target.method : ""
const at = (t: string | undefined) => t === undefined ? 0 : Date.parse(t)

/** The invocations, served first (as inspect lists them, then running receipts and open calls it did not), then the
 *  ended receipts newest first: the order the cursor moves in. */
export const invocationsOf = (serving: ReadonlyArray<Served>, calls: ReadonlyArray<ListedCall>): { readonly serving: ReadonlyArray<Invocation>; readonly receipts: ReadonlyArray<Invocation> } => {
  const receipts = calls.filter((c) => c.kind === "submitted")
  const receiptOf = (handle: string) => receipts.find((r) => r.handle === handle)
  const served: Array<Invocation> = serving.map((s) => ({ handle: s.handle, method: s.method, caller: s.caller, opened: receiptOf(s.handle)?.submitted, ended: undefined, end: undefined, running: true }))
  for (const c of calls) {
    if (c.status !== "running" || (c.kind !== "open" && c.kind !== "submitted") || served.some((s) => s.handle === c.handle)) continue
    served.push({ handle: c.handle, method: methodOf(c), caller: copy.invocations.external, opened: receiptOf(c.handle)?.submitted, ended: undefined, end: undefined, running: true })
  }
  const ended = receipts.filter((r) => r.status === "ended").sort((a, b) => at(b.submitted) - at(a.submitted) || (a.handle < b.handle ? -1 : 1))
    .map((r): Invocation => ({ handle: r.handle, method: methodOf(r), caller: copy.invocations.external, opened: r.submitted, ended: r.ended, end: r.end, running: false }))
  return { serving: served, receipts: ended }
}

/** One step of an invocation's sequence: from lane to lane, what it is, when, and the actor it reached. */
export interface Step {
  readonly id: string
  readonly kind: "call" | "held" | "end"
  readonly from: string
  readonly to: string
  readonly label: string
  readonly at: string | undefined
  readonly rose: boolean
  readonly receiver: { readonly type: string; readonly key: string } | undefined
  /** Who received it, as a lane names it (for the note when it is no actor). */
  readonly receiverName: string
}

/** The sequence of `inv` on actor `type key`: its call, the calls held while it runs, and its end. */
export const stepsOf = (type: string, key: string, inv: Invocation, held: ReadonlyArray<Held>): ReadonlyArray<Step> => {
  const self = `${type} ${key}`, caller = laneOf(inv.caller)
  const steps: Array<Step> = [{ id: "call", kind: "call", from: caller, to: self, label: inv.method, at: inv.opened, rose: false, receiver: { type, key }, receiverName: self }]
  if (inv.running) for (const h of held) steps.push({ id: `held:${h.handle}`, kind: "held", from: self, to: laneOf(h.target), label: h.slot === "" ? h.target : h.slot, at: undefined, rose: false, receiver: actorOf(h.target), receiverName: laneOf(h.target) })
  else steps.push({ id: "end", kind: "end", from: self, to: caller, label: copy.invocations.end(inv.end ?? "ended"), at: inv.ended, rose: inv.end !== "result", receiver: actorOf(inv.caller), receiverName: caller })
  return steps
}

/** The steps' times: each step's start, and its time, from the receipt (submitted to ended) until #249. */
export interface Timing { readonly id: string; readonly label: string; readonly start: string; readonly ms: number | null; readonly offset: number; readonly width: number }
export interface Times { readonly kind: "waterfall" | "durations"; readonly rows: ReadonlyArray<Timing> }

export const timesOf = (steps: ReadonlyArray<Step>, inv: Invocation): Times => {
  const t0 = at(inv.opened), t1 = inv.ended === undefined ? undefined : at(inv.ended)
  const span = t1 === undefined ? 0 : Math.max(0, t1 - t0)
  const kind = span > WATERFALL_SPAN_MS ? "durations" : "waterfall"
  const timed = steps.filter((s) => s.at !== undefined)
  const rows = timed.map((s): Timing => {
    const start = at(s.at)
    // (the call lasts until its end; the end is an instant: until #249 each step's own time is not known)
    const ms = s.kind === "call" ? (t1 === undefined ? null : span) : 0
    const offset = kind === "waterfall" && span > 0 ? Math.round(((start - t0) / span) * 100) : 0
    const longest = span
    const width = ms === null ? 0 : longest === 0 ? (s.kind === "call" ? 100 : 0) : Math.round((ms / longest) * 100)
    return { id: s.id, label: s.label, start: s.at!, ms, offset: Math.min(100, offset), width: Math.min(100 - (kind === "waterfall" ? Math.min(100, offset) : 0), width) }
  })
  return { kind, rows }
}

// ---------------------------------------------------------------- the Logic

export const Pane = Schema.Literals(["rows", "steps"])
export const View = Schema.Literals(["sequence", "times"])

export const InvocationsMessage = UiSchema.TaggedEnum({
  MovedCursor: { by: Schema.Number },
  /** Enter: on an invocation, its sequence, the keys on its steps; on a step, the receiving actor's History. */
  RequestedOpen: {},
  /** `v`: the sequence, or its steps' times. */
  ToggledTimes: {},
  /** `h`: the keys back on the invocations. */
  RequestedRows: {},
  /** `x`: interrupt the invocation shown. */
  RequestedInterrupt: {},
  /** A row clicked: that invocation's sequence. */
  PickedRow: { index: Schema.Number },
  /** A step clicked: as Enter on it. */
  PickedStep: { index: Schema.Number },
  /** The calls were read (the query's `onChange`). */
  Answered: {},
  /** The web's tab, as the browser measured it (ticket 497): its width, the cells' `ch` and the headers'. */
  MeasuredCard: { width: Schema.optional(Schema.Number), ch: Schema.optional(Schema.Number), head: Schema.optional(Schema.Number) }
})
export type InvocationsMessage = typeof InvocationsMessage.Type

export const InvocationsEvents = UiSchema.TaggedEnum({
  /** A step opened: the receiving actor's History (the turn that took it comes with #241). */
  OpenedTurn: { type: Schema.String, key: Schema.String },
  /** What the tab shows, for the frame's key hints (decision 1230): told only where the host asks (`tells`). */
  Shown: Shown.fields
})

export const InvocationsModel = Schema.Struct({
  cursor: Schema.Number,
  /** The invocation picked (its handle), whose sequence is shown; none: the one under the cursor. */
  selected: Schema.NullOr(Schema.String),
  pane: Pane,
  step: Schema.Number,
  view: View,
  note: Schema.NullOr(Schema.String),
  /** What the frame was last told (`tells`). */
  told: Schema.optional(Shown),
  /** The web's tab as measured (ticket 497), what its tables are fitted to; absent in the terminal. */
  card: Schema.optional(Schema.Struct({ width: Schema.optional(Schema.Number), ch: Schema.optional(Schema.Number), head: Schema.optional(Schema.Number) }))
})
export type InvocationsModel = typeof InvocationsModel.Type

export const InvocationsProps = Schema.Struct({
  type: Schema.String, key: Schema.String, active: Schema.Boolean,
  serving: Schema.Array(Served), held: Schema.Array(Held),
  /** The detail's read generation: a refresh or a turn reads the calls again. */
  generation: Schema.Number,
  /** The invocation it opens at (a stuck receipt's handle, the detail's trouble). */
  focus: Schema.optional(Schema.String),
  /** Whether the host draws key hints from what the tab shows: it is told `Shown`. */
  tells: Schema.optional(Schema.Boolean)
})
export type InvocationsProps = typeof InvocationsProps.Type

type CallsResult = { readonly _tag: string; readonly value?: unknown } | undefined
const callsIn = (result: CallsResult): ReadonlyArray<ListedCall> => result !== undefined && result._tag === "Success" ? (result.value as CallPage).calls : []

/** Everything the model's keys act on: the invocations in cursor order, the one shown and its steps. */
export const contentOf = (props: Pick<InvocationsProps, "type" | "key" | "serving" | "held">, model: InvocationsModel, result: CallsResult) => {
  const { serving, receipts } = invocationsOf(props.serving, callsIn(result))
  const all = [...serving, ...receipts]
  const picked = model.selected === null ? undefined : all.find((i) => i.handle === model.selected)
  const shown = picked ?? all[Math.min(model.cursor, all.length - 1)]
  const steps = shown === undefined ? [] : stepsOf(props.type, props.key, shown, props.held)
  return { serving, receipts, all, shown, steps }
}

export const shownOf = (model: InvocationsModel, content: ReturnType<typeof contentOf>): Shown => ({
  rows: content.all.length,
  ...(content.shown?.running === true ? { running: true } : {}),
  ...(model.pane === "steps" ? { steps: content.steps.length } : {})
})

const clamp = (n: number, size: number) => size === 0 ? 0 : Math.min(size - 1, Math.max(0, n))
const I = copy.invocations

export const reduce = (model: InvocationsModel, message: InvocationsMessage, content: ReturnType<typeof contentOf>): InvocationsModel => {
  const base = { ...model, note: null }
  switch (message._tag) {
    case "MovedCursor":
      return model.pane === "steps" ? { ...base, step: clamp(model.step + message.by, content.steps.length) } : { ...base, cursor: clamp(model.cursor + message.by, content.all.length) }
    case "RequestedOpen": {
      if (model.pane === "steps") return base
      const inv = content.all[model.cursor]
      return inv === undefined ? base : { ...base, selected: inv.handle, pane: "steps", step: 0 }
    }
    case "PickedRow": {
      const inv = content.all[message.index]
      return inv === undefined ? base : { ...base, cursor: message.index, selected: inv.handle, pane: "steps", step: 0 }
    }
    case "PickedStep":
      return { ...base, pane: "steps", step: clamp(message.index, content.steps.length) }
    case "ToggledTimes":
      return content.shown === undefined ? base : { ...base, view: model.view === "sequence" ? "times" : "sequence" }
    case "RequestedRows":
      return { ...base, pane: "rows" }
    case "RequestedInterrupt":
      return content.shown === undefined ? base : { ...base, note: content.shown.running ? I.interruptOff : I.nothingToInterrupt }
    case "Answered":
      return { ...model, cursor: clamp(model.cursor, content.all.length), step: clamp(model.step, content.steps.length) }
    case "MeasuredCard": {
      const { _tag: _, ...m } = message
      const card: { width?: number | undefined; ch?: number | undefined; head?: number | undefined } = { ...model.card }
      for (const k of ["width", "ch", "head"] as const) if (m[k] !== undefined && m[k] > 0) card[k] = m[k]
      return { ...model, card }
    }
  }
}

export const invocationsInit = (focus: string | undefined): InvocationsModel => ({
  cursor: 0, selected: focus ?? null, pane: "rows", step: 0, view: "sequence", note: null
})

export const InvocationsLogic = Component.define({
  name: "Invocations",
  props: InvocationsProps,
  model: InvocationsModel,
  message: InvocationsMessage,
  events: InvocationsEvents,
  queries: {
    calls: {
      query: ListCalls,
      args: ({ props }) => ({ type: props.type, key: props.key, generation: props.generation }),
      onChange: (result) => result._tag === "Initial" ? undefined : InvocationsMessage.Answered()
    }
  }
}).logic({
  init: ($) => invocationsInit($.props.focus),
  update: ($, message) => {
    const content = contentOf($.props, $.model, $.queries.calls as CallsResult)
    let next = reduce($.model, message, content)
    // (a picked invocation that the cursor does not name yet: the cursor moves onto it once it is listed)
    if (message._tag === "Answered" && next.selected !== null && next.pane === "rows") {
      const i = content.all.findIndex((x) => x.handle === next.selected)
      if (i >= 0) next = { ...next, cursor: i }
    }
    const after = contentOf($.props, next, $.queries.calls as CallsResult)
    let opened: { readonly type: string; readonly key: string } | undefined
    if ((message._tag === "RequestedOpen" && $.model.pane === "steps") || message._tag === "PickedStep") {
      const s = after.steps[next.step]
      if (s !== undefined && s.receiver !== undefined) opened = s.receiver
      else if (s !== undefined) next = { ...next, note: I.notAnActor(s.receiverName) }
    }
    const shown = shownOf(next, after)
    const tell = $.props.tells === true && (next.told === undefined || !same(shown, next.told))
    if (tell) next = { ...next, told: shown }
    if (opened === undefined && !tell) return next
    if (opened === undefined) return $.set(next).emit(InvocationsEvents.Shown(shown))
    if (!tell) return $.set(next).emit(InvocationsEvents.OpenedTurn(opened))
    return $.set(next).emit(InvocationsEvents.OpenedTurn(opened)).emit(InvocationsEvents.Shown(shown))
  }
})

// ---------------------------------------------------------------- the key hints

const A = copy.keyActs
/** What each of the tab's keys needs (decision 1230): moving another row or step, opening and the times one, `x` a
 *  running invocation shown, `h` the keys on the steps. */
export const INVOCATION_NEEDS: ReadonlyArray<readonly [string, (s: Shown) => boolean]> = [
  [A.move, (s) => (s.steps ?? s.rows) > 1], [A.open, (s) => (s.steps ?? s.rows) > 0], [A.times, (s) => s.rows > 0],
  [A.interrupt, (s) => s.running === true], [A.rows, (s) => s.steps !== undefined]
]
/** The tab's hints for what it shows, then the detail's own. */
export const invocationHints = (shown: Shown, detail: ReadonlyArray<readonly [string, string]>): ReadonlyArray<readonly [string, string]> =>
  [...offered<readonly [string, string]>(shown.steps === undefined ? copy.keys.invocations : copy.keys.steps, shown, INVOCATION_NEEDS), ...detail]
/** The hints shown disabled, and why (decision 1230: `x` shows disabled with its reason until #247). */
export const OFF_HINTS: Readonly<Record<string, { readonly short: string; readonly why: string }>> = { [A.interrupt]: { short: I.interruptOffShort, why: I.interruptOff } }

// ---------------------------------------------------------------- the screen, as data

export interface InvocationRow { readonly id: string; readonly index: number; readonly cells: ReadonlyArray<string>; readonly focused: boolean; readonly picked: boolean; readonly rose: boolean }

// ---------------------------------------------------------------- the tables' fit (ticket 497)

/** A column of one of the tab's tables: its id, header, the order it is dropped in when the card is narrow (lowest
 *  first; `null`: always kept), whether its cells wrap (an identifier: a handle, an actor), and a fixed width. */
export interface Column { readonly id: string; readonly label: string; readonly drop: number | null; readonly wraps?: boolean; readonly want?: number }
/** The most cells a wrapping column asks for: past it, its cell wraps (whole, never cut). */
export const WRAP_MOST = 24
/** The cells a row's Interrupt button takes (its label, its key and the button's padding), in the cells' face. */
export const INTERRUPT_CELLS = 16
/** A table's card inside the tab: its border and padding, both sides, in CSS pixels (`style.ts`'s `.frame-card`). */
export const CARD_INSET_PX = 2 * space[6] + 2
/** The room, in cells, a table is fitted to before the tab is measured. */
export const UNMEASURED_ROOM = 160
/** A fitted table: the columns kept, each row's cells for them, the ids whose cells wrap, and what the note says
 *  was dropped (`null`: none). */
export interface Fitted<R> { readonly heads: ReadonlyArray<Head>; readonly rows: ReadonlyArray<R>; readonly wraps: ReadonlyArray<string>; readonly hidden: string | null }

/**
 * A table's columns as heads, fitted to the measured card (ticket 497, decision 1252): each column as wide as its
 * header or its widest cell (a wrapping one at most `WRAP_MOST` cells, past which its cells wrap, never cut), then
 * 441's `fitCard`, which drops columns by `drop` until the rest fit and names what went (`hiddenNote`).
 * Laws (test/unit/invocations.test.ts): what it keeps beyond the columns always kept spans at most the card; a wider
 * card keeps every column a narrower one kept; every row keeps one cell a column kept.
 */
export const fitTable = <R extends { readonly cells: ReadonlyArray<string> }>(columns: ReadonlyArray<Column>, rows: ReadonlyArray<R>, card: InvocationsModel["card"]): Fitted<R> => {
  const heads: ReadonlyArray<Head> = columns.map((c, i) => {
    const widest = Math.max(1, ...rows.map((r) => [...(r.cells[i] ?? "")].length))
    return { id: c.id, label: c.label, sort: null, order: "none", path: null, want: c.want ?? (c.wraps === true ? Math.min(widest, WRAP_MOST) : widest), drop: c.drop }
  })
  const inner = card?.width === undefined ? undefined : { ...card, width: card.width - CARD_INSET_PX }
  const kept = fitCard(heads, inner, UNMEASURED_ROOM)
  const at = kept.map((k) => heads.findIndex((h) => h.id === k.id))
  return {
    heads: kept,
    rows: rows.map((r) => ({ ...r, cells: at.map((i) => r.cells[i] ?? "") })),
    wraps: columns.filter((c) => c.wraps === true).map((c) => c.id),
    hidden: rows.length === 0 ? null : hiddenNote(heads, kept)
  }
}
const columnsOf = (labels: ReadonlyArray<string>, spec: ReadonlyArray<readonly [id: string, drop: number | null, wraps?: boolean]>): ReadonlyArray<Column> =>
  spec.map(([id, drop, wraps], i) => ({ id, label: labels[i] ?? "", drop, ...(wraps === true ? { wraps } : {}) }))
/** Serving's columns (the handle, the method and the button always kept), and the rest. */
const SERVING = (L: ReadonlyArray<string>): ReadonlyArray<Column> =>
  [...columnsOf(L, [["handle", null, true], ["method", null], ["caller", 2, true], ["opened", 1]]), { id: "x", label: "", drop: null, want: INTERRUPT_CELLS }]
const RECEIPTS = (L: ReadonlyArray<string>) => columnsOf(L, [["handle", null, true], ["method", null], ["from", 3, true], ["opened", 1], ["end", null], ["time", 2]])
const HELD = (L: ReadonlyArray<string>) => columnsOf(L, [["target", null, true], ["slot", 1], ["handle", 2, true], ["status", null]])
const SEQUENCE = (L: ReadonlyArray<string>) => columnsOf(L, [["from", null, true], ["to", null, true], ["step", null, true], ["at", 1]])
const TIMES = (L: ReadonlyArray<string>): ReadonlyArray<Column> =>
  columnsOf(L, [["step", null, true], ["start", 2]]).concat([{ id: "bar", label: L[2] ?? "", drop: 1, want: BAR_CELLS }, { id: "time", label: L[3] ?? "", drop: null }])
/** The widest column a host draws, in cells (the web's `.invocations col.w-N`). */
export const WANT_MOST = 48
/** The cells a times bar takes (`.bartrack`'s least width, 160 px, at 7.5 px a cell). */
export const BAR_CELLS = 22

export interface InvocationsScreen {
  readonly placeholder: string | null
  readonly degraded: ReadonlyArray<string>
  /** Each table fitted to the tab's card (ticket 497): its kept columns, its rows' cells for them, and the note of
   *  what went. Serving's `x` column is its Interrupt button. */
  readonly serving: { readonly caption: string; readonly sub: string; readonly empty: string; readonly table: Fitted<InvocationRow> }
  readonly receipts: { readonly caption: string; readonly sub: string; readonly empty: string; readonly table: Fitted<InvocationRow> }
  readonly held: { readonly caption: string; readonly empty: string; readonly table: Fitted<{ readonly id: string; readonly cells: ReadonlyArray<string> }> }
  /** The Interrupt button on a running row: disabled, with its reason, until #247. */
  readonly interrupt: { readonly label: string; readonly key: string; readonly off: string }
  /** The invocation shown: its sequence, or its times. */
  readonly shown: {
    readonly title: string; readonly sub: string; readonly view: "sequence" | "times"
    readonly toggle: { readonly sequence: string; readonly times: string; readonly key: string }
    readonly lanes: ReadonlyArray<string>
    /** The steps, fitted (ticket 497): each step's cells are its sender, `→` its receiver, its label and its time. */
    readonly steps: Fitted<Step & { readonly focused: boolean; readonly time: string; readonly cells: ReadonlyArray<string> }>
    readonly end: string | null
    /** The times, fitted: each row's cells are its label, its start, its bar (drawn from `offset` and `width`) and
     *  its time. */
    readonly times: { readonly kind: Times["kind"]; readonly table: Fitted<Timing & { readonly time: string; readonly msText: string; readonly cells: ReadonlyArray<string> }> }
  } | null
  readonly empty: string | null
  readonly note: string | null
}

const clock = (iso: string | undefined) => iso === undefined ? "—" : iso.length >= 23 ? iso.slice(11, 23) : iso.length >= 19 ? iso.slice(11, 19) : iso
const took = (inv: Invocation) => inv.opened === undefined || inv.ended === undefined ? "" : I.ms(at(inv.ended) - at(inv.opened))

export const invocationsScreenOf = (props: Pick<InvocationsProps, "type" | "key" | "serving" | "held">, model: InvocationsModel, result: CallsResult): InvocationsScreen => {
  const content = contentOf(props, model, result)
  const degraded = [I.degraded.steps, I.degraded.durations, I.degraded.turn]
  const interrupt = { label: I.interrupt, key: A.interrupt, off: I.interruptOff }
  const focusedRow = (i: number) => model.pane === "rows" && model.cursor === i
  const card = model.card
  const serving = {
    caption: I.serving, sub: I.servingSub, empty: I.noServing,
    table: fitTable(SERVING(I.servingColumns), content.serving.map((inv, i) => ({ id: inv.handle, index: i, cells: [inv.handle, inv.method, laneOf(inv.caller), clock(inv.opened), ""], focused: focusedRow(i), picked: content.shown === inv, rose: false })), card)
  }
  const receipts = {
    caption: I.receipts, sub: I.receiptsSub, empty: I.noReceipts,
    table: fitTable(RECEIPTS(I.receiptColumns), content.receipts.map((inv, j) => {
      const i = content.serving.length + j
      return { id: inv.handle, index: i, cells: [inv.handle, inv.method, laneOf(inv.caller), clock(inv.opened), I.end(inv.end ?? "ended"), took(inv)], focused: focusedRow(i), picked: content.shown === inv, rose: inv.end !== "result" }
    }), card)
  }
  const held = { caption: I.held, empty: I.noHeld, table: fitTable(HELD(I.heldColumns), props.held.map((h) => ({ id: h.handle, cells: [laneOf(h.target), h.slot, h.handle, I.heldOpen] })), card) }
  const base = { degraded, serving, receipts, held, interrupt, note: model.note }
  if (result === undefined || result._tag === "Initial") return { ...base, placeholder: I.loading, shown: null, empty: null }
  if (result._tag === "Failure") {
    const cause = (result as unknown as { cause: { reasons: ReadonlyArray<{ _tag: string; error?: unknown }> } }).cause
    const error = cause.reasons.find((r) => r._tag === "Fail")?.error as ShemError | undefined
    return { ...base, placeholder: I.failed(error?.message ?? copy.detail.readFailed), shown: null, empty: null }
  }
  const inv = content.shown
  if (inv === undefined) return { ...base, placeholder: null, shown: null, empty: I.none }
  const lanes = [...new Set(content.steps.flatMap((s) => [s.from, s.to]))]
  const times = timesOf(content.steps, inv)
  const viewName = model.view === "sequence" ? I.sequence : times.kind === "waterfall" ? I.waterfall : I.durations
  return {
    ...base, placeholder: null, empty: null,
    shown: {
      title: I.title(viewName, inv.method, inv.handle),
      sub: model.view === "sequence" ? I.sequenceSub : times.kind === "waterfall" ? I.waterfallSub : I.durationsSub,
      view: model.view,
      toggle: { sequence: I.sequence, times: times.kind === "waterfall" ? I.waterfall : I.durations, key: A.times },
      lanes,
      steps: fitTable(SEQUENCE(I.sequenceColumns), content.steps.map((s, i) => ({ ...s, focused: model.pane === "steps" && model.step === i, time: clock(s.at), cells: [s.from, `→ ${s.to}`, s.label, clock(s.at)] })), card),
      end: inv.running ? I.noEnd : null,
      times: {
        kind: times.kind,
        table: fitTable(TIMES(I.timesColumns), times.rows.map((r) => {
          const msText = r.ms === null ? I.running : I.ms(r.ms)
          return { ...r, time: clock(r.start), msText, cells: [r.label, clock(r.start), "", msText] }
        }), card)
      }
    }
  }
}
