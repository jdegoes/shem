/**
 * An actor's trouble and where it opens (guide §4, "Opens at its trouble"; C12, ticket 202): the table both hosts
 * open actors by, host-free, so the web (#202) and the terminal (#347) open an actor at the same tab and item from
 * any list, link, palette result or agent card.
 *
 * - **The tabs.** The guide's tabs are 1 State, 2 History, 3 Modes, 4 Invocations, 5 Timers, 6 Outbox, 7 Graph and
 *   8 Agent (harness actors only); the first slice's Events tab (the actor's live tail) stays after them. The
 *   shared `Tab` (actor-detail.ts: State and Events, the terminal's today) is unchanged: the others are a
 *   `DetailTab`, held in a field of their own (`at`) and never with a `tab` beside it but State (`tabPair`), so a
 *   host that knows only `Tab` draws State for them (the terminal's gap until #347; decision 1101).
 * - **The troubles.** What Shem serves today names two, read from `inspect`: an unreadable snapshot (`readable`
 *   false) and an overdue timer (a timer past its time by more than `OVERDUE_MARGIN`, which allows decision 509's
 *   timer precision). The rest (a defect and its attempt, a stuck receipt, a slow turn, a backlog, over budget) come
 *   with an actor's status (`ActorStatus`, served once #250 and #258 land); until then the header's status and
 *   revision are marked "as inspected" (decision 1104).
 * - **The order.** An actor with several troubles opens at the first in the table's order (a defect first), unless
 *   it is opened from a check's query, which names its own (`troubleOf`'s `prefer`).
 */
import { Schema } from "effect"
import type { ActorDetail } from "./domain.ts"
/** The shared tabs (the first slice's, which both hosts draw): State and Events. Defined here, with no import, so
 *  that screen.ts and actor-detail.ts (which re-exports it) read it without an import cycle. */
export const Tab = Schema.Literals(["state", "events"])
export type Tab = typeof Tab.Type

/** The guide's tabs past the shared `Tab`: the web's until the terminal's ticket (#347) draws them. */
export const DetailTab = Schema.Literals(["history", "modes", "invocations", "timers", "outbox", "graph", "agent"])
export type DetailTab = typeof DetailTab.Type
/** Any tab of the detail. */
export const AnyTab = Schema.Literals(["state", "events", "history", "modes", "invocations", "timers", "outbox", "graph", "agent"])
export type AnyTab = typeof AnyTab.Type

/** The tabs in the order their digits select them on the web: the guide's 1 to 8, then Events (9). */
export const GUIDE_TABS: ReadonlyArray<AnyTab> = ["state", "history", "modes", "invocations", "timers", "outbox", "graph", "agent", "events"]

export const isDetailTab = (t: string): t is DetailTab => (DetailTab.literals as ReadonlyArray<string>).includes(t)
export const isTab = (t: string): t is Tab => t === "state" || t === "events"

/** A tab as the two fields that hold it: a shared `Tab`, or State with the `DetailTab` beside it. Never both but
 *  State: a host that reads only `tab` draws State for a tab it does not have. */
export const tabPair = (t: AnyTab): { readonly tab: Tab; readonly at: DetailTab | undefined } =>
  isDetailTab(t) ? { tab: "state", at: t } : { tab: t, at: undefined }

/** The tab a pair shows: `at` where it is set, else `tab`. */
export const shownTab = (pair: { readonly tab?: Tab | undefined; readonly at?: DetailTab | undefined }): AnyTab => pair.at ?? pair.tab ?? "state"

// ---------------------------------------------------------------- the troubles

export const TroubleKind = Schema.Literals(["defect", "unreadable", "overdue-timer", "stuck-receipt", "slow-turn", "backlog", "over-budget"])
export type TroubleKind = typeof TroubleKind.Type

/** The guide's table (§4, "Opens at its trouble"): the tab each trouble opens at. Its order is the order an actor
 *  with several opens by. */
export const OPENS_AT: { readonly [K in TroubleKind]: AnyTab } = {
  defect: "history",
  unreadable: "state",
  "overdue-timer": "timers",
  "stuck-receipt": "invocations",
  "slow-turn": "invocations",
  backlog: "invocations",
  "over-budget": "agent"
}
export const TROUBLE_ORDER: ReadonlyArray<TroubleKind> = Object.keys(OPENS_AT) as ReadonlyArray<TroubleKind>

/** A timer is overdue past its time plus this margin (decision 509 lets a timer fire a little late; decision 1104). */
export const OVERDUE_MARGIN = 60_000

/** A timer as `inspect` prints it (Shem's `Inspected.timers`): when, the wire, the method of a timed call and its
 *  timer's id. */
export interface Timer { readonly at: string; readonly wire: string; readonly method?: string; readonly timer?: string }
/** An invocation it serves, as `inspect` prints it: its handle, method and caller. */
export interface Serving { readonly handle: string; readonly method: string; readonly caller: string }
/** A request it made that has not ended: its slot, key, callee and handle. */
export interface Request { readonly slot: string; readonly key: string; readonly target: string; readonly handle: string }
/** A send stored and not delivered. */
export interface Outgoing { readonly to: string; readonly wire: string }

