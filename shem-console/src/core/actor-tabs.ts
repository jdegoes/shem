/**
 * The actor detail's Modes, Timers, Outbox, Graph and Agent tabs (ticket 207; guide §4.3, §4.5, §4.15; C9, C16, C18,
 * C19), as one host-free Logic over what the detail read (`inspect`): the web's view draws `tabScreenOf` (and the
 * terminal's will, #351).
 *
 * - **Modes**: the mode chain the actor is in now, lit, as a chart or (`v`) as a list for a screen reader. Shem serves
 *   no type's modes and transitions (#511) and no turn journal (#240), so the type's other modes and the actor's path
 *   through them are said missing on the tab.
 * - **Timers**: its scheduled wires by due time, a late one flagged as the `overdue-timer` trouble is. A call
 *   triggered at a time has a timer to cancel; its Cancel shows disabled with its reason until #216 (`shem timers
 *   cancel` does it now). A `Timer.Sleep`, or a wire the actor schedules itself, has none, so it has no Cancel. On
 *   Cluster, whose `inspect` carries no timers (#263), the tab says so.
 * - **Outbox**: the sends stored and not delivered.
 * - **Graph**: its neighbours now (the calls it holds, the callers it serves, its outbox targets); Enter opens an
 *   actor neighbour. Beside them, its type's static graph (ticket 550): the functions, calls, creates and core its
 *   implementation declares (`Actor.permissions`), read from Shem's `GET /<actor>?permissions` (#512).
 * - **Agent**: for a harness actor (its state holds `instructions` and `history`), the transcript of its ended
 *   prompts, each tool call expandable (Enter), the prompts running and the calls they hold; `x` opens the Interrupt
 *   dialog naming them. A loop harness's budget (ticket 551): a bar per running prompt, its model steps of its
 *   `maxSteps` as inspect's `spend` has them, in the dialog's SPEND row too; an actor with no `spend` has no step
 *   budget, said on the tab and in the dialog.
 *
 * Each table is fitted to the tab as measured (ticket 497's `fitTable`). The tab tells the frame what it shows
 * (`Shown`, decision 1230), so the footer offers only the keys that act.
 */
import { Effect, Schema } from "effect"
import { Component, Query, UiSchema } from "effect/ui"
import { copy } from "./copy.ts"
import { ShemClient } from "./client.ts"
import { ActorDetail, PERMISSION_KINDS, type PermissionKind, Permissions, ShemError } from "./domain.ts"
import { offered, same, Shown } from "./hints.ts"
import { traitsOf } from "./cost.ts"
import { actorOf, type Column, fitTable, type Fitted } from "./invocations.ts"
import { whenOf } from "./layout.ts"
import { Provider } from "./live.ts"
import { OVERDUE_MARGIN, outboxOf, requestsOf, servingOf, timerItem, timersOf } from "./trouble.ts"

const T = copy.tabs207
const A = copy.keyActs

/** The tabs this Logic draws. */
export const Tab207 = Schema.Literals(["modes", "timers", "outbox", "graph", "agent"])
export type Tab207 = typeof Tab207.Type
export const isTab207 = (tab: string): tab is Tab207 => (Tab207.literals as ReadonlyArray<string>).includes(tab)

export const ActorTabsMessage = UiSchema.TaggedEnum({
  MovedCursor: { by: Schema.Number },
  /** `v` on Modes: the chart, or the path as a list. */
  ToggledView: {},
  /** Enter: on Graph, open the neighbour; on Agent, expand or fold the tool call. */
  RequestedOpen: {},
  /** `x`: on Timers, cancel the timer (off until #216); on Agent, interrupt the prompts running. */
  RequestedX: {},
  /** A row clicked: the cursor onto it, then as Enter. */
  PickedRow: { index: Schema.Number },
  /** The props changed: what the tab shows may have, so the frame is told again. */
  Changed: {},
  /** The web's tab, as the browser measured it (ticket 497). */
  MeasuredCard: { width: Schema.optional(Schema.Number), ch: Schema.optional(Schema.Number), head: Schema.optional(Schema.Number) }
})
export type ActorTabsMessage = typeof ActorTabsMessage.Type

