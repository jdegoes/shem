/**
 * The actor detail's screen with the guide's header, bands and tabs (guide §4, C12; ticket 202), as data: what the
 * web's detail draws today and the terminal's will with #347. A host maps it onto its own elements and adds nothing
 * but layout and colour.
 *
 * - **The header** names the actor's status, its id (copied whole), its last stored turn, its mode, its revision,
 *   its open receipts and the provider, and the write verbs with More. The latest attempt shows only when it came
 *   after the last stored turn (trouble.ts's `attemptShown`). Until Shem serves an actor's status and revision (#250,
 *   #258) the status is read from `inspect` (unreadable, else active while it serves an invocation, else idle) and
 *   both carry the "as inspected" mark.
 * - **The band** names its trouble (trouble.ts), with the item it opens at.
 * - **Narrow widths** (below 1200 px on the web): the header keeps turn, mode and version and folds the rest behind
 *   `⋯`, and the verbs fold into More (`fold`).
 * - **The Golem ask**, in place of everything, until the agent is opened.
 */
import type { AsyncResult } from "effect/reactivity"
import { type ActorDetailModel, type DetailAction, DetailAction as Actions, inspectCommand, tabOf } from "./actor-detail.ts"
import { copy } from "./copy.ts"
import type { Held, Served } from "./invocations.ts"
import type { ActorDetail, ShemError } from "./domain.ts"
import { stateLines } from "./layout.ts"
import type { Provider } from "./live.ts"
import { statuses, type Status } from "./tokens.ts"
import type { Tab207 } from "./actor-tabs.ts"
import { type AnyTab, attemptLabel, attemptShown, GUIDE_TABS, OVERDUE_MARGIN, outboxOf, requestsOf, servingOf, timerItem, timersOf, type Trouble, troubleOf, troublesOf, type TroubleKind } from "./trouble.ts"

/** The width, in pixels, below which the header folds (guide §4: 1200 px on the web, 120 columns in the terminal). */
export const FOLD_PX = 1200
/** The same in the terminal: the columns below which its header folds (guide §4). */
export const FOLD_COLUMNS = 120

/**
 * The tabs whose own Logic the terminal draws (ticket 347, decision 1274), and the ticket that brings each other one.
 * A tab a host does not draw shows which ticket brings it, and owns no key there: the header keeps that key.
 */
export const TERMINAL_TABS: ReadonlyArray<AnyTab> = ["state", "history", "events"]
export const TERMINAL_LATER: Readonly<Partial<Record<AnyTab, number>>> = { invocations: 350, modes: 351, timers: 351, outbox: 351, graph: 351, agent: 351 }

export interface Fact {
  readonly id: "turn" | "mode" | "version" | "receipts" | "provider"
  readonly label: string
  readonly value: string
  /** What qualifies it (the revision's "last stored turn", "as inspected"). */
  readonly note: string | null
  /** Folded behind `⋯` at narrow widths. */
  readonly folds: boolean
}

export interface TableBody {
  readonly caption: string
  readonly columns: ReadonlyArray<string>
  readonly rows: ReadonlyArray<{ readonly id: string; readonly cells: ReadonlyArray<string>; readonly focused: boolean; readonly late: boolean }>
  readonly empty: string
}

export type Body =
  | { readonly _tag: "State"; readonly caption: string; readonly lines: ReadonlyArray<string> }
  | { readonly _tag: "Events" }
  | { readonly _tag: "Invocations"; readonly serving: ReadonlyArray<Served>; readonly held: ReadonlyArray<Held>; readonly focus: string | undefined }
  | { readonly _tag: "NotHere"; readonly text: string }
  /** A tab of ticket 207's (Modes, Timers, Outbox, Graph, Agent), drawn by its own Logic (actor-tabs.ts). */
  | { readonly _tag: "Tab"; readonly tab: Tab207; readonly detail: ActorDetail; readonly focus: string | undefined; readonly now: number }

export interface ActorScreen {
  readonly title: string
  /** The id the copy button copies: `<type> <key>`. */
  readonly id: string
  /** The copy button's label. */
  readonly copyLabel: string
  /** The Golem ask, in place of the rest, until the agent is opened. */
  readonly ask: {
    readonly eyebrow: string; readonly head: string; readonly text: string; readonly why: string
    readonly command: string; readonly open: string; readonly back: string; readonly openKey: string; readonly backKey: string
  } | null
  /** The status chip: its status (its word and glyph from the token table) and the "as inspected" mark. */
  readonly status: { readonly status: Status; readonly text: string; readonly asInspected: string | null } | null
  readonly facts: ReadonlyArray<Fact>
  /** Why the header is "as inspected", said once beside it. */
  readonly inspectedNote: string | null
  /** Its trouble, in its tone, with the status whose ink the terminal draws it in (a defect's, or caution's). */
  readonly band: { readonly kind: TroubleKind; readonly text: string; readonly tone: "rose" | "gold"; readonly status: Status } | null
  /** The header's verbs, each with its key; `null` on a tab that binds the key itself (`TAB_OWNS`, ticket 497). */
  readonly actions: ReadonlyArray<{ readonly action: DetailAction; readonly label: string; readonly key: string | null }>
  readonly more: { readonly label: string; readonly items: ReadonlyArray<{ readonly id: string; readonly label: string; readonly key: string | null; readonly off: string | null }> }
  /** Narrow: the folded facts and verbs go behind `⋯` and More. */
  readonly fold: boolean
  readonly tabs: ReadonlyArray<{ readonly tab: AnyTab; readonly label: string; readonly selected: boolean; readonly count: string | null }>
  readonly tab: AnyTab
  readonly body: Body | null
  readonly placeholder: string | null
  readonly note: string | null
  readonly keys: ReadonlyArray<readonly [string, string]>
}

