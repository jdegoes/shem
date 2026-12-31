/**
 * The component models (ticket 338; the web's are ticket 194's): what each of the console's components shows, as
 * host-free data, so the terminal (src/tui/components.ts) and the web draw one model each. A model names a status, a
 * tone or a copy key, never a colour or a glyph of its own: the glyph and the tone come from the status table
 * (src/core/tokens.ts), and each host maps the tone to its own colour (the terminal's theme, src/tui/theme.ts).
 *
 * - status chip, key cap, copy-as-command block, breadcrumb, tabs, toast line, sparkline;
 * - dialog shell and the typed confirmation (guide, Confirmation: a typed key is the key's last five characters);
 * - the table with a cursor and marks, virtualised: only the rows `windowOf` gives are drawn (`TableLogic`);
 * - the tree, `h` closing and `l` opening a node (`TreeLogic`);
 * - the four states every screen handles: loading, error, unsupported, empty (guide, States every screen handles);
 * - the gallery (`GalleryLogic`), every component and state on live rows, behind a developer flag.
 */
import { Effect, Schema } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { ShemClient } from "./client.ts"
import { copy } from "./copy.ts"
import { ActorDetail, ActorRow, type ShemError } from "./domain.ts"
import { crumb as crumbLine, fit, windowOf } from "./layout.ts"
import { type Status, statuses, type Tone } from "./tokens.ts"

// ---------------------------------------------------------------------------------------------------------------
// The small components: pure functions of their inputs.

/** A status chip: the status's glyph (each host's, from the table) and its word, in its tone. */
export interface Chip { readonly status: Status; readonly word: string; readonly tone: Tone }
export const chip = (status: Status): Chip => ({ status, word: statuses[status].word, tone: statuses[status].tone })

/** A key cap: the key and what it does (the kit's key cap; each host draws it as the tokens' `keyCap` says). */
export interface Cap { readonly key: string; readonly label: string }
export const caps = (pairs: ReadonlyArray<readonly [string, string]>): ReadonlyArray<Cap> => pairs.map(([key, label]) => ({ key, label }))

/** A copy-as-command block: the prompt, the command, and the key that copies it. */
export interface CommandBlock { readonly prompt: string; readonly command: string; readonly copy: Cap }
export const commandBlock = (command: string): CommandBlock =>
  ({ prompt: copy.components.prompt, command, copy: { key: copy.components.copyKey[0], label: copy.components.copyKey[1] } })

/** The breadcrumb: its parts, fitted to `width` (the last two kept when narrow, guide, The frame). */
export const breadcrumb = (parts: ReadonlyArray<string>, width: number): string => crumbLine(parts, width)

/** Tabs: each label, and which is selected. */
export interface Tab { readonly label: string; readonly selected: boolean }
export const tabs = (labels: ReadonlyArray<string>, selected: number): ReadonlyArray<Tab> =>
  labels.map((label, i) => ({ label, selected: i === selected }))

/** A toast line: what a write did, its status, and its next step (decision 762: every toast carries one). */
export interface Toast { readonly chip: Chip; readonly text: string; readonly next: Cap }
export const toast = (status: Status, text: string, next: readonly [string, string]): Toast =>
  ({ chip: chip(status), text, next: { key: next[0], label: next[1] } })

/** The sparkline's eight levels, lowest first. */
export const SPARKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const

/**
 * A sparkline of `values`, the last `width` of them, each a level from the lowest to the highest seen (all equal:
 * the middle level; none: empty). Negative and non-finite values count as zero.
 */
export const sparkline = (values: ReadonlyArray<number>, width: number): string => {
  const shown = values.slice(Math.max(0, values.length - Math.max(0, Math.floor(width)))).map((v) => (Number.isFinite(v) && v > 0 ? v : 0))
  if (shown.length === 0) return ""
  const lo = Math.min(...shown), hi = Math.max(...shown)
  return shown.map((v) => SPARKS[hi === lo ? 3 : Math.round(((v - lo) / (hi - lo)) * (SPARKS.length - 1))]).join("")
}

