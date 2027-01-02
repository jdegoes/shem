/**
 * What each screen shows, as data: the view models both hosts draw. A host's view maps one of these onto its own
 * elements (table cells on the web, lines in the terminal) and adds nothing of its own but layout and colour, so the
 * screens say the same on both hosts (test/unit/package-boundary.test.ts measures how little is host-specific).
 */
import type { AsyncResult } from "effect/reactivity"
import type { ConnectionState } from "./atoms.ts"
import { cursorIndex, type ActorListModel, idOf, listViewOf, visible, inspectsHere, needsDetail, unreadOf, WriteAction } from "./actor-list.ts"
import { costOf } from "./cost.ts"
import { parse, runnable, needs, whereNote } from "./query.ts"
import { DEFAULT_SORT, type SortColumn } from "./screen.ts"
import type { ActorDetailModel, Tab } from "./actor-detail.ts"
import { copy } from "./copy.ts"
import { space } from "./tokens.ts"
import type { ActorDetail, ShemError } from "./domain.ts"
import type { EventTailModel } from "./event-tail.ts"
import { actorCells, eventCells, modeWords, stateLines, timeOf, windowOf } from "./layout.ts"
import type { Listing, SettingsError } from "./project.ts"
import { type Note, notesFor } from "./saved.ts"

/** A note pinned on the actor or its type, as its header shows it (C3, `web-51`). */
export interface NoteLine {
  readonly label: string
  readonly text: string
  /** Who and when, and `on every <type>` for a type's note. */
  readonly meta: string
  /** Where it is kept: edited in the project file, never here (decision 980). */
  readonly kept: string
  readonly note: Note
}

/** The notes an actor's header shows: its own, then its type's. None while the project file is read or unreadable. */
export const noteLines = (result: AsyncResult.AsyncResult<Listing, SettingsError> | undefined, type: string, key: string): ReadonlyArray<NoteLine> =>
  result === undefined || result._tag !== "Success" ? []
    : notesFor(result.value.notes, type, key).map((n) => ({
      label: copy.notes.label, text: n.text, note: n, kept: copy.notes.kept,
      meta: copy.notes.meta(n.by ?? null, n.at ?? null, n.target.key === undefined ? n.target.type : null)
    }))

export interface Row {
  /** Stable across renders: a host keys the row's element by it. */
  readonly id: string
  readonly cells: ReadonlyArray<string>
  readonly selected: boolean
  /** The row's status, for its colour: `ok`, `defect` (an error or defect end), or none. */
  readonly tone: "ok" | "defect" | null
  /** Marked (Space), on the Actors screen. */
  readonly marked?: boolean
  /** A cell's whole text, where the host may cut it (an actor's key). */
  readonly titles?: ReadonlyArray<string | null>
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
  /** The types the read could not list while the others' read, each with the server's words (ticket 520). */
  readonly unread: string | null
  readonly count: string
}

export const listScreen = (model: ActorListModel, now: number): ListScreen => {
  const cursor = cursorIndex(model)
  const shown = visible(model)
  const { start, end } = windowOf(shown.length, cursor, model.viewport)
  const rows = shown.slice(start, end).map((r, i): Row => ({
    id: `${r.type}\u0000${r.key}`,
    cells: actorCells(r, now),
    selected: start + i === cursor,
    tone: null
  }))
  // (a reload that failed keeps the rows it had, stale, with the failure in the banner: ticket 336)
  const stale = model.error !== null && model.rows.length > 0
  // (ticket 520: a type the read could not list is named, with the server's words, above the other types' rows, or
  //  in place of the rows where none was read)
  const lacked = unreadOf(model), unread = lacked.length === 0 ? null : copy.list.unread(lacked)
  const placeholder = model.error !== null && !stale ? copy.failed(model.error)
    : !model.loaded ? copy.list.loading
    : model.rows.length === 0 ? unread ?? copy.list.empty
    : null
  return {
    table: { columns: copy.list.columns, rows, start, total: shown.length },
    banner: model.pending.length === 0 ? null : copy.list.newRows(model.pending.length),
    stale: stale ? copy.failed(model.error!) : null,
    unread: placeholder === unread ? null : unread,
    placeholder,
    count: copy.list.count(rows.length, shown.length)
  }
}

// ---------------------------------------------------------------- the Actors screen (ticket 200)

