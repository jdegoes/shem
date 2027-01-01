/**
 * What Connect shows, as data both hosts draw (screens.ts's rule): its rows, and the pane beside them, which is one
 * of the picked connection's capability map, the reason it could not connect, an older Shem's warning, the form, or
 * what it waits on. A host adds only layout and colour.
 */
import type { AsyncResult } from "effect/reactivity"
import { CAPABILITY_NAMES, type Capability, type CapabilityMap, type ConnectFailure, missingOf, type ProbeResult, readOnlyWrites, roleOf } from "./capabilities.ts"
import { blankForm, type ConnectModel, type Form, specOf } from "./connect.ts"
import { copy } from "./copy.ts"
import { isLoopback } from "./connections.ts"
import { connectLists, foundOf, type ListedConnection, type Listing, type SettingsError } from "./project.ts"
import type { BandColour } from "./saved.ts"

const C = copy.connect

export interface ConnectRow {
  readonly name: string
  readonly badge: string
  /** The URL or module, and where it is saved. */
  readonly detail: string
  readonly lastUsed: string
  readonly writes: string
  readonly colour: BandColour
  readonly selected: boolean
  readonly current: boolean
}

export interface CapabilityLine {
  readonly label: string
  readonly value: string
  readonly tone: "on" | "off" | "absent" | "unknown"
  readonly instead: string | null
}

export type Pane =
  | { readonly _tag: "Waiting"; readonly text: string }
  | {
    readonly _tag: "Map"; readonly name: string; readonly url: string; readonly source: string; readonly probedWhy: string | null
    readonly lines: ReadonlyArray<CapabilityLine>; readonly writes: ReadonlyArray<string>; readonly reader: boolean
  }
  | { readonly _tag: "Failed"; readonly head: string; readonly title: string; readonly details: string; readonly hint: string }
  | { readonly _tag: "Older"; readonly name: string; readonly title: string; readonly what: string; readonly hint: string; readonly lines: ReadonlyArray<CapabilityLine> }
  | {
    readonly _tag: "Form"; readonly form: Form; readonly defaultName: string; readonly production: boolean
    readonly busy: string | null; readonly error: string | null; readonly tested: string | null; readonly testedLines: ReadonlyArray<CapabilityLine>
    /** Whether it can be closed: a first run's form is the screen until a connection is added or opened. */
    readonly closable: boolean
  }

export interface ConnectScreen {
  readonly lede: string
  /** The first run's offer: the connection found on this machine. */
  readonly found: { readonly name: string; readonly text: string } | null
  /** The connections found but not saved (given or hosted, held for this run), under their own heading. */
  readonly held: ReadonlyArray<ConnectRow>
  /** The saved connections: those the files hold (decision 988). */
  readonly rows: ReadonlyArray<ConnectRow>
  readonly newSelected: boolean
  readonly placeholder: string | null
  readonly pane: Pane
}

const badgeOf = (c: ListedConnection): string =>
  c.kind === "memory" || c.source === "hosted" ? C.badge.memory : c.production ? C.badge.production
    : c.kind === "local" || isLoopback(c.url) ? C.badge.local : C.badge.remote

const whereOf = (c: ListedConnection) => c.module ?? c.url

/** A capability as a line: its label, its value in words, its tone. */
export const lineOf = (c: Capability): CapabilityLine => ({
  label: C.capability[c.name],
  value: c.name === "writes"
    ? c.state === "on" ? C.state.writesOn : c.state === "off" ? (c.said === readOnlyWrites.said ? C.state.writesReadOnly : C.state.writesOff)
      : c.state === "absent" ? C.state.absent : C.state.unknown(c.said)
    : c.state === "on" ? C.state.on : c.state === "off" ? C.state.off(c.said) : c.state === "absent" ? C.state.absent : C.state.unknown(c.said),
  tone: c.state,
  instead: c.instead === null ? null : C.instead(c.instead)
})

export const linesOf = (map: CapabilityMap): ReadonlyArray<CapabilityLine> =>
  CAPABILITY_NAMES.flatMap((n) => map.capabilities.filter((c) => c.name === n).map(lineOf))

