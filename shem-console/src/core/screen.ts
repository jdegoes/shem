/**
 * The screens the console shows, as data (decision 918): the frame's stack holds these, and a deep link names one
 * (`routes.ts`). Its own module, so the frame (`console.ts`) and the routes can each import it.
 *
 * Ticket 200 adds a list's view to its screen (`ListView`: its query, its state columns and its sort), so a list's
 * address, and so its link and a saved view, carry the whole view; and `compare` to an actor's screen, the other
 * actor of a comparison (`d` on two marked rows).
 */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Tab } from "./actor-detail.ts"

/** The columns a list sorts by: last activity (the default, newest first, decision 757), type, key or turn. */
export const SortColumn = Schema.Literals(["activity", "type", "key", "turn"])
export type SortColumn = typeof SortColumn.Type

export const Sort = Schema.Struct({ by: SortColumn, desc: Schema.Boolean })
export type Sort = typeof Sort.Type

/** The list's own order: last activity, newest first. */
export const DEFAULT_SORT: Sort = { by: "activity", desc: true }

/** A list's view: its query (C6), the state paths added as columns (`state.total`), and its sort. Each part left out
 *  is the default: no query, no state column, last activity first. */
export const ListView = Schema.Struct({
  q: Schema.optional(Schema.String),
  cols: Schema.optional(Schema.Array(Schema.String)),
  sort: Schema.optional(Sort)
})
export type ListView = typeof ListView.Type

export const Screen = UiSchema.TaggedEnum({
  Actors: { view: Schema.optional(ListView) },
  /** The actors of one type (the sidebar's type beneath Actors). */
  ActorsOfType: { type: Schema.String, view: Schema.optional(ListView) },
  /** One actor, on its `tab` (the State tab when none is named); with `compare`, beside another actor of its type. */
  Actor: { type: Schema.String, key: Schema.String, tab: Schema.optional(Tab), compare: Schema.optional(Schema.String) },
  Events: {},
  /** The connection at a glance (C4, ticket 198). */
  Overview: {}
})
export type Screen = typeof Screen.Type

/** A screen at the stack's floor: a list, which stays mounted under what it opens. */
export const isFloor = (screen: Screen): boolean => screen._tag === "Actors" || screen._tag === "ActorsOfType"

/** `view` with its defaults left out (an empty query, no column, the default sort), or `undefined` when all are. */
export const viewOf = (view: ListView | undefined): ListView | undefined => {
  if (view === undefined) return undefined
  const q = view.q?.trim() ?? ""
  const cols = (view.cols ?? []).filter((c) => c !== "")
  const sort = view.sort === undefined || (view.sort.by === DEFAULT_SORT.by && view.sort.desc === DEFAULT_SORT.desc) ? undefined : view.sort
  const out = { ...(q === "" ? {} : { q }), ...(cols.length === 0 ? {} : { cols }), ...(sort === undefined ? {} : { sort }) }
  return Object.keys(out).length === 0 ? undefined : out
}

/** A list screen with `view` (its defaults left out). */
export const withView = (screen: Screen, view: ListView | undefined): Screen => {
  const v = viewOf(view)
  if (screen._tag === "Actors") return v === undefined ? Screen.Actors({}) : Screen.Actors({ view: v })
  if (screen._tag === "ActorsOfType") return v === undefined ? Screen.ActorsOfType({ type: screen.type }) : Screen.ActorsOfType({ type: screen.type, view: v })
  return screen
}

/** A list screen's view, if any. */
export const listViewOf = (screen: Screen): ListView | undefined =>
  screen._tag === "Actors" || screen._tag === "ActorsOfType" ? screen.view : undefined