/** A column of the Actors screen: its label, the sort it takes (if any) and its order now, or the state path it
 *  shows (which a person can remove). */
export interface Head {
  readonly id: string
  readonly label: string
  readonly sort: SortColumn | null
  readonly order: "ascending" | "descending" | "none"
  readonly path: string | null
  /** The width it takes, in character cells, its padding aside (ticket 422); the key's is its least, cut with …. */
  readonly want: number
  /** When the list is narrow, the order it is dropped in, lowest first; `null`: always shown (the mark, status,
   *  type, key and the sort column, ticket 422). */
  readonly drop: number | null
}

/** Each column's padding, in character cells (the cell's two sides). */
export const HEAD_PAD = 3

/**
 * The columns that fit `room` character cells (ticket 422): the list drops its low-value columns first, by `drop`
 * (the built-in ones first: open receipts, version, mode, last activity, turn; then the state columns a person added,
 * the last added first), until the rest fit; the mark, status, type, key and the sort column always stay, and
 * `hiddenNote` names what went. Host-free, so either host can fit its list.
 * Laws: what it keeps fits `room`, or is the columns that always stay; a wider room keeps every column a narrower one
 * kept; the sort column is always kept.
 */
export const fitHeads = (heads: ReadonlyArray<Head>, room: number, pad: number = HEAD_PAD, face: HeadFace = TERMINAL_HEADS): ReadonlyArray<Head> => {
  const wide = headsWithin(heads, face)
  const width = (hs: ReadonlyArray<Head>) => hs.reduce((a, h) => a + h.want + pad, 0)
  const order = wide.filter((h) => h.drop !== null).sort((a, b) => a.drop! - b.drop!)
  const dropped = new Set<string>()
  for (const h of order) {
    if (width(wide.filter((x) => !dropped.has(x.id))) <= room) break
    dropped.add(h.id)
  }
  return wide.filter((h) => !dropped.has(h.id))
}

/**
 * How a host draws a table's headers (ticket 439), in the cells' own units: `scale`, the cells one character of a
 * header takes (the web's label face is smaller than the cells' and tracked, so its character is not a cell); and
 * `remove`, the cells a state column's remove button takes beside its path (none in the terminal, which draws none).
 */
export interface HeadFace {
  readonly scale: number
  readonly remove: number
}
/** The terminal's headers: in the cells' own face, a character a cell, no remove button. */
export const TERMINAL_HEADS: HeadFace = { scale: 1, remove: 0 }
/** The text a header draws (ticket 439): its label, and a sort's arrow after it (" ↑" or " ↓"); the mark's header is
 *  for a screen reader alone (in the terminal, the gutter), so it draws none. */
export const headText = (h: Head): string =>
  h.id === "mark" ? "" : `${h.label}${h.order === "none" ? "" : h.order === "descending" ? " ↓" : " ↑"}`
/** The cells a header takes in `face` (ticket 439): its text's characters at the face's scale, and a state column's
 *  remove button, rounded up to whole cells. */
export const headCells = (h: Head, face: HeadFace = TERMINAL_HEADS): number =>
  h.id === "mark" ? 0 : Math.ceil([...headText(h)].length * face.scale + (h.path === null ? 0 : face.remove))
/**
 * The heads each as wide as the wider of its header and its cells (ticket 439, decision 1016's readable headers):
 * the one rule both tables (the Actors list and Events) and both hosts fit by, so a header is never cut; a column that
 * cannot fit its header is dropped, by `drop`, and named in the note. A head that needs no more room is the same head.
 */
export const headsWithin = (heads: ReadonlyArray<Head>, face: HeadFace = TERMINAL_HEADS): ReadonlyArray<Head> =>
  heads.map((h) => { const w = headCells(h, face); return w > h.want ? { ...h, want: w } : h })

/** A table's card as the browser measured it (ticket 441): its content width and the cells' `ch`, in CSS pixels. */
export interface Card {
  readonly width: number
  readonly ch: number
}

/** A web table's border, both sides, and each column's padding (`2 * --space-6`), in CSS pixels (`style.ts`). */
export const CARD_BORDER_PX = 2
export const COLUMN_PAD_PX = 2 * space[6]

