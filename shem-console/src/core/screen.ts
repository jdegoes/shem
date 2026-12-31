/**
 * The screens the console shows, as data (decision 918): the frame's stack holds these, and a deep link names one
 * (`routes.ts`). Its own module, so the frame (`console.ts`) and the routes can each import it.
 */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Tab } from "./actor-detail.ts"

export const Screen = UiSchema.TaggedEnum({
  Actors: {},
  /** The actors of one type (the sidebar's type beneath Actors). */
  ActorsOfType: { type: Schema.String },
  /** One actor, on its `tab` (the State tab when none is named). */
  Actor: { type: Schema.String, key: Schema.String, tab: Schema.optional(Tab) },
  Events: {}
})
export type Screen = typeof Screen.Type

/** A screen at the stack's floor: a list, which stays mounted under what it opens. */
export const isFloor = (screen: Screen): boolean => screen._tag === "Actors" || screen._tag === "ActorsOfType"