export const ActorTabsEvents = UiSchema.TaggedEnum({
  /** A neighbour opened, on Graph. */
  OpenedActor: { type: Schema.String, key: Schema.String },
  /** `x` on Agent with a prompt running: the Interrupt dialog, naming them and their spend (`spendText`). */
  RequestedInterrupt: { prompts: Schema.Array(Schema.String), tools: Schema.Array(Schema.String), spend: Schema.String },
  /** What the tab shows, for the frame's key hints (only with `tells`). */
  Shown: Shown.fields
})

export const ActorTabsModel = Schema.Struct({
  cursor: Schema.Number,
  view: Schema.Literals(["chart", "list"]),
  /** The tool call expanded on Agent (its entry's id), if any. */
  open: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  told: Schema.optional(Shown),
  card: Schema.optional(Schema.Struct({ width: Schema.optional(Schema.Number), ch: Schema.optional(Schema.Number), head: Schema.optional(Schema.Number) }))
})
export type ActorTabsModel = typeof ActorTabsModel.Type

export const ActorTabsProps = Schema.Struct({
  tab: Tab207, type: Schema.String, key: Schema.String, active: Schema.Boolean,
  detail: ActorDetail,
  /** The connection's provider, where it is known: Cluster's timers are not in its inspect (#263). */
  provider: Schema.optional(Provider),
  /** The item it opens at (the detail's trouble: a late timer). */
  focus: Schema.optional(Schema.String),
  /** The time the detail was read at, for a timer's lateness. */
  now: Schema.Number,
  tells: Schema.optional(Schema.Boolean)
})
export type ActorTabsProps = typeof ActorTabsProps.Type

// ---------------------------------------------------------------- the readers of what Shem does not serve yet

/**
 * What a reader answers while Shem serves no route for it: the ticket that adds one. Each degraded part of the tabs
 * reads through its own reader (`LoadModes`, `LoadGraph`, and `LoadSpend` until ticket 551 swapped its layer), so the
 * follow-up that lands a route swaps that reader's layer (and widens its answer) and nothing else.
 */
export const Unserved = Schema.TaggedStruct("Unserved", { ticket: Schema.Number })
export type Unserved = typeof Unserved.Type
/** The tickets adding the routes: a type's modes and transitions. (A harness's spend, #513, is served: `LoadSpend`
 *  reads it, ticket 551; a type's static graph, #512, too: `LoadGraph` reads it, ticket 550.) */
export const ROUTE_TICKETS = { modes: 511 } as const

/** A type's modes and transitions, from its definition: not served yet (#511). */
export class LoadModes extends Query.Service<LoadModes>()("shem-console/LoadModes", { args: { type: Schema.String }, success: Unserved, error: ShemError, staleTime: "1 hour" }) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.succeed(Unserved.make({ ticket: ROUTE_TICKETS.modes }))))
}
/** A type's static graph (ticket 550, from Shem's 512): `GET /<actor>?permissions` through the core client, the
 *  functions, calls, creates and core its implementation declares. It wakes no actor. A router that does not host the
 *  type fails unsupported (501, with `instead`), an unknown type not-found, an older Shem bad-answer. */
export class LoadGraph extends Query.Service<LoadGraph>()("shem-console/LoadGraph", { args: { type: Schema.String }, success: Permissions, error: ShemError, staleTime: "1 hour" }) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return ({ type }) => client.permissions(type)
  }))
}
/** What the static graph reader said, once it has: the type's graph, or why it could not be read. */
export type GraphReading = { readonly _tag: "Graph"; readonly permissions: Permissions } | { readonly _tag: "Failed"; readonly error: ShemError }
/**
 * A harness actor's spend (ticket 551, from Shem's 513): its inspect's `spend`, read through the core client. A loop
 * harness answers its model steps against its `maxSteps`, one entry per running prompt (none while it is idle); an
 * actor with no `spend` key is no loop harness, so it has no step budget. Its args carry the detail's turn, so it
 * reads again as the detail does (a step is a turn).
 */