const field = (v: unknown, k: string): string | undefined => {
  const x = v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined
  return typeof x === "string" ? x : undefined
}
/** The inspect's routes, read from its JSON (a field it lacks reads as ""; one not a string, too). */
export const timersOf = (d: ActorDetail): ReadonlyArray<Timer> => d.timers.map((t) => {
  const method = field(t, "method"), timer = field(t, "timer")
  return { at: field(t, "at") ?? "", wire: field(t, "wire") ?? "", ...(method === undefined ? {} : { method }), ...(timer === undefined ? {} : { timer }) }
})
export const servingOf = (d: ActorDetail): ReadonlyArray<Serving> =>
  d.serving.map((s) => ({ handle: field(s, "handle") ?? "", method: field(s, "method") ?? "", caller: field(s, "caller") ?? "" }))
export const requestsOf = (d: ActorDetail): ReadonlyArray<Request> =>
  d.calls.map((c) => ({ slot: field(c, "slot") ?? "", key: field(c, "key") ?? "", target: field(c, "target") ?? "", handle: field(c, "handle") ?? "" }))
export const outboxOf = (d: ActorDetail): ReadonlyArray<Outgoing> => d.outbox.map((o) => ({ to: field(o, "to") ?? "", wire: field(o, "wire") ?? "" }))

/** An attempt: a turn that ran and stored nothing (a defect), as an actor's status names its latest. */
export const Attempt = Schema.Struct({
  /** The turn it would have been: one past the last stored turn when it ran. */
  turn: Schema.Number,
  method: Schema.String,
  /** When it ran (ISO 8601). */
  at: Schema.String,
  error: Schema.String,
  /** The code revision it ran on, where served (#258). */
  revision: Schema.optional(Schema.String)
})
export type Attempt = typeof Attempt.Type

/** A caution a check names on one actor (C21), with the item it is about (a receipt's handle). */
export const Caution = Schema.Struct({
  kind: Schema.Literals(["stuck-receipt", "slow-turn", "backlog", "over-budget"]),
  item: Schema.optional(Schema.String)
})
export type Caution = typeof Caution.Type

/**
 * An actor's status, as the header reads it once Shem serves one (#250, with the code revision; #258): its status,
 * the revision of its last stored turn, its latest attempt, and the cautions its checks name. Shem serves none yet,
 * so every header today is "as inspected"; this is the shape the header maps, not Shem's (provisional, decision
 * 1102).
 */
export const ActorStatus = Schema.Struct({
  status: Schema.Literals(["ok", "defect", "unreadable"]),
  revision: Schema.optional(Schema.String),
  attempt: Schema.optional(Attempt),
  cautions: Schema.optional(Schema.Array(Caution))
})
export type ActorStatus = typeof ActorStatus.Type

/** One trouble: its kind, the item it opens at (an attempt's label, a timer, a receipt's handle), and what the band
 *  says of it. */
export interface Trouble {
  readonly kind: TroubleKind
  readonly item: string | undefined
  /** An overdue timer's lateness, in ms; an attempt's error; an unreadable snapshot's reason. */
  readonly lateMs?: number
  readonly reason?: string
  readonly attempt?: Attempt
  readonly timer?: Timer
}

/** An attempt's label, as History and the header name it (`42✗`). */
export const attemptLabel = (a: Pick<Attempt, "turn">): string => `${a.turn}✗`

/** The header rule (guide §4): the latest attempt shows only when it came after the last stored turn. */
export const attemptShown = (storedTurn: number, attempt: Pick<Attempt, "turn"> | undefined): boolean =>
  attempt !== undefined && attempt.turn > storedTurn

/** A timer's id for the Timers tab's focus: its timer id where it has one, else its time and wire. */
export const timerItem = (t: Timer): string => t.timer ?? `${t.at} ${t.method ?? t.wire}`

/** Every trouble of an actor, in the table's order: from its `inspect` (`detail`), and from its status where one is
 *  served (`status`), at `now`. */
export const troublesOf = (detail: ActorDetail, status: ActorStatus | undefined, now: number): ReadonlyArray<Trouble> => {
  const out: Array<Trouble> = []
  const attempt = status?.attempt
  if (status?.status === "defect" && attempt !== undefined)
    out.push({ kind: "defect", item: attemptLabel(attempt), attempt })
  if (!detail.readable || status?.status === "unreadable")
    out.push({ kind: "unreadable", item: undefined, ...(detail.reason === undefined ? {} : { reason: detail.reason }) })
  const late = timersOf(detail)
    .map((t) => ({ t, late: now - Date.parse(t.at) }))
    .filter((x) => Number.isFinite(x.late) && x.late > OVERDUE_MARGIN)
    .sort((a, b) => b.late - a.late)
  if (late.length > 0) out.push({ kind: "overdue-timer", item: timerItem(late[0]!.t), lateMs: late[0]!.late, timer: late[0]!.t })
  for (const c of status?.cautions ?? []) out.push({ kind: c.kind, item: c.item })
  return [...out].sort((a, b) => TROUBLE_ORDER.indexOf(a.kind) - TROUBLE_ORDER.indexOf(b.kind))
}

/** The trouble an actor opens at: the first in the table's order, or `prefer`'s (a check's query names its own)
 *  where it has that one; `undefined` with none. */
export const troubleOf = (troubles: ReadonlyArray<Trouble>, prefer?: TroubleKind): Trouble | undefined =>
  (prefer === undefined ? undefined : troubles.find((t) => t.kind === prefer)) ?? troubles[0]

/** Where an actor opens: its trouble's tab and item, else State. */
export const opensAt = (trouble: Trouble | undefined): { readonly tab: AnyTab; readonly item: string | undefined } =>
  trouble === undefined ? { tab: "state", item: undefined } : { tab: OPENS_AT[trouble.kind], item: trouble.item }
