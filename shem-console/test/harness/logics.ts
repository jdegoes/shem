// The core harness app (ticket 330, decision 916): every core Logic by name, with the props a bare view mounts it
// with and the core key table that drives it, and the harness's own Logic, a picker of those names. Host-free: the
// bare views are in web.ts (effect/ui/html) and tui.ts (@effect/ui-opentui). Built only into the test build: nothing
// under src/ imports this folder.
//
// A core ticket (#190, #199, #266, #275, #276, #277) adds its Logic here, so its system test opens it by name on each
// host before any screen uses it (`test/system/web/core-<topic>.walk.ts`, `test/system/tui/core-<topic>.frames.ts`).
import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { ActorDetailLogic } from "../../src/core/actor-detail.ts"
import { ActorListLogic } from "../../src/core/actor-list.ts"
import { ConsoleLogic } from "../../src/core/console.ts"
import { land } from "../../src/core/routes.ts"
import { EventTailLogic } from "../../src/core/event-tail.ts"
import { detailKeys, frameKeys, listKeys, liveKeys, queryKeys, type Row, stateKeys, tailKeys } from "../../src/core/keys.ts"
import { liveScreen, LiveViewLogic } from "../../src/core/live-view.ts"
import { QueryBarLogic, QueryBarMessage, queryBarScreen } from "../../src/core/query-bar.ts"

export interface Entry {
  readonly name: string
  readonly logic: any
  /** The props a bare view mounts the Logic with, from the harness's parameters (a URL's query, argv). */
  readonly props: (params: Readonly<Record<string, string>>) => unknown
  readonly keys: ReadonlyArray<Row<unknown>>
  /** The Logic's queries, by name, which the bare views print beside its model. */
  readonly queries?: ReadonlyArray<string>
  /** A text field the bare view shows, bound to the model: its label, its value, and the Message a change sends. */
  readonly input?: { readonly label: string; readonly value: (model: any) => string; readonly message: (text: string) => unknown }
  /** The view model a host draws from the model (a core `...Screen` function), which the bare views print too, with
   *  the queries as they print them. */
  readonly screen?: (model: any, props: any, queries: Record<string, any>) => unknown
}

const size = (params: Readonly<Record<string, string>>) => ({ rows: Number(params.rows ?? 12), width: Number(params.width ?? 100) })

export const ENTRIES = [
  {
    // (ticket 200: `provider` the connection's, for the cost notice; no screen, so its model alone is printed, the
    //  same fields on both hosts for parity)
    name: "ActorList", logic: ActorListLogic, keys: listKeys,
    props: (p) => ({ active: true, connection: "local", ...(p.provider === undefined ? {} : { provider: p.provider }), ...size(p) })
  },
  {
    name: "ActorDetail", logic: ActorDetailLogic, keys: [...detailKeys, ...stateKeys], queries: ["detail"],
    props: (p) => ({ type: p.type ?? "counter", key: p.key ?? "", active: true, ...size(p) })
  },
  {
    name: "EventTail", logic: EventTailLogic, keys: tailKeys,
    props: (p) => ({ scope: { ...(p.actor === undefined ? {} : { actor: p.actor }), ...(p.key === undefined ? {} : { key: p.key }) }, active: true, ...size(p) })
  },
  {
    // (ticket 199: `q` the query it opens with, `types` the connection's, `limit` the most it reads)
    name: "QueryBar", logic: QueryBarLogic, keys: queryKeys,
    props: (p) => ({ text: p.q ?? "", types: (p.types ?? "counter,cart").split(","), ...(p.limit === undefined ? {} : { limit: Number(p.limit) }), active: true, ...size(p) }),
    input: { label: "query", value: (m) => m.text, message: (text) => QueryBarMessage.ChangedText({ text }) },
    // (compact, so a terminal line holds each field whole: the options' labels, each row's type, key and turn, the
    //  key so parity ties each row to its actor)
    screen: (m, props) => {
      const s = queryBarScreen(m, props, Date.now())
      return { ...s, completion: s.completion.map((o) => o.label), rows: s.rows.map((r) => `${r.type} ${r.key} ${r.turn}`) }
    }
  },
  {
    // (ticket 275: one actor followed live; `pollable` whether the connection may be polled ("false" where each
    //  inspect wakes the actor, as on Golem: a capability, ticket 197), `every` a poll's interval in ms)
    name: "LiveView", logic: LiveViewLogic, keys: liveKeys, queries: ["detail", "counts"],
    props: (p) => ({
      type: p.type ?? "counter", key: p.key ?? "", active: true, ...size(p),
      ...(p.pollable === undefined ? {} : { pollable: p.pollable !== "false" }),
      ...(p.every === undefined ? {} : { budget: { readsPerMinute: 600, everyMs: Number(p.every), longestMs: 60_000 } })
    }),
    // (compact: the indicator, the detail's turn and the counts, each a terminal line whole)
    screen: (m, _props, q) => ({ ...liveScreen(m), turn: q.detail?.value?.turn ?? null, counts: q.counts?.value?.byType ?? null })
  },
  {
    name: "Console", logic: ConsoleLogic, keys: frameKeys.filter((k) => k.key !== "escape"),
    // (`path` is a deep link; `names` the connections it may name, the first the default: each the same server)
    props: (p) => {
      const names = (p.names ?? "local").split(",")
      const connections = names.map((name) => ({ name, url: "http://127.0.0.1", types: [], production: false }))
      const { start, connection, note } = land(p.path, connections as [typeof connections[number], ...typeof connections])
      return { start, connection, note, width: Number(p.width ?? 100), height: Number(p.height ?? 30) }
    }
  }
] as const satisfies ReadonlyArray<Entry>