const KEYS: { readonly [A in DetailAction]: string } = { invoke: "c", retry: "r", rewind: "b", edit: "e", fork: "f", hold: "H", cancel: "x" }
/**
 * The keys a tab binds itself (ticket 497, decision 1252): one owner per key shown. On such a tab the header's verb of
 * that key keeps its button but not the key, and the detail's shortcut of it gives way to the tab's (Invocations' `x`
 * interrupts the invocation shown, so the header's Cancel is clicked there, not keyed).
 * Law: no key a tab owns is a key the header offers on it (test/unit/actor-detail.test.ts).
 */
export const TAB_OWNS: Partial<Readonly<Record<AnyTab, ReadonlyArray<string>>>> = {
  invocations: [copy.keyActs.interrupt], timers: [copy.keyActs.cancel], agent: [copy.keyActs.interrupt]
}
/** Whether `tab` binds `key` itself (`TAB_OWNS`), where the host draws that tab (`drawn`; every tab when absent). */
export const tabOwns = (tab: AnyTab, key: string, drawn?: ReadonlyArray<AnyTab>): boolean =>
  TAB_OWNS[tab]?.includes(key) === true && (drawn === undefined || drawn.includes(tab))

/** The status a header shows: the served one where there is one, else what `inspect` says (unreadable, else active
 *  while it serves an invocation, else idle). */
export const statusOf = (d: ActorDetail, served: ActorDetailModel["status"]): Status =>
  served !== undefined ? served.status : !d.readable ? "unreadable" : d.serving.length > 0 ? "active" : "idle"

const time = (iso: string) => iso.length >= 16 ? iso.slice(11, 16) : iso

/** The band's text for a trouble. */
export const bandOf = (t: Trouble, storedTurn: number): { readonly text: string; readonly tone: "rose" | "gold" } => {
  const B = copy.actor.band
  switch (t.kind) {
    case "defect": {
      const a = t.attempt!
      return { tone: "rose", text: attemptShown(storedTurn, a) ? B.defect(attemptLabel(a), a.method, time(a.at), a.error) : B.defectStoredAfter(attemptLabel(a), a.method, time(a.at), storedTurn) }
    }
    case "unreadable": return { tone: "rose", text: B.unreadable(t.reason ?? "") }
    case "overdue-timer": return { tone: "gold", text: B.overdue(t.timer?.method ?? t.timer?.wire ?? t.item ?? "", time(t.timer?.at ?? ""), copy.actor.late(t.lateMs ?? 0)) }
    case "stuck-receipt": return { tone: "gold", text: B.stuck(t.item) }
    case "slow-turn": return { tone: "gold", text: B.slow(t.item) }
    case "backlog": return { tone: "gold", text: B.backlog(t.item) }
    case "over-budget": return { tone: "gold", text: B.overBudget }
  }
}

/** The hints a detail's status bar shows: the guide's tabs where a host draws them, else the first slice's. */
export const detailHints = (guideTabs: boolean) => guideTabs ? copy.keys.actor : copy.keys.detail

const bodyOf = (d: ActorDetail, tab: AnyTab, model: ActorDetailModel, now: number, drawn: ReadonlyArray<AnyTab> | undefined): Body => {
  const C = copy.actor.body
  const later = TERMINAL_LATER[tab]
  // (ticket 347: a tab the host does not draw yet says which ticket brings it)
  if (drawn !== undefined && !drawn.includes(tab)) return { _tag: "NotHere", text: C.terminalLater(copy.tabs[tab], later ?? 347) }
  switch (tab) {
    case "state": {
      const all = stateLines(d)
      const scroll = Math.min(model.scroll, Math.max(0, all.length - model.viewport))
      return { _tag: "State", caption: copy.detail.stateAfter(d.turn), lines: all.slice(scroll, scroll + model.viewport) }
    }
    case "events": return { _tag: "Events" }
    case "history": return { _tag: "NotHere", text: C.history }
    // (ticket 206: its own Logic, invocations.ts, over what inspect shows it serves and holds)
    case "invocations": return { _tag: "Invocations", serving: servingOf(d), held: requestsOf(d), focus: model.focus }
    // (ticket 207: each its own Logic, actor-tabs.ts, over what inspect read)
    case "modes": case "timers": case "outbox": case "graph": case "agent":
      return { _tag: "Tab", tab, detail: d, focus: model.focus, now }
  }
}