/** The four states every screen handles, each a chip and what it says (guide, States every screen handles). */
export const stateKinds = ["loading", "error", "unsupported", "empty"] as const
export type StateKind = typeof stateKinds[number]
export interface StateView { readonly kind: StateKind; readonly chip: Chip; readonly text: string; readonly next: Cap | null }
export const stateView = (kind: StateKind, detail: string): StateView => {
  const S = copy.components.states
  switch (kind) {
    case "loading": return { kind, chip: chip("loading"), text: S.loading(detail), next: null }
    case "error": return { kind, chip: chip("error"), text: S.error(detail), next: { key: S.retry[0], label: S.retry[1] } }
    case "unsupported": return { kind, chip: chip("unsupported"), text: S.unsupported(detail), next: null }
    case "empty": return { kind, chip: chip("empty"), text: S.empty(detail), next: null }
  }
}

/** A dialog's shell: its title, its rows (label and value), and its actions as key caps. */
export interface DialogShell {
  readonly title: string
  readonly rows: ReadonlyArray<{ readonly label: string; readonly value: string }>
  readonly actions: ReadonlyArray<Cap>
}
export const dialogShell = (title: string, rows: DialogShell["rows"], actions: ReadonlyArray<readonly [string, string]>): DialogShell =>
  ({ title, rows, actions: caps(actions) })

/** What a typed confirmation asks for: a key's last five characters (guide, Confirmation). */
export const typedKey = (key: string): string => Array.from(key).slice(-5).join("")

/**
 * A typed confirmation: what to type, what is typed, whether they match (only then may the write go), and what the
 * field says under it: that it matches, or, after an Enter that did not (`refused`), that it does not.
 */