export type LogicName = typeof ENTRIES[number]["name"]
export const NAMES: ReadonlyArray<LogicName> = ENTRIES.map((e) => e.name)

export const entryOf = (name: string): Entry => {
  const e = ENTRIES.find((x) => x.name === name)
  if (e === undefined) throw new Error(`the harness has no Logic "${name}": ${NAMES.join(", ")}`)
  return e
}

export const HarnessMessage = UiSchema.TaggedEnum({
  MovedCursor: { by: Schema.Number },
  OpenedLogic: {},
  ClosedLogic: {}
})
export type HarnessMessage = typeof HarnessMessage.Type

export const HarnessModel = Schema.Struct({ cursor: Schema.Number, open: Schema.NullOr(Schema.String) })
export type HarnessModel = typeof HarnessModel.Type

export const reduce = (model: HarnessModel, message: HarnessMessage): HarnessModel => {
  switch (message._tag) {
    case "MovedCursor": return model.open !== null ? model : { ...model, cursor: Math.min(Math.max(0, model.cursor + message.by), NAMES.length - 1) }
    case "OpenedLogic": return model.open !== null ? model : { ...model, open: NAMES[model.cursor]! }
    case "ClosedLogic": return { ...model, open: null }
  }
}

/** The picker's keys, in the core's key names. */
export const pickerKeys: ReadonlyArray<Row<HarnessMessage>> = [
  { key: "down", message: HarnessMessage.MovedCursor({ by: 1 }) },
  { key: "j", message: HarnessMessage.MovedCursor({ by: 1 }) },
  { key: "up", message: HarnessMessage.MovedCursor({ by: -1 }) },
  { key: "k", message: HarnessMessage.MovedCursor({ by: -1 }) },
  { key: "enter", message: HarnessMessage.OpenedLogic() }
]
export const closeKeys: ReadonlyArray<Row<HarnessMessage>> = [{ key: "escape", message: HarnessMessage.ClosedLogic() }]

/** The harness: a list of the core's Logics; Enter mounts the one under the cursor in the bare view, Esc closes it.
 *  `open` names one to mount at once (a URL's `?logic=`, argv's `--logic`). */
export const HarnessLogic = Component.define({
  name: "Harness",
  props: Schema.Struct({ open: Schema.NullOr(Schema.String), params: Schema.Record(Schema.String, Schema.String) }),
  model: HarnessModel,
  message: HarnessMessage
}).logic({
  init: ($) => ({ cursor: 0, open: $.props.open !== null && NAMES.includes($.props.open as LogicName) ? $.props.open : null }),
  update: ($, message) => reduce($.model, message)
})

/** A model as the bare views print it: JSON, with a long list shortened so a frame stays readable. */
export const printable = (model: unknown): string =>
  JSON.stringify(model, (_k, v) => Array.isArray(v) && v.length > 20 ? [...v.slice(0, 20), `… ${v.length - 20} more`] : v, 2)

/** A model as the terminal's bare view prints it: a line per field, its value as compact JSON (cut to the width). */
export const fieldLines = (model: unknown): ReadonlyArray<string> =>
  model !== null && typeof model === "object"
    ? Object.entries(model).map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    : [JSON.stringify(model)]

/** The queries of `entry` as the bare views print them, from a view's `h.queries`. */
export const printableQueries = (entry: Entry, queries: any): Record<string, unknown> =>
  Object.fromEntries((entry.queries ?? []).map((name) => [name, printableQuery(queries?.[name])]))

/** A query's result as the bare views print it: its tag, and its value or its error's message. */
export const printableQuery = (result: any): unknown =>
  result === undefined ? undefined
    : result._tag === "Success" ? { _tag: "Success", value: result.value }
    : result._tag === "Failure" ? { _tag: "Failure", error: String(result.cause?.reasons?.find((r: any) => r._tag === "Fail")?.error?.message ?? "failed") }
    : { _tag: result._tag }