export const actorScreenOf = (
  props: {
    readonly type: string; readonly key: string; readonly provider?: Provider | undefined; readonly url?: string | undefined; readonly px?: number | undefined
    /** The terminal's: its columns, which the header folds by (`FOLD_COLUMNS`) in place of `px`. */
    readonly columns?: number | undefined
    /** The tabs whose own Logic the host draws; every tab when absent (the web's). */
    readonly drawn?: ReadonlyArray<AnyTab> | undefined
  },
  model: ActorDetailModel,
  result: AsyncResult.AsyncResult<ActorDetail, ShemError> | undefined,
  now: number
): ActorScreen => {
  const A = copy.actor
  const title = `${props.type} ${props.key}`
  const tab = tabOf(model)
  const tabs = GUIDE_TABS.map((t, i) => ({ tab: t, label: `${i + 1} ${copy.tabs[t]}`, selected: t === tab, count: null as string | null }))
  const fold = props.columns !== undefined ? props.columns < FOLD_COLUMNS : (props.px ?? FOLD_PX) < FOLD_PX
  const actions = Actions.literals.map((action) => ({ action, label: A.actions[action], key: tabOwns(tab, KEYS[action], props.drawn) ? null : KEYS[action] }))
  const more = {
    label: A.more, items: [
      { id: "whatIf", label: A.moreItems.whatIf, key: null, off: A.notYet },
      { id: "export", label: A.moreItems.export, key: null, off: A.notYet },
      { id: "exportTest", label: A.moreItems.exportTest, key: null, off: A.notYet },
      { id: "command", label: A.moreItems.command, key: "y", off: null }
    ]
  }
  const base = { title, id: title, copyLabel: A.copyId, actions, more, fold, tabs, tab, note: model.note ?? null }
  const empty = { ask: null, status: null, facts: [], inspectedNote: null, band: null, body: null }
  if (model.gate === "ask") {
    const K = copy.actor.ask
    return {
      ...base, ...empty, placeholder: null, keys: copy.keys.ask,
      ask: { eyebrow: K.eyebrow(props.type, props.key), head: K.head, text: K.text, why: K.why, open: K.open, back: K.back, openKey: K.openKey, backKey: K.backKey,
        command: inspectCommand(props.type, props.key, props.url) }
    }
  }
  const keys = detailHints(true)
  if (result === undefined || result._tag === "Initial") return { ...base, ...empty, placeholder: copy.detail.loading, keys }
  if (result._tag === "Failure") {
    const error = result.cause.reasons.find((r) => r._tag === "Fail")
    const message = error !== undefined && error._tag === "Fail" ? (error.error as ShemError).message : copy.detail.readFailed
    return { ...base, ...empty, placeholder: copy.failed(message), keys }
  }
  const d = result.value
  const served = model.status
  const s = statusOf(d, served)
  const inspected = served === undefined
  const attempt = served?.attempt
  const shown = attemptShown(d.turn, attempt)
  const revision = served?.revision
  const facts: ReadonlyArray<Fact> = [
    { id: "turn", label: A.heads.turn, value: d.turn === 0 ? A.noTurn : copy.detail.turn(d.turn), note: shown ? A.attempt(attemptLabel(attempt!), attempt!.revision) : null, folds: false },
    { id: "mode", label: A.heads.mode, value: d.mode === null ? copy.detail.noMode : d.mode.name, note: null, folds: false },
    { id: "version", label: A.heads.version, value: revision ?? A.revisionNotServed, note: inspected ? A.asInspected : A.lastStored, folds: false },
    { id: "receipts", label: A.heads.receipts, value: String(d.serving.length), note: null, folds: true },
    { id: "provider", label: A.heads.provider, value: props.provider === undefined || props.provider === "unknown" ? A.providerUnknown : props.provider, note: null, folds: true }
  ]
  const trouble = troubleOf(troublesOf(d, served, now))
  const band = trouble === undefined ? null : (() => {
    const b = bandOf(trouble, d.turn)
    return { kind: trouble.kind, ...b, status: b.tone === "rose" ? "defect" as const : "caution" as const }
  })()
  const counted = tabs.map((t) => ({
    ...t, count: t.tab === "invocations" && d.serving.length > 0 ? String(d.serving.length) : t.tab === "timers" && d.timers.length > 0 ? String(d.timers.length) : null
  }))
  return {
    ...base, tabs: counted, ask: null, placeholder: null, keys,
    status: { status: s, text: `${statuses[s].web} ${statuses[s].word}`, asInspected: inspected ? A.asInspected : null },
    facts, inspectedNote: inspected ? A.asInspectedWhy : null, band, body: bodyOf(d, tab, model, now, props.drawn)
  }
}