export const SpendReading = Schema.Union([
  Schema.TaggedStruct("Steps", { limit: Schema.Number, prompts: Schema.Array(Schema.Struct({ handle: Schema.String, steps: Schema.Number })) }),
  Schema.TaggedStruct("NoBudget", {})
])
export type SpendReading = typeof SpendReading.Type
/** What an inspect says of the actor's spend. */
export const spendOf = (d: Pick<ActorDetail, "spend">): SpendReading =>
  d.spend === undefined ? { _tag: "NoBudget" } : { _tag: "Steps", limit: d.spend.limit, prompts: d.spend.prompts }
export class LoadSpend extends Query.Service<LoadSpend>()("shem-console/LoadSpend", { args: { type: Schema.String, key: Schema.String, turn: Schema.Number }, success: SpendReading, error: ShemError, staleTime: "1 second" }) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return ({ type, key }) => Effect.map(client.inspect(type, key), spendOf)
  }))
}
/** What each reader has answered, once it has. */
export type Readings = { readonly modes?: Unserved | undefined; readonly graph?: GraphReading | undefined; readonly spend?: SpendReading | undefined }
type Result = { readonly _tag: string; readonly value?: unknown; readonly cause?: { readonly reasons?: ReadonlyArray<{ readonly _tag: string; readonly error?: unknown }> } } | undefined
const answered = <A>(r: Result): A | undefined => r !== undefined && r._tag === "Success" ? r.value as A : undefined
/** The reader's failure, as Shem said it (a defect is no answer: it stays unread). */
const failedWith = (r: Result): ShemError | undefined => {
  const e = r !== undefined && r._tag === "Failure" ? r.cause?.reasons?.find((x) => x._tag === "Fail")?.error : undefined
  return e instanceof ShemError ? e : undefined
}
const graphReading = (r: Result): GraphReading | undefined => {
  const permissions = answered<Permissions>(r)
  if (permissions !== undefined) return { _tag: "Graph", permissions }
  const error = failedWith(r)
  return error === undefined ? undefined : { _tag: "Failed", error }
}
export const readingsOf = (q: { readonly modes?: Result; readonly graph?: Result; readonly spend?: Result }): Readings =>
  ({ modes: answered<Unserved>(q.modes), graph: graphReading(q.graph), spend: answered<SpendReading>(q.spend) })

/** A prompt's steps of the limit, as `shem inspect` prints them (`3 of 16 steps`); at the limit it says so in text
 *  (`16 of 16 steps · at limit`, ticket 557), as colour alone is no signal. */
export const stepsOf = (steps: number, limit: number): string => steps >= limit ? `${T.agent.steps(steps, limit)} · ${T.agent.atLimit}` : T.agent.steps(steps, limit)
/** The spend as one line, for the Interrupt dialog's SPEND row: until the reader answers, that it is reading; no
 *  step budget for an actor that is no loop harness; the one running prompt's steps, or each one's by its handle. */
export const spendText = (spend: SpendReading | undefined): string => {
  if (spend === undefined) return T.agent.reading
  if (spend._tag === "NoBudget") return T.agent.noBudget
  if (spend.prompts.length === 0) return T.agent.idle(spend.limit)
  if (spend.prompts.length === 1) return stepsOf(spend.prompts[0]!.steps, spend.limit)
  // (joined by "; ", as each prompt's own text may hold " · at limit", ticket 557)
  return spend.prompts.map((p) => `${p.handle}: ${stepsOf(p.steps, spend.limit)}`).join("; ")
}
/** The Agent tab's budget bars: one per running prompt, named by its handle, its steps of the limit. */
export interface BudgetBar { readonly handle: string; readonly steps: number; readonly limit: number; readonly text: string; readonly percent: number; readonly atLimit: boolean }
export const budgetBarsOf = (spend: SpendReading | undefined): ReadonlyArray<BudgetBar> =>
  spend === undefined || spend._tag === "NoBudget" ? [] : spend.prompts.map((p) => ({
    handle: p.handle, steps: p.steps, limit: spend.limit, text: stepsOf(p.steps, spend.limit), atLimit: p.steps >= spend.limit,
    percent: spend.limit <= 0 ? 100 : Math.min(100, Math.max(0, Math.round((p.steps / spend.limit) * 100)))
  }))

// ---------------------------------------------------------------- the content

