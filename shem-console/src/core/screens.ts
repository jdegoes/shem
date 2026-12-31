/**
 * What each screen shows, as data: the view models both hosts draw. A host's view maps one of these onto its own
 * elements (table cells on the web, lines in the terminal) and adds nothing of its own but layout and colour, so the
 * screens say the same on both hosts (test/unit/package-boundary.test.ts measures how little is host-specific).
 */
import type { AsyncResult } from "effect/reactivity"
import type { ConnectionState } from "./atoms.ts"
import { cursorIndex, type ActorListModel } from "./actor-list.ts"
import type { ActorDetailModel, Tab } from "./actor-detail.ts"
import { copy } from "./copy.ts"
import type { ActorDetail, ShemError } from "./domain.ts"
import type { EventTailModel } from "./event-tail.ts"
import { actorCells, eventCells, modeWords, stateLines, windowOf } from "./layout.ts"

export interface Row {
  /** Stable across renders: a host keys the row's element by it. */
  readonly id: string
  readonly cells: ReadonlyArray<string>
  readonly selected: boolean
  /** The row's status, for its colour: `ok`, `defect` (an error or defect end), or none. */
  readonly tone: "ok" | "defect" | null
}

export interface Table {
  readonly columns: ReadonlyArray<string>
  /** Only the rows the viewport shows (virtualised). */
  readonly rows: ReadonlyArray<Row>
  /** The row numbers shown, `[start, end)`, of `total`. */
  readonly start: number
  readonly total: number
}

export interface ListScreen {
  readonly table: Table
  /** "N new · show", while rows wait. */
  readonly banner: string | null
  /** The empty, loading or failed state, in place of the table. */
  readonly placeholder: string | null
  /** A reload that failed while rows were shown: what failed, above the rows kept (stale). */
  readonly stale: string | null
  readonly count: string
}

export const listScreen = (model: ActorListModel, now: number): ListScreen => {
  const cursor = cursorIndex(model)
  const { start, end } = windowOf(model.rows.length, cursor, model.viewport)
  const rows = model.rows.slice(start, end).map((r, i): Row => ({
    id: `${r.type}\u0000${r.key}`,
    cells: actorCells(r, now),
    selected: start + i === cursor,
    tone: null
  }))
  // (a reload that failed keeps the rows it had, stale, with the failure in the banner: ticket 336)
  const stale = model.error !== null && model.rows.length > 0
  const placeholder = model.error !== null && !stale ? copy.failed(model.error)
    : !model.loaded ? copy.list.loading
    : model.rows.length === 0 ? copy.list.empty
    : null
  return {
    table: { columns: copy.list.columns, rows, start, total: model.rows.length },
    banner: model.pending.length === 0 ? null : copy.list.newRows(model.pending.length),
    stale: stale ? copy.failed(model.error!) : null,
    placeholder,
    count: copy.list.count(rows.length, model.rows.length)
  }
}

export interface TailScreen {
  readonly table: Table
  readonly live: string
  /** "N new while paused". */
  readonly held: string | null
  readonly placeholder: string | null
  readonly count: string
  readonly keys: ReadonlyArray<readonly [string, string]>
}

export const tailScreen = (model: EventTailModel): TailScreen => {
  const { start, end } = windowOf(model.rows.length, model.cursor, model.viewport)
  const rows = model.rows.slice(start, end).map((e, i): Row => ({
    // (an event has no id of its own: its place counted from the oldest kept, which a newer event does not change)
    id: String(model.received - model.held.length - (start + i)),
    cells: eventCells(e),
    selected: model.paused && start + i === model.cursor,
    tone: e.wire !== "end" ? null : e.end === "result" ? "ok" : e.end === "error" || e.end === "defect" ? "defect" : null
  }))
  return {
    table: { columns: copy.tail.columns, rows, start, total: model.rows.length },
    live: model.paused ? copy.live.paused : copy.live.live,
    held: model.paused && model.held.length > 0 ? copy.tail.newWhilePaused(model.held.length) : null,
    placeholder: model.error !== null ? copy.failed(model.error) : model.rows.length === 0 ? copy.tail.waiting : null,
    count: copy.tail.showing(rows.length, model.rows.length),
    keys: model.paused ? copy.keys.tailPaused : copy.keys.tail
  }
}

export interface DetailScreen {
  readonly title: string
  /** The header's facts: turn, mode, readable. */
  readonly facts: ReadonlyArray<string>
  readonly tabs: ReadonlyArray<{ readonly tab: Tab; readonly label: string; readonly selected: boolean }>
  /** The State tab's caption and its lines (only those the viewport shows). */
  readonly caption: string | null
  readonly lines: ReadonlyArray<string>
  readonly placeholder: string | null
}

export const detailScreen = (
  props: { readonly type: string; readonly key: string },
  model: ActorDetailModel,
  result: AsyncResult.AsyncResult<ActorDetail, ShemError>
): DetailScreen => {
  const tabs = (["state", "events"] as const).map((tab, i) => ({ tab, label: `${i + 1} ${copy.tabs[tab]}`, selected: model.tab === tab }))
  const title = `${props.type} ${props.key}`
  if (result._tag === "Initial") return { title, facts: [], tabs, caption: null, lines: [], placeholder: copy.detail.loading }
  if (result._tag === "Failure") {
    const error = result.cause.reasons.find((r) => r._tag === "Fail")
    const message = error !== undefined && error._tag === "Fail" ? (error.error as ShemError).message : copy.detail.readFailed
    return { title, facts: [], tabs, caption: null, lines: [], placeholder: copy.failed(message) }
  }
  const d = result.value
  const facts = [copy.detail.turn(d.turn), modeWords(d), ...(d.readable ? [] : [copy.detail.unreadable(d.reason ?? "")])]
  const all = stateLines(d)
  const scroll = Math.min(model.scroll, Math.max(0, all.length - model.viewport))
  return { title, facts, tabs, caption: copy.detail.stateAfter(d.turn), lines: all.slice(scroll, scroll + model.viewport), placeholder: null }
}

/** The frame's status word for the connection. */
export const connectionWord = (c: ConnectionState): string =>
  c.state === "connecting" ? copy.connection.connecting : c.state === "connected" ? copy.connection.connected
    : `${copy.connection.lost}${c.message === null ? "" : `: ${c.message}`}`
