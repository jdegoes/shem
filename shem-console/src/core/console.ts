/**
 * The console's frame: a stack of screens (Enter in, Esc out, guide "Focus and Esc"), the `:` line that names a
 * view (`:actors`, `:events`, guide §9's aliases), the size the host reports, the connection it shows (by name), and
 * the connection's status (an Atom). Navigation lives here, in the core, rather than in a host's router, so Esc means
 * the same on both hosts; the first screens come from a deep link (`routes.ts`: the browser's address, the
 * terminal's argv), resolved to its connection by name (C7).
 */
import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { Tab } from "./actor-detail.ts"
import { Connection } from "./atoms.ts"
import { conn } from "./connections.ts"
import { copy } from "./copy.ts"
import { ConnectionInfo } from "./domain.ts"
import { crumb } from "./layout.ts"

export const Screen = UiSchema.TaggedEnum({
  Actors: {},
  /** One actor, on its `tab` (the State tab when none is named). */
  Actor: { type: Schema.String, key: Schema.String, tab: Schema.optional(Tab) },
  Events: {}
})
export type Screen = typeof Screen.Type

export const ConsoleMessage = UiSchema.TaggedEnum({
  OpenedActor: { type: Schema.String, key: Schema.String },
  RequestedView: { view: Schema.Literals(["actors", "events"]) },
  RequestedBack: {},
  OpenedPalette: {},
  ChangedPalette: { text: Schema.String },
  SubmittedPalette: {},
  Resized: { width: Schema.Number, height: Schema.Number }
})
export type ConsoleMessage = typeof ConsoleMessage.Type

export const ConsoleModel = Schema.Struct({
  stack: Schema.NonEmptyArray(Screen),
  /** The `:` line's text while it is open, else `null`. */
  palette: Schema.NullOr(Schema.String),
  /** The command line's last message (an unknown view), cleared by the next key that does something. */
  note: Schema.NullOr(Schema.String),
  width: Schema.Number,
  height: Schema.Number,
  /** The connection shown, by its name: the breadcrumb's first part. */
  connection: Schema.String
})
export type ConsoleModel = typeof ConsoleModel.Type

export const top = (model: ConsoleModel): Screen => model.stack[model.stack.length - 1]!

/** The breadcrumb of the screen shown, cut to `width`. */
export const crumbOf = (model: ConsoleModel, tab?: string): string =>
  crumb(Screen.match(top(model), {
    Actors: () => [model.connection, copy.screens.actors],
    Actor: ({ type, key }) => [model.connection, type, key, ...(tab === undefined ? [] : [tab])],
    Events: () => [model.connection, copy.screens.events]
  }), model.width)

const push = (model: ConsoleModel, screen: Screen): ConsoleModel =>
  ({ ...model, stack: [...model.stack, screen], palette: null, note: null })

export const reduce = (model: ConsoleModel, message: ConsoleMessage): ConsoleModel => {
  switch (message._tag) {
    case "OpenedActor":
      return push(model, Screen.Actor({ type: message.type, key: message.key }))
    case "RequestedView": {
      const screen = message.view === "events" ? Screen.Events() : Screen.Actors()
      // (the list is the stack's floor: naming it goes back to it)
      if (screen._tag === "Actors") return { ...model, stack: [model.stack[0]!], palette: null, note: null }
      return top(model)._tag === screen._tag ? { ...model, palette: null, note: null } : push(model, screen)
    }
    case "RequestedBack":
      if (model.palette !== null) return { ...model, palette: null }
      if (model.note !== null) return { ...model, note: null }
      return model.stack.length > 1 ? { ...model, stack: model.stack.slice(0, -1) as unknown as ConsoleModel["stack"] } : model
    case "OpenedPalette":
      return { ...model, palette: "", note: null }
    case "ChangedPalette":
      return model.palette === null ? model : { ...model, palette: message.text }
    case "SubmittedPalette": {
      if (model.palette === null) return model
      const word = model.palette.trim().replace(/^:/, "")
      if (word === "events" || word === "actors") return reduce(model, ConsoleMessage.RequestedView({ view: word }))
      return { ...model, palette: null, note: copy.palette.unknown(word) }
    }
    case "Resized":
      return { ...model, width: Math.max(1, Math.floor(message.width)), height: Math.max(1, Math.floor(message.height)) }
  }
}

export const ConsoleLogic = Component.define({
  name: "Console",
  props: Schema.Struct({
    start: Schema.NonEmptyArray(Screen),
    width: Schema.Number,
    height: Schema.Number,
    /** The connection the link resolved to (`routes.ts`); a local one when none is given. */
    connection: Schema.optional(ConnectionInfo),
    /** What the link could not open, shown until the next key (`land`'s note). */
    note: Schema.optional(Schema.NullOr(Schema.String))
  }),
  model: ConsoleModel,
  message: ConsoleMessage,
  reads: { connection: Connection }
}).logic({
  init: ($) => ({
    stack: $.props.start, palette: null, note: $.props.note ?? null, width: $.props.width, height: $.props.height,
    connection: ($.props.connection ?? conn({ url: "http://127.0.0.1", types: [] })).name
  }),
  update: ($, message) => reduce($.model, message)
})