/** One of the actor's modes as inspected: its name, how deep it sits (a mode within a mode) and its state. */
export interface ModeNode { readonly name: string; readonly depth: number }
export const modesOf = (d: ActorDetail): ReadonlyArray<ModeNode> => {
  const out: Array<ModeNode> = []
  for (let m: ActorDetail["mode"] | undefined = d.mode, depth = 0; m !== null && m !== undefined; m = m.mode, depth++) out.push({ name: m.name, depth })
  return out
}

/** A timer row: its due time, what it runs, its reference where it can be cancelled, and how late it is. */
export interface TimerRow {
  readonly id: string; readonly due: string; readonly what: string; readonly timer: string | null; readonly lateMs: number | null
}
export const timerRowsOf = (d: ActorDetail, now: number): ReadonlyArray<TimerRow> => timersOf(d).map((t) => {
  const late = now - Date.parse(t.at)
  return { id: timerItem(t), due: t.at, what: t.method ?? t.wire, timer: t.timer ?? null, lateMs: Number.isFinite(late) && late > OVERDUE_MARGIN ? late : null }
})

/** A neighbour: who, how (it calls them, serves them, or sends to them), and the handle or wire it goes by. */
export interface Neighbour { readonly id: string; readonly who: string; readonly how: "calls" | "serves" | "sends"; readonly via: string }
export const neighboursOf = (d: ActorDetail): ReadonlyArray<Neighbour> => [
  ...requestsOf(d).map((r): Neighbour => ({ id: `c:${r.handle}`, who: r.target, how: "calls", via: r.handle })),
  ...servingOf(d).map((s): Neighbour => ({ id: `s:${s.handle}`, who: s.caller, how: "serves", via: s.handle })),
  ...outboxOf(d).map((o, i): Neighbour => ({ id: `o:${i}`, who: o.to, how: "sends", via: o.wire }))
]

/** An entry of a harness's transcript (`Model.Entry`), as the tab lists it. */
export interface Entry {
  readonly id: string
  readonly role: "user" | "assistant" | "tool" | "summary"
  readonly text: string
  /** An assistant's tool calls: each one's name and argument. */
  readonly calls: ReadonlyArray<{ readonly id: string; readonly name: string; readonly argument: string }>
  /** A tool result's name and whether it failed. */
  readonly tool: { readonly name: string; readonly failed: boolean } | null
}
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v)
const text = (v: unknown) => typeof v === "string" ? v : JSON.stringify(v ?? null)
/** Whether the actor is a harness: its state has the harness's `instructions` and `history` (Harness.ts's RootState). */
export const isHarness = (d: ActorDetail): boolean => isRecord(d.state) && typeof d.state.instructions === "string" && Array.isArray(d.state.history)
export const transcriptOf = (d: ActorDetail): ReadonlyArray<Entry> => {
  if (!isHarness(d)) return []
  return ((d.state as Record<string, unknown>).history as ReadonlyArray<unknown>).flatMap((e, i): ReadonlyArray<Entry> => {
    if (!isRecord(e)) return []
    const id = `e${i}`
    switch (e.role) {
      case "user": case "summary": return [{ id, role: e.role, text: text(e.text), calls: [], tool: null }]
      case "assistant": {
        const calls = Array.isArray(e.calls) ? e.calls.filter(isRecord).map((c, j) => ({ id: `${id}.${j}`, name: text(c.name), argument: text(c.input ?? c.argument ?? null) })) : []
        return [{ id, role: "assistant", text: text(e.text), calls, tool: null }]
      }
      case "tool": return [{ id, role: "tool", text: text(e.result), calls: [], tool: { name: text(e.name), failed: e.failed === true } }]
      default: return []
    }
  })
}
/** The prompts a harness is running (its `prompt` invocations), and the calls it holds for them (tools, model steps). */
export const runningOf = (d: ActorDetail) => ({
  prompts: servingOf(d).filter((s) => s.method === "prompt").map((s) => s.handle),
  tools: requestsOf(d).map((r) => r.target)
})

