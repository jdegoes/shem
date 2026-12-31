/**
 * Two actors of one type side by side (guide §3, "compare two marked rows (`d`)"; use case 45): each one's state as
 * its leaf paths, a row a path, with the paths whose values differ marked. Read-only: two `InspectActor` reads, each
 * live as the detail is. Ticket 200 opens it from the list; #203 adds the State tab's typed views and a scrubber on
 * each side.
 */
import { Duration, Schema, Stream } from "effect"
import { Component, Subscription, UiSchema } from "effect/ui"
import type { AsyncResult } from "effect/reactivity"
import { InspectActor, turnsOf } from "./actor-detail.ts"
import { copy } from "./copy.ts"
import type { ActorDetail, ShemError } from "./domain.ts"
import { actorKey, invalidations } from "./live.ts"

/** `json`'s leaves by path (`total`, `lines.0.sku`), each as its JSON text; an empty object or list is a leaf. */
export const leaves = (json: unknown, prefix = ""): ReadonlyMap<string, string> => {
  const out = new Map<string, string>()
  const walk = (v: unknown, path: string) => {
    if (v !== null && typeof v === "object" && Object.keys(v).length > 0) {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, path === "" ? k : `${path}.${k}`)
    } else out.set(path === "" ? "(root)" : path, JSON.stringify(v ?? null))
  }
  walk(json, prefix)
  return out
}

/** Every path of either state, in order (the first's, then those only the second has), with both values and
 *  whether they differ; `undefined` where a state has no such path. */
export const compared = (a: unknown, b: unknown): ReadonlyArray<{ readonly path: string; readonly a: string | undefined; readonly b: string | undefined; readonly differs: boolean }> => {
  const x = leaves(a), y = leaves(b)
  const paths = [...x.keys(), ...[...y.keys()].filter((p) => !x.has(p))]
  return paths.map((path) => ({ path, a: x.get(path), b: y.get(path), differs: x.get(path) !== y.get(path) }))
}

export const CompareMessage = UiSchema.TaggedEnum({
  Refreshed: {},
  Scrolled: { by: Schema.Number }
})
export type CompareMessage = typeof CompareMessage.Type

export const CompareModel = Schema.Struct({ generation: Schema.Number, scroll: Schema.Number })
export type CompareModel = typeof CompareModel.Type

/** "Add as column" (ticket 345, use case 45): a differing path, for the list the two came from. */
export const CompareEvents = UiSchema.TaggedEnum({ AddedColumn: { path: Schema.String } })

export const CompareLogic = Component.define({
  name: "Compare",
  props: Schema.Struct({
    type: Schema.String, key: Schema.String, other: Schema.String, active: Schema.Boolean, rows: Schema.Number,
    /** The columns a terminal draws it in (ticket 345). */
    width: Schema.optional(Schema.Number)
  }),
  model: CompareModel,
  message: CompareMessage,
  events: CompareEvents,
  queries: {
    a: { query: InspectActor, args: ({ props, model }) => ({ type: props.type, key: props.key, generation: model.generation }) },
    b: { query: InspectActor, args: ({ props, model }) => ({ type: props.type, key: props.other, generation: model.generation }) }
  }
}).logic({
  init: () => ({ generation: 0, scroll: 0 }),
  update: ($, message) => message._tag === "Refreshed" ? { ...$.model, generation: $.model.generation + 1 } : { ...$.model, scroll: Math.max(0, $.model.scroll + message.by) },
  subscriptions: ({ props }) => [
    props.active && Subscription.make("turns", [props.type, props.key, props.other], ([type, key, other]) =>
      Stream.merge(turnsOf(type, key), turnsOf(type, other)).pipe(Stream.map(() => CompareMessage.Refreshed()))),
    props.active && Subscription.make("written", [props.type, props.key, props.other], ([type, key, other]) =>
      invalidations([actorKey({ type, key }), actorKey({ type, key: other })]).pipe(Stream.debounce(Duration.millis(100)), Stream.map(() => CompareMessage.Refreshed())))
  ]
})

export interface CompareScreen {
  readonly title: string
  readonly caption: string
  readonly sides: readonly [string, string] | null
  /** The table's columns: the mark, the path, then each side. */
  readonly heads: readonly [string, string, string, string] | null
  readonly differ: string | null
  readonly rows: ReadonlyArray<{ readonly path: string; readonly mark: string; readonly a: string; readonly b: string; readonly differs: boolean }>
  readonly placeholder: string | null
}

const messageOf = (r: AsyncResult.AsyncResult<ActorDetail, ShemError>): string | null => {
  if (r._tag !== "Failure") return null
  const f = r.cause.reasons.find((x) => x._tag === "Fail")
  return f !== undefined && f._tag === "Fail" ? (f.error as ShemError).message : copy.detail.readFailed
}

export const compareScreen = (
  props: { readonly type: string; readonly key: string; readonly other: string; readonly rows: number },
  model: CompareModel,
  a: AsyncResult.AsyncResult<ActorDetail, ShemError>,
  b: AsyncResult.AsyncResult<ActorDetail, ShemError>
): CompareScreen => {
  const title = copy.compare.title(props.type, props.key, props.other)
  const failed = messageOf(a) ?? messageOf(b)
  if (failed !== null) return { title, caption: copy.compare.caption, sides: null, heads: null, differ: null, rows: [], placeholder: copy.failed(failed) }
  if (a._tag !== "Success" || b._tag !== "Success") return { title, caption: copy.compare.caption, sides: null, heads: null, differ: null, rows: [], placeholder: copy.detail.loading }
  const all = compared(a.value.state, b.value.state)
  const sides = [copy.compare.side(props.key, a.value.turn), copy.compare.side(props.other, b.value.turn)] as const
  const start = Math.min(model.scroll, Math.max(0, all.length - props.rows)), end = start + Math.max(1, props.rows)
  return {
    title, caption: copy.compare.caption,
    sides, heads: [copy.compare.mark, copy.compare.path, sides[0], sides[1]],
    differ: copy.compare.differ(all.filter((r) => r.differs).length),
    rows: all.slice(start, end).map((r) => ({ path: r.path, mark: r.differs ? copy.compare.mark : "", a: r.a ?? copy.none, b: r.b ?? copy.none, differs: r.differs })),
    placeholder: null
  }
}
