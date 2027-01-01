/**
 * The key-hint law (ticket 475, decision 1230), beside the status line's (decision 1190): no key hint is shown whose
 * action cannot happen on the screen as it now is. A list tells the frame what it shows (`Shown`: its rows, and the
 * arrivals waiting), and the frame offers of the screen's keys only those that can act on it. A key that acts on the
 * screen itself (refresh, back, pause, a new connection) always can.
 */
import { Schema } from "effect"
import { Component } from "effect/ui"
import { copy } from "./copy.ts"

/** What a list shows now: its rows, and the arrivals waiting for `n` (the Actors list's only). The Invocations tab's
 *  (ticket 206) adds whether the invocation shown is running (`x` interrupts it) and, while its steps have the keys,
 *  how many it has. */
export const Shown = Schema.Struct({ rows: Schema.Number, fresh: Schema.optional(Schema.Number), running: Schema.optional(Schema.Boolean), steps: Schema.optional(Schema.Number) })
export type Shown = typeof Shown.Type

/** Before a list has told the frame anything, it shows nothing: it is still loading. */
export const nothingShown: Shown = { rows: 0 }

type Needs = ReadonlyArray<readonly [string, (s: Shown) => boolean]>
const A = copy.keyActs
/** The keys that act on a list's rows: moving needs another row to move to, opening and marking a row at all. */
export const ON_ROWS: Needs = [
  [A.move, (s) => s.rows > 1], [A.edges, (s) => s.rows > 1], [A.open, (s) => s.rows > 0], [A.mark, (s) => s.rows > 0],
  [A.compare, (s) => s.rows > 1]
]
/** The Actors list's: its rows', and `n`, which shows the arrivals waiting, only while some are. */
export const ON_LIST: Needs = [...ON_ROWS, [A.showNew, (s) => (s.fresh ?? 0) > 0]]

/** Of `keys`, those that can happen on a list showing `shown`, in their order. */
export const offered = <K extends readonly [string, string]>(keys: ReadonlyArray<K>, shown: Shown, needs: Needs = ON_ROWS): ReadonlyArray<K> =>
  keys.filter(([key]) => needs.find(([k]) => k === key)?.[1](shown) ?? true)

export const same = (a: Shown, b: Shown) => a.rows === b.rows && (a.fresh ?? 0) === (b.fresh ?? 0) && (a.running ?? false) === (b.running ?? false) && a.steps === b.steps

/** `step`, what a list's `update` returned, with `Shown` told to the frame when what it shows changed: only where
 *  the host asked for it (the list's `tells` prop), so a Story over the Logic alone sees no extra event. */
export const telling = <M, S>(
  $: { readonly model: M; readonly props: { readonly tells?: boolean | undefined }; readonly set: (m: M) => any },
  step: S, shownOf: (model: M) => Shown, told: (shown: Shown) => unknown
): S => {
  if ($.props.tells !== true) return step
  const stepped = Component.isStep(step)
  const before = shownOf($.model), after = shownOf(stepped ? (step as any).model as M : step as unknown as M)
  if (same(before, after)) return step
  return (stepped ? (step as any).emit(told(after)) : $.set(step as unknown as M).emit(told(after))) as S
}