const failedPane = (name: string, f: ConnectFailure): Pane => {
  const kind = C.failed[f.kind]
  return {
    _tag: "Failed", head: C.failed.head(name), title: typeof kind.title === "function" ? kind.title(name) : kind.title,
    details: C.failed.answered(f.route, f.status, f.message), hint: kind.hint
  }
}

/** The writes lines of a connection's map: off, on, the token's role, production. */
const writesOf = (c: ListedConnection, map: CapabilityMap): ReadonlyArray<string> => [
  roleOf(map) === "reader" ? C.reader : c.writes ? C.writesAreOn : C.writesAreOff,
  ...(c.production ? [C.production] : [])
]

const mapPane = (c: ListedConnection, result: AsyncResult.AsyncResult<ProbeResult, SettingsError>): Pane => {
  if (result._tag === "Initial") return { _tag: "Waiting", text: C.probing(c.name) }
  if (result._tag === "Failure") {
    const e = result.cause.reasons.find((r) => r._tag === "Fail")
    return failedPane(c.name, { kind: "bad-answer", route: "", status: null, message: e !== undefined && e._tag === "Fail" ? (e.error as SettingsError).message : "" })
  }
  const r = result.value
  if (r._tag === "Failed") return failedPane(c.name, r.failure)
  const missing = missingOf(r.map)
  if (missing.length > 0)
    return { _tag: "Older", name: c.name, title: C.older.title, what: C.older.what(missing.map((m) => C.capability[m])), hint: C.older.hint, lines: linesOf(r.map) }
  return {
    _tag: "Map", name: c.name, url: whereOf(c), source: r.map.source === "probed" ? C.probed : C.served,
    probedWhy: r.map.source === "probed" ? C.probedWhy : null, lines: linesOf(r.map), writes: writesOf(c, r.map), reader: roleOf(r.map) === "reader"
  }
}

const formPane = (model: ConnectModel, form: Form): Pane => {
  const spec = specOf(form)
  const tested = model.tested
  return {
    _tag: "Form", form, defaultName: specOf({ ...form, name: "" }).name, production: spec.production,
    busy: model.busy === "testing" ? C.form.testing : model.busy === "saving" ? C.form.saving : null,
    error: model.error,
    tested: tested === null ? null : tested._tag === "Failed" ? `${C.failed[tested.failure.kind].hint} ${C.failed.answered(tested.failure.route, tested.failure.status, tested.failure.message)}`
      : C.form.answers(tested.map.capabilities.filter((c) => c.state === "on").length),
    testedLines: tested !== null && tested._tag === "Probed" ? linesOf(tested.map) : [],
    closable: model.form !== null
  }
}

/** Connect's fixed words, as both hosts label it (the web here, the terminal with #343): its heading, its list, the
 *  map's headings and buttons, and the form's fields. */
export const connectLabels = {
  eyebrow: C.eyebrow, title: C.title, saved: C.saved, held: C.held, current: C.current, newConnection: C.newConnection, newHint: C.newHint,
  connected: C.connected, serves: C.serves, open: C.open, openHint: C.openHint, writes: C.writes, anyway: C.older.anyway,
  buttons: { retry: C.buttons.retry, test: C.buttons.test, save: C.buttons.save, cancel: C.buttons.cancel, refresh: C.buttons.refresh },
  form: {
    title: C.form.title, kind: C.form.kind,
    kinds: { url: C.form.kinds.url, local: C.form.kinds.local, memory: C.form.kinds.memory },
    url: C.form.url, module: C.form.module, moduleHint: C.form.moduleHint, tokenEnv: C.form.tokenEnv, tokenHint: C.form.tokenHint,
    name: C.form.name, nameHint: C.form.nameHint, colour: C.form.colour,
    colours: { clay: C.form.colours.clay, claySoft: C.form.colours.claySoft, sage: C.form.colours.sage, gold: C.form.colours.gold, muted: C.form.colours.muted },
    writes: C.form.writes, writesHint: C.form.writesHint, production: C.form.production, productionHint: C.form.productionHint,
    types: C.form.types, typesHint: C.form.typesHint, saved: C.form.saved
  },
  /** The key hints Connect's status bar shows. */
  keys: copy.keys.connect
} as const