/**
 * The columns that fit a measured card (ticket 441): `fitHeads` in cells of the card's own `ch`, each column's
 * padding counted in those cells, so the fit follows the face as the platform draws it (8px a cell on Linux,
 * 7.5px on macOS), not an assumed 8px. Until both are measured, `room` (the host's estimate) stands.
 * Laws: what it keeps beyond the columns that always stay spans at most the card (`want * ch + COLUMN_PAD_PX` a
 * column); a wider card keeps every column a narrower one kept.
 */
export const fitCard = (heads: ReadonlyArray<Head>, card: { readonly width?: number | undefined; readonly ch?: number | undefined; readonly head?: number | undefined } | null | undefined, room: number): ReadonlyArray<Head> => {
  const ch = card?.ch ?? 0, width = card?.width ?? 0
  return ch > 0 && width > 0 ? fitHeads(heads, (width - CARD_BORDER_PX) / ch, COLUMN_PAD_PX / ch, webHeads(card?.head, ch)) : fitHeads(heads, room, HEAD_PAD, webHeads(undefined, 0))
}

/** A web state column's remove button beside its path, in CSS pixels (`style.ts`: the gap, the button's padding and
 *  its `×`, about a header character). */
export const REMOVE_PX = space[2] + 2 * space[1]
/** The web's label face (`typeScale.label`, uppercase and tracked) over the cells': the most one of its characters
 *  takes in cells, until the header's `ch` is measured; past the measures of the faces the platforms draw. */
export const WEB_HEAD_SCALE = 1.1
/**
 * The web's headers in the cells' units (ticket 439): the header's measured `ch` over the cells' (`head` and `ch`, in
 * CSS pixels), and the remove button's pixels plus one header character over the cells' `ch`; unmeasured, the most
 * a header's character takes.
 */
export const webHeads = (head: number | undefined, ch: number): HeadFace => {
  const scale = head !== undefined && head > 0 && ch > 0 ? head / ch : WEB_HEAD_SCALE
  return { scale, remove: (ch > 0 ? REMOVE_PX / ch : 1) + scale }
}

/** Beside an actor's detail the list keeps its compact columns (decision 1014): these go, but the sort column. */
export const BESIDE_DROPS: ReadonlyArray<string> = ["status", "mode", "version", "activity", "open"]
/** The columns a list beside the detail keeps, then fitted to its room (decision 1016). */
export const besideHeads = (heads: ReadonlyArray<Head>): ReadonlyArray<Head> =>
  heads.filter((h) => h.order !== "none" || !BESIDE_DROPS.includes(h.id))

/** What a narrow list says of the columns `fitHeads` dropped, by name in the list's order; `null` when none were. */
export const hiddenNote = (heads: ReadonlyArray<Head>, kept: ReadonlyArray<Head>): string | null => {
  const gone = heads.filter((h) => !kept.some((k) => k.id === h.id))
  return gone.length === 0 ? null : copy.list.hiddenColumns(gone.map((h) => h.path ?? h.label.toLowerCase()))
}

export interface ActorsScreen {
  /** The cost notice, in place of the list, before a read that wakes actors (C11). */
  readonly ask: { readonly eyebrow: string; readonly head: string; readonly text: string; readonly accept: string; readonly decline: string } | null
  /** Told "not now": what it says in place of the list, and the button that lists. */
  readonly held: { readonly text: string; readonly accept: string } | null
  readonly query: {
    readonly text: string
    readonly error: { readonly line: string; readonly caret: string } | null
    readonly count: string | null
    /** Where the query ran (gold while on the page only), and what it could not filter on. */
    readonly where: string | null
    readonly gold: boolean
    readonly unserved: string | null
  }
  readonly heads: ReadonlyArray<Head>
  readonly table: Table
  readonly banner: string | null
  readonly placeholder: string | null
  /** A reload that failed while rows were shown (ticket 336). */
  readonly stale: string | null
  /** The types the read could not list while the others' read (ticket 520). */
  readonly unread: string | null
  readonly count: string
  /** What no connection serves yet (status, version, open receipts), said once over the table. */
  readonly notServed: string
  readonly sortedBy: string
  /** "Load N more", while the types hold more than were read. */
  readonly more: { readonly label: string; readonly note: string } | null
  /** The bulk bar, while rows are marked: its count, its actions, and that all matching is not served here. */
  readonly bulk: { readonly count: string; readonly all: string; readonly actions: ReadonlyArray<{ readonly action: WriteAction; readonly label: string }>; readonly clear: string } | null
  readonly note: string | null
  /** How the list reads again here (by hand on Cloudflare). */
  readonly byHand: string | null
}

