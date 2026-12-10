/**
 * A harness root's steering and compaction bookkeeping, shared by `Harness.loop` and `ClaudeAgent.harness`
 * (decisions 184, 185, 186, 271, and pass 89). Internal: not API.
 *
 * Steering: `steers` keeps what `steer` added; a prompt reads it from where it began (`steeringStart`). While
 * prompts are open nothing is removed (each open prompt holds indices into it): an ended prompt's steering is
 * marked (`took`), and once no prompt is open the marked steering is dropped, and steering no step took stays for
 * the next prompt. A prompt's start is recorded by the root (`starts`, by invocation key) at its next turn, so a
 * failed prompt, whose failure carries no reply, marks only the steering from its own start.
 *
 * Compactions: what prompts add while a compaction runs is kept, per compaction (`sinceCompacts`, by invocation
 * key), after its summary.
 *
 * A state stored before pass 88 (`taken`, one `sinceCompact`) decodes, and is migrated at the root's next turn
 * that writes it (`observe`): `taken` as every index below it taken, and the one list as each compaction's open
 * then. A compaction that starts before that turn summarizes the history without that list's tail (`summarized`),
 * so the list is its own too.
 */
import { Exit, Schema } from "effect"
import * as Model from "../Model.js"

/** The fields of a harness root's state that keep its steering and compactions (every new field optional, and the
 *  old ones kept, so a state stored before decodes; `observe` migrates them). */
export const bookkeepingFields = {
  history: Schema.Array(Model.Entry),
  steers: Schema.Array(Schema.String),
  /** (before pass 88) how far into `steers` ended prompts read: migrated as every index below it taken */
  taken: Schema.optionalKey(Schema.Number),
  /** which of `steers` some step of an ended prompt took, while other prompts are open (dropped once none is) */
  took: Schema.optionalKey(Schema.Array(Schema.Number)),
  /** where each open prompt began reading `steers`, by its invocation's key (recorded at the root's next turn) */
  starts: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  /** (before pass 88) what prompts added while any compaction ran: migrated as each open compaction's own */
  sinceCompact: Schema.optionalKey(Schema.Array(Model.Entry)),
  /** what prompts added while each compaction runs, by its invocation's key (kept after its summary) */
  sinceCompacts: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Model.Entry)))
}
/** The bookkeeping part of a harness root's state, as stored (old fields included). */
export interface Bookkeeping {
  readonly history: ReadonlyArray<Model.Entry>
  readonly steers: ReadonlyArray<string>
  readonly taken?: number
  readonly took?: ReadonlyArray<number>
  readonly starts?: Readonly<Record<string, number>>
  readonly sinceCompact?: ReadonlyArray<Model.Entry>
  readonly sinceCompacts?: Readonly<Record<string, ReadonlyArray<Model.Entry>>>
}
/** The bookkeeping as the helpers write it: migrated, no old field. */
export interface Kept {
  readonly history: ReadonlyArray<Model.Entry>
  readonly steers: ReadonlyArray<string>
  readonly took?: ReadonlyArray<number>
  readonly starts?: Readonly<Record<string, number>>
  readonly sinceCompacts?: Readonly<Record<string, ReadonlyArray<Model.Entry>>>
}
/** A state with its bookkeeping rewritten: its other fields as they were, the bookkeeping as `Kept`. */
export type Rewritten<S extends Bookkeeping> = Omit<S, keyof Bookkeeping> & Kept

/** What the root's invocations are, open: its `serving` (only the slots the bookkeeping reads). */
export interface Serving {
  readonly prompt: Readonly<Record<string, unknown>>
  readonly compact: Readonly<Record<string, unknown>>
}
/** What a prompt's reply tells the bookkeeping: what it added, and the steering it took (`[from, steered)`). */
export interface Took {
  readonly transcript: ReadonlyArray<Model.Entry>
  readonly steered?: number | undefined
  readonly from?: number | undefined
}
/** How an invocation of the root ended (`ended`): with its result, or not. */
export type Outcome<A> = { readonly ok: true; readonly key: string; readonly result: A } | { readonly ok: false; readonly key: string }
/** An `on.ended` handler's call and outcome, as the bookkeeping reads them. */
export const outcomeOf = <A>(key: string, outcome: Exit.Exit<A, unknown>): Outcome<A> =>
  Exit.isSuccess(outcome) ? { ok: true, key, result: outcome.value } : { ok: false, key }