/** How many rows the tab's cursor moves over. */
const rowsIn = (p: Pick<ActorTabsProps, "tab" | "detail" | "now">): number => {
  switch (p.tab) {
    case "modes": return modesOf(p.detail).length
    case "timers": return timerRowsOf(p.detail, p.now).length
    case "outbox": return outboxOf(p.detail).length
    case "graph": return neighboursOf(p.detail).length
    case "agent": return transcriptOf(p.detail).length
  }
}

/** What the tab shows, as the frame's hints need it (decision 1230). */
export const tabShownOf = (p: Pick<ActorTabsProps, "tab" | "detail" | "now">, model: ActorTabsModel): Shown => {
  const rows = rowsIn(p)
  return p.tab === "agent" ? { rows, running: runningOf(p.detail).prompts.length > 0 } : p.tab === "modes" ? { rows, steps: model.view === "list" ? 1 : 0 } : { rows }
}

// ---------------------------------------------------------------- the Logic

const clamp = (n: number, size: number) => size === 0 ? 0 : Math.min(size - 1, Math.max(0, n))

export const actorTabsInit = (p: Pick<ActorTabsProps, "tab" | "detail" | "now" | "focus">): ActorTabsModel => {
  const at = p.tab === "timers" && p.focus !== undefined ? timerRowsOf(p.detail, p.now).findIndex((t) => t.id === p.focus) : -1
  return { cursor: Math.max(0, at), view: "chart", open: null, note: null }
}

type Step = { readonly model: ActorTabsModel; readonly opened?: { readonly type: string; readonly key: string }; readonly interrupt?: { readonly prompts: ReadonlyArray<string>; readonly tools: ReadonlyArray<string> } }

export const reduceTabs = (p: ActorTabsProps, model: ActorTabsModel, message: ActorTabsMessage): Step => {
  const base = { ...model, note: null }
  const size = rowsIn(p)
  const open = (m: ActorTabsModel): Step => {
    if (p.tab === "graph") {
      const n = neighboursOf(p.detail)[m.cursor]
      if (n === undefined) return { model: m }
      const actor = actorOf(n.who)
      return actor === undefined ? { model: { ...m, note: T.graph.notAnActor(n.who) } } : { model: m, opened: actor }
    }
    if (p.tab === "agent") {
      const e = transcriptOf(p.detail)[m.cursor]
      return e === undefined || e.calls.length === 0 ? { model: m } : { model: { ...m, open: m.open === e.id ? null : e.id } }
    }
    return { model: m }
  }
  switch (message._tag) {
    case "MovedCursor": return { model: { ...base, cursor: clamp(model.cursor + message.by, size) } }
    case "ToggledView": return { model: p.tab === "modes" ? { ...base, view: model.view === "chart" ? "list" : "chart" } : base }
    case "RequestedOpen": return open(base)
    case "PickedRow": return open({ ...base, cursor: clamp(message.index, size) })
    case "RequestedX": {
      if (p.tab === "timers") {
        const t = timerRowsOf(p.detail, p.now)[model.cursor]
        return { model: t === undefined ? base : { ...base, note: t.timer === null ? T.timers.cannotWhy : T.timers.cancelOff } }
      }
      if (p.tab === "agent") {
        const r = runningOf(p.detail)
        return r.prompts.length === 0 ? { model: { ...base, note: T.agent.nothing } } : { model: base, interrupt: r }
      }
      return { model: base }
    }
    case "Changed": return { model: { ...model, cursor: clamp(model.cursor, size) } }
    case "MeasuredCard": {
      const { _tag: _, ...m } = message
      const card: { width?: number | undefined; ch?: number | undefined; head?: number | undefined } = { ...model.card }
      for (const k of ["width", "ch", "head"] as const) if (m[k] !== undefined && m[k] > 0) card[k] = m[k]
      return { model: { ...model, card } }
    }
  }
}