const brief = (v: unknown): string =>
  v === undefined || v === null ? copy.none : typeof v === "string" ? (v === "" ? `""` : v) : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v)

const valueAt = (state: unknown, path: string): unknown => {
  let here = state
  for (const p of path.split(".").slice(1)) {
    if (here === null || typeof here !== "object") return undefined
    here = (here as Record<string, unknown>)[p]
  }
  return here
}

/** Each column: its head, the sort it sets, its width in cells (ticket 422), and its rank to drop when narrow. */
const SORTS: ReadonlyArray<readonly [keyof typeof copy.list.heads, SortColumn | null, number, number | null]> = [
  ["mark", null, 2, null], ["status", null, 9, null], ["type", "type", 10, null], ["key", "key", 16, null], ["mode", null, 8, 3],
  ["turn", "turn", 6, 5], ["version", null, 9, 2], ["activity", "activity", 16, 4], ["open", null, 6, 1]
]
/** A state column's width in cells; state columns drop after the built-in ones, the last added first. */
export const STATE_WANT = 12
/** The most cells TYPE takes for its longest value (ticket 424): a longer type name is cut with …. */
export const TYPE_WANT_MAX = 24
/** The widest `want` any column but the key has: a host that sets widths by `want` covers 1 to this. */
export const WANT_MAX = TYPE_WANT_MAX
/** The widest column a web table sets, in cells (ticket 439): a state column as wide as its path's header, up to
 *  more than a card at the 1440 px frame holds; only a path's header longer than that is cut with …. */
export const COL_MOST = 160
/** TYPE's width in cells (ticket 424): its longest value among the rows read, or its head's, before the key takes
 *  the spare room; the built-in width while no rows are read, so the columns do not move as a page loads. */
export const typeWant = (rows: ReadonlyArray<{ readonly type: string }>, fallback: number): number =>
  rows.length === 0 ? fallback : Math.min(TYPE_WANT_MAX, Math.max(copy.list.heads.type.length, ...rows.map((r) => r.type.length)))
const BULK: ReadonlyArray<WriteAction> = ["retry", "cancel", "rewind", "hold", "edit", "fork"]