export interface Confirmation {
  readonly expected: string
  readonly typed: string
  readonly matches: boolean
  readonly prompt: string
  readonly note: string
}
export const confirmation = (expected: string, typed: string, refused = false): Confirmation => {
  const matches = typed === expected
  return {
    expected, typed, matches, prompt: copy.components.typeToConfirm(expected),
    note: matches ? copy.components.matches : refused ? copy.components.noMatch(expected) : ""
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The table: a cursor and marks over rows given by id, virtualised.

export const TableMessage = UiSchema.TaggedEnum({
  MovedCursor: { by: Schema.Number },
  MovedToEdge: { edge: Schema.Literals(["first", "last"]) },
  ToggledMark: {}
})
export type TableMessage = typeof TableMessage.Type

export const TableModel = Schema.Struct({ cursor: Schema.Number, marks: Schema.Array(Schema.String) })
export type TableModel = typeof TableModel.Type

export const TableProps = Schema.Struct({
  /** Each row's identity (the cursor and the marks hold to it), its cells and its status (or `null`). */
  ids: Schema.Array(Schema.String),
  header: Schema.Array(Schema.String),
  cells: Schema.Array(Schema.Array(Schema.String)),
  statuses: Schema.Array(Schema.NullOr(Schema.String)),
  /** Each column's wanted width (`columns` shares the width out). */
  wants: Schema.Array(Schema.Number),
  /** How many rows the table may draw: its height less the header. */
  rows: Schema.Number,
  active: Schema.Boolean,
  width: Schema.Number
})
export type TableProps = typeof TableProps.Type

/** The table's rules: `j`/`k` move, `g`/`G` the ends, `Space` marks the row under the cursor (or unmarks it). */
export const reduceTable = (model: TableModel, message: TableMessage, ids: ReadonlyArray<string>): TableModel => {
  const last = ids.length - 1
  switch (message._tag) {
    case "MovedCursor": return ids.length === 0 ? model : { ...model, cursor: Math.min(Math.max(0, model.cursor + message.by), last) }
    case "MovedToEdge": return ids.length === 0 ? model : { ...model, cursor: message.edge === "first" ? 0 : last }
    case "ToggledMark": {
      const id = ids[Math.min(model.cursor, last)]
      if (id === undefined) return model
      return { ...model, marks: model.marks.includes(id) ? model.marks.filter((m) => m !== id) : [...model.marks, id] }
    }
  }
}

/** What the table draws: the window of rows (`windowOf`, so only these mount), the cursor's index, each row marked. */
export interface TableWindow {
  readonly start: number
  readonly end: number
  readonly cursor: number
  readonly rows: ReadonlyArray<{ readonly id: string; readonly index: number; readonly selected: boolean; readonly marked: boolean }>
  /** `3 of 701 · 2 marked`. */
  readonly count: string
}
export const tableWindow = (model: TableModel, ids: ReadonlyArray<string>, height: number): TableWindow => {
  const cursor = Math.min(model.cursor, Math.max(0, ids.length - 1))
  const { start, end } = windowOf(ids.length, cursor, height)
  const marks = new Set(model.marks)
  return {
    start, end, cursor,
    rows: ids.slice(start, end).map((id, i) => ({ id, index: start + i, selected: start + i === cursor, marked: marks.has(id) })),
    count: copy.components.tableCount(ids.length === 0 ? 0 : cursor + 1, ids.length, model.marks.filter((m) => ids.includes(m)).length)
  }
}

export const TableLogic = Component.define({ name: "Table", props: TableProps, model: TableModel, message: TableMessage }).logic({
  init: ($) => $.set({ cursor: 0, marks: [] }),
  update: ($, message) => reduceTable($.model, message, $.props.ids)
})

// ---------------------------------------------------------------------------------------------------------------
// The tree: a JSON value's nodes, `l` opening and `h` closing the one under the cursor.

/** One drawn line of a tree: its path (its id), depth, label, its value when a leaf, and `open` for a branch. */
export interface TreeLine {
  readonly id: string
  readonly depth: number
  readonly label: string
  readonly value: string | null
  readonly open: boolean | null
}

const leaf = (v: unknown): string => (typeof v === "string" ? JSON.stringify(v) : v === null ? "null" : String(v))

/** The lines of `value`'s tree with the branches in `opened` open; the root's children are the first lines. */
export const treeLines = (value: unknown, opened: ReadonlyArray<string>): ReadonlyArray<TreeLine> => {
  const open = new Set(opened)
  const out: Array<TreeLine> = []
  const walk = (v: unknown, path: string, label: string, depth: number) => {
    const branch = v !== null && typeof v === "object"
    if (!branch) { out.push({ id: path, depth, label, value: leaf(v), open: null }); return }
    const entries: ReadonlyArray<readonly [string, unknown]> = Array.isArray(v) ? v.map((x, i) => [String(i), x] as const) : Object.entries(v as Record<string, unknown>)
    out.push({ id: path, depth, label, value: copy.components.items(entries.length, Array.isArray(v)), open: open.has(path) })
    if (open.has(path)) for (const [k, x] of entries) walk(x, `${path}/${k}`, k, depth + 1)
  }
  if (value !== null && typeof value === "object") {
    const entries = Array.isArray(value) ? value.map((x, i) => [String(i), x] as const) : Object.entries(value as Record<string, unknown>)
    for (const [k, x] of entries) walk(x, `/${k}`, k, 0)
  } else out.push({ id: "/", depth: 0, label: copy.components.root, value: leaf(value), open: null })
  return out
}

export const TreeMessage = UiSchema.TaggedEnum({
  MovedCursor: { by: Schema.Number },
  Opened: {},
  Closed: {}
})
export type TreeMessage = typeof TreeMessage.Type

export const TreeModel = Schema.Struct({ cursor: Schema.String, opened: Schema.Array(Schema.String) })
export type TreeModel = typeof TreeModel.Type

export const TreeProps = Schema.Struct({ value: Schema.Json, rows: Schema.Number, active: Schema.Boolean, width: Schema.Number })

/**
 * The tree's rules: `j`/`k` move; `l` opens the branch under the cursor, or steps into an open one; `h` closes an
 * open branch, or steps out to the parent. The cursor is kept by path, so opening and closing never move it off its
 * node.
 */
export const reduceTree = (model: TreeModel, message: TreeMessage, value: unknown): TreeModel => {
  const lines = treeLines(value, model.opened)
  const i = Math.max(0, lines.findIndex((l) => l.id === model.cursor))
  const at = lines[i]
  switch (message._tag) {
    case "MovedCursor": {
      const next = lines[Math.min(Math.max(0, i + message.by), lines.length - 1)]
      return next === undefined ? model : { ...model, cursor: next.id }
    }
    case "Opened":
      if (at === undefined || at.open === null) return model
      if (!at.open) return { ...model, cursor: at.id, opened: [...model.opened, at.id] }
      return { ...model, cursor: lines[i + 1]?.id ?? at.id }
    case "Closed": {
      if (at === undefined) return model
      if (at.open === true) return { ...model, cursor: at.id, opened: model.opened.filter((o) => o !== at.id) }
      const parent = at.id.slice(0, at.id.lastIndexOf("/"))
      return parent === "" ? model : { ...model, cursor: parent }
    }
  }
}

/** What the tree draws: the window of lines around the cursor, each with whether it is the cursor's. */
export const treeWindow = (model: TreeModel, value: unknown, height: number) => {
  const lines = treeLines(value, model.opened)
  const cursor = Math.max(0, lines.findIndex((l) => l.id === model.cursor))
  const { start, end } = windowOf(lines.length, cursor, height)
  return lines.slice(start, end).map((l, k) => ({ ...l, selected: start + k === cursor }))
}

export const TreeLogic = Component.define({ name: "Tree", props: TreeProps, model: TreeModel, message: TreeMessage }).logic({
  init: ($) => $.set({ cursor: treeLines($.props.value, [])[0]?.id ?? "/", opened: [] }),
  update: ($, message) => reduceTree($.model, message, $.props.value)
})

// ---------------------------------------------------------------------------------------------------------------
// The typed confirmation field's Logic: what is typed, and whether it may confirm.

export const ConfirmMessage = UiSchema.TaggedEnum({ Typed: { text: Schema.String }, Submitted: {} })
export type ConfirmMessage = typeof ConfirmMessage.Type
export const ConfirmEvents = UiSchema.TaggedEnum({ Confirmed: {} })
export const ConfirmModel = Schema.Struct({ typed: Schema.String, refused: Schema.Boolean })

/** The field: Enter confirms only when the text typed is the text asked for; otherwise it says so, and stays. */
export const ConfirmLogic = Component.define({
  name: "Confirm",
  props: Schema.Struct({ expected: Schema.String, active: Schema.Boolean, width: Schema.Number }),
  model: ConfirmModel,
  message: ConfirmMessage,
  events: ConfirmEvents
}).logic({
  init: ($) => $.set({ typed: "", refused: false }),
  update: ($, message) => {
    switch (message._tag) {
      case "Typed": return { typed: message.text, refused: false }
      case "Submitted":
        return confirmation($.props.expected, $.model.typed).matches ? $.set($.model).emit(ConfirmEvents.Confirmed()) : { ...$.model, refused: true }
    }
  }
})

// ---------------------------------------------------------------------------------------------------------------
// The gallery: every component and state, on the connection's live rows (an actor list and one actor's state).

/** The gallery's pages: one group of components each, `]` and `[` to page. */
export const galleryPages = ["status", "parts", "data", "dialog"] as const
export type GalleryPage = typeof galleryPages[number]

export const GalleryMessage = UiSchema.TaggedEnum({
  Loaded: { rows: Schema.Array(ActorRow), detail: Schema.NullOr(ActorDetail) },
  FailedLoad: { message: Schema.String },
  RequestedLoad: {},
  Paged: { by: Schema.Number },
  Focused: {},
  Confirmed: {},
  Resized: { width: Schema.Number, height: Schema.Number }
})
export type GalleryMessage = typeof GalleryMessage.Type

export const GalleryModel = Schema.Struct({
  width: Schema.Number,
  height: Schema.Number,
  page: Schema.Number,
  /** Which of the data page's parts has the keys: the table or the tree. */
  focus: Schema.Literals(["table", "tree"]),
  rows: Schema.NullOr(Schema.Array(ActorRow)),
  detail: Schema.NullOr(ActorDetail),
  error: Schema.NullOr(Schema.String),
  confirmed: Schema.Boolean
})
export type GalleryModel = typeof GalleryModel.Type

/** How many rows the gallery reads: a page of the first type's actors, the first one's state. */
export const GALLERY_ROWS = 200

export class LoadGallery extends Command.Service<LoadGallery>()("shem-console/LoadGallery", { success: GalleryMessage }) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return () =>
      Effect.gen(function*() {
        const rows: Array<ActorRow> = []
        for (const type of client.connection.types) {
          const page = yield* client.actors(type, { limit: GALLERY_ROWS, after: null })
          for (const a of page.actors) rows.push({ type, ...a })
          if (rows.length >= GALLERY_ROWS) break
        }
        const first = rows[0]
        const detail = first === undefined ? null : yield* client.inspect(first.type, first.key)
        return GalleryMessage.Loaded({ rows, detail })
      }).pipe(Effect.catch((e: ShemError) => Effect.succeed(GalleryMessage.FailedLoad({ message: e.message }))))
  }))
}