export const ActorTabsLogic = Component.define({
  name: "ActorTabs",
  props: ActorTabsProps,
  model: ActorTabsModel,
  message: ActorTabsMessage,
  events: ActorTabsEvents,
  queries: {
    modes: { query: LoadModes, args: ({ props }) => ({ type: props.type }) },
    graph: { query: LoadGraph, args: ({ props }) => ({ type: props.type }) },
    spend: { query: LoadSpend, args: ({ props }) => ({ type: props.type, key: props.key, turn: props.detail.turn }) }
  }
}).logic({
  init: ($) => actorTabsInit($.props),
  onPropsChange: () => ActorTabsMessage.Changed(),
  update: ($, message) => {
    const step = reduceTabs($.props, $.model, message)
    let next = step.model
    const shown = tabShownOf($.props, next)
    const tell = $.props.tells === true && (next.told === undefined || !same(shown, next.told))
    if (tell) next = { ...next, told: shown }
    let out = $.set(next)
    if (step.opened !== undefined) out = out.emit(ActorTabsEvents.OpenedActor(step.opened))
    if (step.interrupt !== undefined) {
      const spend = readingsOf($.queries as never).spend
      out = out.emit(ActorTabsEvents.RequestedInterrupt({ ...step.interrupt, spend: spendText(spend) }))
    }
    if (tell) out = out.emit(ActorTabsEvents.Shown(shown))
    return out
  }
})

// ---------------------------------------------------------------- the key hints

/** What each of the tabs' keys needs (decision 1230). */
export const TAB_NEEDS: ReadonlyArray<readonly [string, (s: Shown) => boolean]> = [
  [A.move, (s) => s.rows > 1], [A.open, (s) => s.rows > 0]
]
/** A tab's hints for what it shows, then the detail's own. Timers' `x` shows disabled with its reason (#216); Agent's
 *  only while a prompt runs. */
export const tabHints = (tab: Tab207, shown: Shown, detail: ReadonlyArray<readonly [string, string]>): ReadonlyArray<readonly [string, string]> => {
  const K = copy.keys
  const own = tab === "modes" ? ((shown.steps ?? 0) > 0 ? K.modesList : K.modes)
    : tab === "timers" ? K.timers.filter(([k]) => k !== A.cancel || shown.rows > 0)
    : tab === "outbox" ? K.outbox : tab === "graph" ? K.graph
    : K.agent.filter(([k]) => k !== A.interrupt || shown.running === true)
  return [...offered<readonly [string, string]>(own, shown, TAB_NEEDS), ...detail]
}
/** The hints each tab shows disabled, and why. */
export const TAB_OFF_HINTS: Readonly<Record<Tab207, Readonly<Record<string, { readonly short: string; readonly why: string }>>>> = {
  modes: {}, outbox: {}, graph: {}, agent: {},
  timers: { [A.cancel]: { short: T.timers.cancelOffShort, why: T.timers.cancelOff } }
}

// ---------------------------------------------------------------- the screens, as data

interface Row { readonly id: string; readonly index: number; readonly cells: ReadonlyArray<string>; readonly focused: boolean }

const TIMER_COLUMNS = (L: ReadonlyArray<string>): ReadonlyArray<Column> => [
  { id: "due", label: L[0] ?? "", drop: null }, { id: "what", label: L[1] ?? "", drop: null, wraps: true },
  { id: "timer", label: L[2] ?? "", drop: null, wraps: true }, { id: "late", label: L[3] ?? "", drop: 1 },
  { id: "cancel", label: L[4] ?? "", drop: null, want: CANCEL_CELLS }
]
/** The cells a timer's Cancel button, or its "can't cancel", takes. */
export const CANCEL_CELLS = 12
const OUTBOX_COLUMNS = (L: ReadonlyArray<string>): ReadonlyArray<Column> => [{ id: "to", label: L[0] ?? "", drop: null, wraps: true }, { id: "wire", label: L[1] ?? "", drop: null }]
const GRAPH_COLUMNS = (L: ReadonlyArray<string>): ReadonlyArray<Column> =>
  [{ id: "who", label: L[0] ?? "", drop: null, wraps: true }, { id: "how", label: L[1] ?? "", drop: null }, { id: "via", label: L[2] ?? "", drop: 1, wraps: true }]

/** The Graph tab's static part: its caption, the four kinds of edges in order (each its label, the names it reaches,
 *  or the words saying it declares none), and a note while it is read or where it cannot be (`tone` gold for a
 *  router that does not host the type, rose for an unknown type or an older Shem). */