export const actorsScreen = (model: ActorListModel, now: number): ActorsScreen => {
  const base = listScreen(model, now)
  const sort = model.sort ?? DEFAULT_SORT
  const cols = model.columns ?? []
  const H = copy.list.heads
  const heads: ReadonlyArray<Head> = [
    ...SORTS.map(([id, by, want, drop]): Head => {
      const sorted = by !== null && sort.by === by
      return {
        id, label: H[id], sort: by, order: sorted ? (sort.desc ? "descending" : "ascending") : "none", path: null,
        want: id === "type" ? typeWant(model.rows, want) : want, drop: sorted ? null : drop
      }
    }),
    ...cols.map((path, i): Head => ({ id: `state:${path}`, label: path, sort: null, order: "none", path, want: STATE_WANT, drop: 100 + cols.length - i }))
  ]
  const marked = new Set((model.marked ?? []).map(idOf))
  const shown = visible(model)
  const cursor = cursorIndex(model)
  const { start, end } = windowOf(shown.length, cursor, model.viewport)
  const details = model.details ?? {}
  const rows = shown.slice(start, end).map((r, i): Row => {
    const d = details[idOf(r)]
    const cells = [
      marked.has(idOf(r)) ? copy.list.marked : "", copy.none, r.type, r.key, d?.mode ?? copy.none,
      r.turn === undefined ? copy.none : String(r.turn), copy.none, actorCells(r, now)[3]!, copy.none,
      ...cols.map((c) => d === undefined ? copy.none : brief(valueAt(d.state, c)))
    ]
    return { id: idOf(r), cells, selected: start + i === cursor, tone: null, marked: marked.has(idOf(r)), titles: cells.map((c, j) => j === 3 ? c : null) }
  })
  const parsed = parse(model.query ?? "")
  const q = runnable(parsed)
  const ran = q.terms.length > 0 && model.loaded
  const unservedFields = needs(q).unserved
  const detailUnread = needsDetail(model) && !inspectsHere(model)
  const gate = model.gate ?? "open"
  const notice = costOf("list", { provider: model.provider ?? "unknown", types: model.types ?? 1 })
  const C = copy.cost
  const nMarked = (model.marked ?? []).length
  return {
    ask: gate === "ask" ? { eyebrow: C.eyebrow, head: C.head, text: notice.note, accept: C.accept, decline: C.decline } : null,
    held: gate === "held" ? { text: C.held, accept: C.accept } : null,
    query: {
      text: model.query ?? "",
      error: parsed._tag !== "Invalid" ? null : {
        line: copy.query.error.at(parsed.error.at + 1, parsed.error.message),
        caret: `${" ".repeat(parsed.error.at)}${"^".repeat(parsed.error.length)}`
      },
      count: !ran ? null : parsed._tag === "Invalid" ? copy.query.lastValid : copy.query.count(shown.length),
      where: !ran ? null : whereNote({ _tag: "Page", loaded: model.rows.length, more: model.more === true }),
      gold: ran && model.more === true,
      unserved: unservedFields.length === 0 && !detailUnread ? null
        : copy.query.unserved([...unservedFields, ...(detailUnread ? [copy.liveData.golem] : [])])
    },
    heads,
    table: { columns: heads.map((h) => h.label), rows, start, total: shown.length },
    banner: base.banner,
    placeholder: gate !== "open" ? null : base.placeholder ?? (shown.length === 0 && base.stale === null ? copy.query.empty : null),
    stale: gate !== "open" ? null : base.stale,
    unread: gate !== "open" ? null : base.unread,
    count: base.count,
    notServed: copy.list.notServed,
    sortedBy: copy.list.sortedBy(H[sort.by === "activity" ? "activity" : sort.by].toLowerCase(), sort.desc),
    more: model.more === true && gate === "open" ? { label: copy.list.more(Math.min(1000, 10_000 - model.rows.length)), note: copy.list.loadedOf(model.rows.length) } : null,
    bulk: nMarked === 0 ? null : {
      count: copy.list.bulk.marked(nMarked), all: copy.list.loadAllToAct,
      actions: BULK.map((action) => ({ action, label: copy.list.bulk.actions[action as keyof typeof copy.list.bulk.actions] })), clear: copy.list.bulk.clear
    },
    note: model.note ?? null,
    byHand: notice.continuous ? null : copy.list.byHand
  }
}

/** The view a list shows, as its link's part: for the frame and the saved views. */
export const listViewText = (model: ActorListModel) => listViewOf(model)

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
  c.state === "connecting" ? copy.connection.connecting
    : c.state === "connected" ? `${copy.connection.connected}${c.gap === undefined ? "" : ` · ${copy.connection.gap(clockOf(c.gap.from), clockOf(c.gap.to))}`}`
    : c.state === "reconnecting" ? copy.connection.reconnecting
    : `${copy.connection.lost}${c.message === null ? "" : `: ${c.message}`}`

/** A time of day as the Events tail writes it (UTC, which the copy names), to the second. (Decision 1205 makes the
 *  console's absolute times local, with their zone, through one shared formatter: ticket 573 moves this one to it.) */
export const clockOf = (ms: number): string => timeOf(new Date(ms).toISOString()).slice(0, 8)

/** The web header's connection chip, in parts (ticket 560): its mark and word, always drawn whole; what follows them
 *  (a lost connection's reason, or ticket 559's gap, `· not shown …`), cut to the room the header has; and its title,
 *  the whole status (`connectionWord`'s), or for a gap the sentence saying what `not shown` means (ticket 559). */
export const connectionChipWordOf = (c: ConnectionState): { readonly word: string; readonly why: string | null; readonly title: string } => {
  const full = connectionWord(c)
  switch (c.state) {
    case "connecting": return { word: copy.connection.connecting, why: null, title: full }
    case "reconnecting": return { word: copy.connection.reconnecting, why: null, title: full }
    case "connected": return c.gap === undefined ? { word: copy.connection.connected, why: null, title: full }
      : { word: copy.connection.connected, why: ` · ${copy.connection.gap(clockOf(c.gap.from), clockOf(c.gap.to))}`, title: copy.connection.gapSaid(clockOf(c.gap.from), clockOf(c.gap.to)) }
    case "lost": return { word: copy.connection.lost, why: c.message === null ? null : `: ${c.message}`, title: full }
  }
}