/** Where a starting prompt begins reading steering: past what other open prompts were given (theirs), else at
 *  the start (once no prompt is open, only steering no step took is left; an old state's `taken`, until migrated). */
export const steeringStart = (h: Bookkeeping & { readonly open: number }): number => h.open > 1 ? h.steers.length : h.taken ?? 0
/** The history a starting compaction summarizes: all of it, but, in a state stored before pass 88 and not yet
 *  migrated, without its one list's tail (what prompts added while the compactions open then ran), which the
 *  migration gives every open compaction as its own, to keep after its summary. */
export const summarized = (h: Bookkeeping): ReadonlyArray<Model.Entry> =>
  h.sinceCompact === undefined ? h.history : h.history.slice(0, Math.max(0, h.history.length - h.sinceCompact.length))

const keysOf = (r: Readonly<Record<string, unknown>> | undefined): ReadonlyArray<string> => r === undefined ? [] : Object.keys(r)
const markedOf = (s: Kept): ReadonlyArray<number> => s.took ?? []
/** The state's other fields, without any bookkeeping field (they are written back, as `Kept`). */
const others = <S extends Bookkeeping>(s: S): Omit<S, keyof Bookkeeping> => {
  const { history: _h, steers: _s, taken: _a, took: _b, starts: _c, sinceCompact: _d, sinceCompacts: _e, ...rest } = s
  return rest
}
/** The bookkeeping, without the optional fields that hold nothing. */
const kept = (k: { history: ReadonlyArray<Model.Entry>; steers: ReadonlyArray<string>; took?: ReadonlyArray<number> | undefined; starts?: Readonly<Record<string, number>> | undefined; sinceCompacts?: Readonly<Record<string, ReadonlyArray<Model.Entry>>> | undefined }): Kept => ({
  history: k.history, steers: k.steers,
  ...(k.took !== undefined && k.took.length > 0 ? { took: k.took } : {}),
  ...(k.starts !== undefined && Object.keys(k.starts).length > 0 ? { starts: k.starts } : {}),
  ...(k.sinceCompacts !== undefined && Object.keys(k.sinceCompacts).length > 0 ? { sinceCompacts: k.sinceCompacts } : {})
})

/**
 * The root's view at one of its turns, before it acts: an old state migrated, and the start of every prompt that
 * started since its last turn recorded. Between two root turns the state does not change, so a prompt that started
 * then began where `steeringStart` read that state: past `steers` if a prompt recorded before was still open,
 * else at the start (if several started with none open before, the first of them began at the start and gives its
 * first step all that steering; each is recorded there, and its failure drops only what that first step takes).
 * `ending`: the invocation this turn hears end (no longer in `serving`).
 */