export interface StaticGraph {
  readonly caption: string
  readonly kinds: ReadonlyArray<{ readonly kind: PermissionKind; readonly label: string; readonly names: ReadonlyArray<string>; readonly none: string | null }>
  readonly note: { readonly text: string; readonly tone: "muted" | "gold" | "rose" } | null
}

/** The static graph as the Graph tab draws it, from what its reader said (`undefined`: not answered yet). */
export const staticGraphOf = (type: string, reading: GraphReading | undefined): StaticGraph => {
  const S = T.graph.statics
  const caption = S.caption(type)
  if (reading === undefined) return { caption, kinds: [], note: { text: S.reading, tone: "muted" } }
  if (reading._tag === "Failed") {
    const e = reading.error
    return {
      caption, kinds: [],
      note: e.kind === "unsupported" ? { text: S.notHosted(e.message), tone: "gold" }
        : e.kind === "not-found" ? { text: S.unknownType(type), tone: "rose" }
        : e.kind === "bad-answer" ? { text: S.olderShem, tone: "rose" }
        : { text: S.failed(e.message), tone: "rose" }
    }
  }
  return {
    caption, note: null,
    kinds: PERMISSION_KINDS.map((kind) => {
      const names = reading.permissions[kind]
      return { kind, label: S.kinds[kind], names, none: names.length === 0 ? S.none(kind) : null }
    })
  }
}

export type TabScreen =
  | { readonly _tag: "Modes"; readonly degraded: ReadonlyArray<string>; readonly view: "chart" | "list"; readonly toggle: { readonly chart: string; readonly list: string }
      readonly nodes: ReadonlyArray<ModeNode & { readonly focused: boolean }>; readonly path: { readonly caption: string; readonly rows: ReadonlyArray<{ readonly mode: string; readonly when: string }> }; readonly empty: string | null }
  | { readonly _tag: "Timers"; readonly degraded: ReadonlyArray<string>; readonly table: Fitted<Row & { readonly cancel: "off" | "none"; readonly late: boolean; readonly due: string }>
      readonly cancel: { readonly label: string; readonly off: string; readonly cannot: string; readonly cannotWhy: string }; readonly empty: string | null }
  | { readonly _tag: "Outbox"; readonly degraded: ReadonlyArray<string>; readonly table: Fitted<Row>; readonly empty: string | null }
  | { readonly _tag: "Graph"; readonly degraded: ReadonlyArray<string>; readonly self: string; readonly table: Fitted<Row & { readonly opens: boolean }>; readonly empty: string | null
      /** The type's static graph (ticket 550): each kind of edge its implementation declares, labelled by its kind; or,
       *  while it is read or where it cannot be, what stands in for it. */
      readonly statics: StaticGraph }
  | { readonly _tag: "Agent"; readonly degraded: ReadonlyArray<string>; readonly harness: boolean; readonly caption: string; readonly sub: string
      readonly entries: ReadonlyArray<Entry & { readonly index: number; readonly focused: boolean; readonly expanded: boolean; readonly who: string; readonly callLabels: ReadonlyArray<string> }>
      readonly running: string | null; readonly tools: { readonly caption: string; readonly items: ReadonlyArray<string> }
      readonly budget: { readonly caption: string; readonly text: string | null; readonly why: string | null; readonly bars: ReadonlyArray<BudgetBar> }; readonly interrupt: { readonly label: string; readonly key: string; readonly live: boolean }
      readonly empty: string | null }