const hostOf = (url: string) => { try { return new URL(url).host } catch { return url } }

/** The lede over a saved list of `saved` rows: the first run's only while it is empty (decision 988, ticket 448). The
 *  screen gives it the count of the rows it draws, never another. */
export const ledeOf = (saved: number): string => saved === 0 ? C.firstRun : C.lede

/** Connect's screen, from its model, its list's Query and the picked connection's map Query. */
export const connectScreen = (
  props: { readonly current: string },
  model: ConnectModel,
  saved: AsyncResult.AsyncResult<Listing, SettingsError>,
  map: AsyncResult.AsyncResult<ProbeResult, SettingsError>
): ConnectScreen => {
  if (saved._tag !== "Success") {
    const e = saved._tag === "Failure" ? saved.cause.reasons.find((r) => r._tag === "Fail") : undefined
    const message = e !== undefined && e._tag === "Fail" ? (e.error as SettingsError).message : null
    return { lede: C.lede, found: null, held: [], rows: [], newSelected: false, placeholder: message === null ? C.loading : copy.failed(message), pane: { _tag: "Waiting", text: C.loading } }
  }
  const s = saved.value
  const lists = connectLists(s)
  const rowOf = (c: ListedConnection): ConnectRow => ({
    name: c.name, badge: badgeOf(c), detail: `${whereOf(c)} · ${C.source[c.source]}`,
    lastUsed: c.lastUsed ?? C.neverUsed, writes: c.writes ? C.writesOn : C.writesOff, colour: c.colour,
    selected: model.cursor === c.name, current: c.name === props.current
  })
  const held = lists.found.map(rowOf), rows = lists.saved.map(rowOf)
  const given = foundOf(s)
  const found = given === undefined ? null : { name: given.name, text: C.found(given.name, hostOf(given.url)) }
  const form = model.form ?? (s.firstRun ? blankForm : null)
  const picked = s.connections.find((c) => c.name === model.selected)
  const pane: Pane = form !== null ? formPane(model, form) : picked !== undefined ? mapPane(picked, map) : { _tag: "Waiting", text: C.loading }
  return { lede: ledeOf(rows.length), found, held, rows, newSelected: model.cursor === null, placeholder: null, pane }
}

/** The status bar's line for the connection's map: each capability's state, and whether it was probed. */
export const briefOf = (result: AsyncResult.AsyncResult<ProbeResult, SettingsError>): string => {
  if (result._tag !== "Success") return copy.capabilities.probing
  const r = result.value
  if (r._tag === "Failed") return copy.failed(C.failed.answered(r.failure.route, r.failure.status, r.failure.message).split("\n")[0]!)
  const parts = r.map.capabilities.filter((c) => c.name !== "list" && c.name !== "inspect")
    .map((c) => copy.capabilities.part(C.capability[c.name], c.name === "writes" ? lineOf(c).value : c.state === "on" ? C.state.on : c.state === "absent" ? C.state.absent : c.state))
  return copy.capabilities.brief(parts, r.map.source === "probed")
}

/** A screen's unsupported state, from the map, for a capability it needs (`null` while it is served or not known
 *  to be missing): what is not served, Shem's reason, and what to use instead. */
export const unsupportedOf = (
  result: AsyncResult.AsyncResult<ProbeResult, SettingsError>,
  name: Capability["name"]
): { readonly eyebrow: string; readonly title: string; readonly why: string; readonly instead: string | null } | null => {
  if (result._tag !== "Success" || result.value._tag !== "Probed") return null
  const c = result.value.map.capabilities.find((x) => x.name === name)
  if (c === undefined || (c.state !== "off" && c.state !== "absent")) return null
  const U = copy.capabilities.unsupported
  return {
    eyebrow: U.eyebrow, title: U.title(C.capability[name]),
    why: c.state === "absent" ? U.absent : c.said ?? U.absent,
    instead: c.instead === null ? null : U.instead(c.instead)
  }
}