export const GalleryLogic = Component.define({
  name: "Gallery",
  props: Schema.Struct({ width: Schema.Number, height: Schema.Number, connection: Schema.String }),
  model: GalleryModel,
  message: GalleryMessage
}).logic({
  init: ($) => $.set({ width: $.props.width, height: $.props.height, page: 0, focus: "table", rows: null, detail: null, error: null, confirmed: false }).run(LoadGallery.make()),
  update: ($, message) => {
    switch (message._tag) {
      case "Loaded": return { ...$.model, rows: message.rows, detail: message.detail, error: null }
      case "FailedLoad": return { ...$.model, error: message.message }
      case "RequestedLoad": return $.set({ ...$.model, rows: null, detail: null, error: null }).run(LoadGallery.make())
      case "Paged": return { ...$.model, page: (($.model.page + message.by) % galleryPages.length + galleryPages.length) % galleryPages.length }
      case "Focused": return { ...$.model, focus: $.model.focus === "table" ? "tree" : "table" }
      case "Confirmed": return { ...$.model, confirmed: true }
      case "Resized": return { ...$.model, width: message.width, height: message.height }
    }
  }
})

/** The statuses the gallery shows as chips: every one in the table. */
export const galleryStatuses = Object.keys(statuses) as ReadonlyArray<Status>