/** What the list of a tab's degraded parts is labelled (the same on every tab). */
export const DEGRADED_LABEL = T.asInspected
export const tabScreenOf = (p: Pick<ActorTabsProps, "tab" | "type" | "key" | "detail" | "provider" | "now">, model: ActorTabsModel, readings: Readings = {}): TabScreen & { readonly note: string | null } => {
  const d = p.detail, note = model.note
  // (what a reader says is missing; until it answers, the ticket it will name)
  const missing = (r: Unserved | undefined, ticket: number) => r?.ticket ?? ticket
  switch (p.tab) {
    case "modes": {
      const nodes = modesOf(d)
      return {
        _tag: "Modes", note, degraded: [T.modes.degraded.definition(missing(readings.modes, ROUTE_TICKETS.modes)), T.modes.degraded.path], view: model.view,
        toggle: { chart: T.modes.chart, list: T.modes.list },
        nodes: nodes.map((n, i) => ({ ...n, focused: i === nodes.length - 1 })),
        path: { caption: T.modes.listCaption(nodes.length), rows: nodes.map((n) => ({ mode: n.depth === 0 ? n.name : `${T.modes.nested} ${nodes[n.depth - 1]!.name}: ${n.name}`, when: T.modes.now(d.turn) })) },
        empty: nodes.length === 0 ? T.modes.none : null
      }
    }
    case "timers": {
      const rows = timerRowsOf(d, p.now)
      return {
        _tag: "Timers", note, degraded: traitsOf(p.provider).inspectsTimers ? [] : [T.timers.cluster],
        table: fitTable(TIMER_COLUMNS(T.timers.columns), rows.map((t, i) => ({
          id: t.id, index: i, cells: [whenOf(t.due, p.now), t.what, t.timer ?? "", t.lateMs === null ? "" : copy.actor.late(t.lateMs), ""], due: t.due, focused: model.cursor === i,
          cancel: t.timer === null ? "none" as const : "off" as const, late: t.lateMs !== null
        })), model.card),
        cancel: { label: T.timers.cancel, off: T.timers.cancelOff, cannot: T.timers.cannot, cannotWhy: T.timers.cannotWhy },
        empty: rows.length === 0 ? T.timers.none : null
      }
    }
    case "outbox": {
      const rows = outboxOf(d)
      return {
        _tag: "Outbox", note, degraded: [],
        table: fitTable(OUTBOX_COLUMNS(T.outbox.columns), rows.map((o, i) => ({ id: String(i), index: i, cells: [o.to, o.wire], focused: model.cursor === i })), model.card),
        empty: rows.length === 0 ? T.outbox.none : null
      }
    }
    case "graph": {
      const rows = neighboursOf(d)
      return {
        // (ticket 550: the static graph is read from Shem, so nothing here is degraded; it stands beside the neighbours)
        _tag: "Graph", note, degraded: [], self: `${p.type} ${p.key}`, statics: staticGraphOf(p.type, readings.graph),
        table: fitTable(GRAPH_COLUMNS(T.graph.columns), rows.map((n, i) => {
          const a = actorOf(n.who)
          return { id: n.id, index: i, cells: [a === undefined ? n.who : `${a.type} ${a.key}`, T.graph[n.how], n.via], focused: model.cursor === i, opens: a !== undefined }
        }), model.card),
        empty: rows.length === 0 ? T.graph.none : null
      }
    }
    case "agent": {
      const harness = isHarness(d), entries = transcriptOf(d), r = runningOf(d)
      return {
        _tag: "Agent", note, harness, degraded: harness ? [T.agent.runningNote] : [],
        caption: T.agent.transcript, sub: T.agent.entries(entries.length),
        entries: entries.map((e, i) => ({ ...e, index: i, focused: model.cursor === i, expanded: model.open === e.id, who: e.tool === null ? T.agent.roles[e.role] : `${T.agent.roles.tool} ${e.tool.name}${e.tool.failed ? ` · ${T.agent.failed}` : ""}`,
          callLabels: e.calls.map((c) => T.agent.toolCall(c.name)) })),
        running: r.prompts.length === 0 ? null : T.agent.running(r.prompts.length),
        tools: { caption: T.agent.tools, items: r.tools.length === 0 ? [T.agent.noTools] : r.tools },
        // (a bar per running prompt; else one line: reading, idle, or no step budget with why)
        budget: {
          caption: T.agent.budget, bars: budgetBarsOf(readings.spend),
          text: readings.spend?._tag === "Steps" && readings.spend.prompts.length > 0 ? null : spendText(readings.spend),
          why: readings.spend?._tag === "NoBudget" ? T.agent.noBudgetWhy : null
        },
        interrupt: { label: T.agent.interrupt, key: A.interrupt, live: r.prompts.length > 0 },
        empty: !harness ? T.agent.notHarness : entries.length === 0 ? T.agent.empty : null
      }
    }
  }
}