export const observe = (s: Bookkeeping, serving: Serving, ending?: { readonly prompt?: string; readonly compact?: string }): Kept => {
  // prompts: recorded starts of the prompts still open (or ending now); new ones recorded
  const promptsNow = [...keysOf(serving.prompt), ...(ending?.prompt !== undefined ? [ending.prompt] : [])]
  const recorded = s.starts ?? {}
  const starts: Record<string, number> = {}
  for (const k of promptsNow) if (Object.hasOwn(recorded, k)) starts[k] = recorded[k]!
  const before = Object.keys(starts).length > 0
  for (const k of promptsNow) if (!Object.hasOwn(starts, k)) starts[k] = before ? s.steers.length : s.taken ?? 0
  // an old state's `taken`: every index below it taken (dropped at once if no prompt is open)
  let steers = s.steers
  let took = s.took ?? (s.taken === undefined ? [] : Array.from({ length: Math.min(s.taken, s.steers.length) }, (_, i) => i))
  if (s.took === undefined && s.taken !== undefined && promptsNow.length === 0) { const t = new Set(took); steers = steers.filter((_, i) => !t.has(i)); took = [] }
  // compactions: each open one's list (an old state's one list: each compaction open now's, as `summarized` reads it)
  const compactsNow = [...keysOf(serving.compact), ...(ending?.compact !== undefined ? [ending.compact] : [])]
  const lists: Record<string, ReadonlyArray<Model.Entry>> = {}
  for (const k of compactsNow) {
    lists[k] = s.sinceCompact !== undefined ? s.sinceCompact
      : s.sinceCompacts !== undefined && Object.hasOwn(s.sinceCompacts, k) ? s.sinceCompacts[k]! : []
  }
  return kept({ history: s.history, steers, took, starts, sinceCompacts: lists })
}

/** `steer`: the steering is added (after the root's view is taken: a prompt started before it began without it). */
export const steered = <S extends Bookkeeping>(state: S, text: string, serving: Serving): Rewritten<S> => {
  const k = observe(state, serving)
  return { ...others(state), ...kept({ ...k, steers: [...k.steers, text] }) }
}

/**
 * A prompt ended (`ended.prompt`): its exchange joins the history, and each open compaction's list; the steering
 * it took is marked taken: `[from, steered)` of its reply, or, if it failed, all steering from its recorded start
 * (a failed prompt's steering goes with it; steering given before it started is not its). Once no prompt is open,
 * the taken steering is dropped, and steering no step took stays for the next prompt (decision 184).
 */
export const endedPrompt = <S extends Bookkeeping>(state: S, input: Outcome<Took>, serving: Serving): Rewritten<S> => {
  const k = observe(state, serving, { prompt: input.key })
  const open = keysOf(serving.prompt).filter((x) => x !== input.key).length
  const added = input.ok ? input.result.transcript : []
  const start = k.starts?.[input.key] ?? 0
  const from = input.ok ? input.result.from ?? start : start
  const to = input.ok ? input.result.steered ?? k.steers.length : k.steers.length
  const took = new Set(markedOf(k))
  for (let i = from; i < Math.min(to, k.steers.length); i++) took.add(i)
  const lists = Object.fromEntries(Object.entries(k.sinceCompacts ?? {}).map(([c, l]) => [c, [...l, ...added]]))
  const starts = Object.fromEntries(Object.entries(k.starts ?? {}).filter(([p]) => p !== input.key))
  const history = [...k.history, ...added]
  return { ...others(state), ...(open > 0
    ? kept({ history, steers: k.steers, took: [...took].sort((a, b) => a - b), starts, sinceCompacts: lists })
    : kept({ history, steers: k.steers.filter((_, i) => !took.has(i)), sinceCompacts: lists })) }
}

/** A compaction ended (`ended.compact`): its summary replaces the history it summarized, followed by what prompts
 *  added while it ran (its own list: what it did not see); the other compactions keep theirs. */
export const endedCompact = <S extends Bookkeeping>(state: S, input: Outcome<string>, serving: Serving): Rewritten<S> => {
  const k = observe(state, serving, { compact: input.key })
  const own = k.sinceCompacts?.[input.key] ?? []
  const lists = Object.fromEntries(Object.entries(k.sinceCompacts ?? {}).filter(([c]) => c !== input.key))
  return { ...others(state), ...kept({ ...k, history: input.ok ? [{ role: "summary" as const, text: input.result }, ...own] : k.history, sinceCompacts: lists }) }
}

/** `interrupt`: the open prompts end (interrupted, with no `ended` turn), and the steering goes. */
export const interruptedAll = <S extends Bookkeeping>(state: S, serving: Serving): Rewritten<S> => {
  const k = observe(state, serving)
  return { ...others(state), ...kept({ history: k.history, steers: [], sinceCompacts: k.sinceCompacts }) }
}