/** A job row, from the job component's model alone until the job service exists (ticket 266). */
export const sampleJob = (): { readonly chip: Chip; readonly text: string; readonly progress: string } =>
  ({ chip: chip("paused"), text: copy.components.job.text, progress: sparkline(copy.components.job.done, copy.components.job.done.length) })

/** The gallery's model of each part, from its live rows: what both hosts' galleries draw (and parity compares). */
export const galleryScreen = (model: GalleryModel, connection: string, width: number) => {
  const G = copy.components.gallery
  const rows = model.rows ?? []
  const first = rows[0]
  const key = first?.key ?? copy.none
  const type = first?.type ?? copy.none
  return {
    page: galleryPages[model.page]!,
    title: G.title(G.pages[galleryPages[model.page]!], model.page + 1, galleryPages.length),
    name: G.name,
    keys: caps(copy.keys.gallery),
    hint: G.hint,
    focused: G.focused,
    confirmed: G.confirmed,
    heading: {
      chips: G.headings.chips, states: G.headings.states, caps: G.headings.caps, crumb: G.headings.crumb, tabs: G.headings.tabs,
      command: G.headings.command, spark: G.headings.spark, toast: G.headings.toast, job: G.headings.job,
      table: G.headings.table, tree: G.headings.tree
    },
    chips: galleryStatuses.map(chip),
    states: stateKinds.map((k) => stateView(k, G.stateDetail[k])),
    caps: caps(copy.keys.list),
    command: commandBlock(G.command(type, key)),
    crumb: breadcrumb([connection, copy.screens.actors, type, key, copy.tabs.state], width),
    tabs: tabs([copy.tabs.state, copy.tabs.events], 0),
    toast: toast("ok", G.toast(key), G.toastNext),
    spark: sparkline(rows.map((r) => r.turn ?? 0), Math.max(1, width - 20)),
    job: sampleJob(),
    dialog: dialogShell(G.dialogTitle(type, key), [
      { label: copy.dialogs.rows.connection, value: connection },
      { label: copy.dialogs.rows.actor, value: fit(`${type} ${key}`, Math.max(8, width - 30)) }
    ], G.dialogActions),
    expected: typedKey(key),
    loading: model.rows === null && model.error === null,
    error: model.error
  }
}
export type GalleryScreen = ReturnType<typeof galleryScreen>
