/**
 * The console's frame: a stack of screens (Enter in, Esc out, guide "Focus and Esc"), the `:` line that names a
 * view (`:actors`, `:events`, guide §9's aliases), the size the host reports, and the connection's status (an
 * Atom). Navigation lives here, in the core, rather than in a host's router, so Esc means the same on both hosts:
 * the browser's address follows the stack (`hrefOf`), and the terminal's first screen comes from argv (`parse`).
 */
import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { Connection } from "./atoms.ts"
import { copy } from "./copy.ts"
import { crumb } from "./layout.ts"

export const Screen = UiSchema.TaggedEnum({
  Actors: {},
  Actor: { type: Schema.String, key: Schema.String },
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
  height: Schema.Number
})
export type ConsoleModel = typeof ConsoleModel.Type

/** A route as a path: `/`, `/actors/<type>/<key>`, `/events`. */
export const hrefOf = (screen: Screen): string =>
  Screen.match(screen, {
    Actors: () => "/",
    Actor: ({ type, key }) => `/actors/${encodeURIComponent(type)}/${encodeURIComponent(key)}`,
    Events: () => "/events"
  })

/** The stack a path opens: the list beneath what it names (so Esc goes back to the list). Unknown: the list. */
export const parse = (path: string | undefined): ReadonlyArray<Screen> => {
  const list = Screen.Actors()
  if (path === undefined) return [list]
  const parts = path.replace(/^#/, "").split("?")[0]!.split("/").filter((p) => p !== "")
  try {
    if (parts.length === 1 && parts[0] === "events") return [list, Screen.Events()]
    if (parts.length === 3 && parts[0] === "actors") return [list, Screen.Actor({ type: decodeURIComponent(parts[1]!), key: decodeURIComponent(parts[2]!) })]
  } catch { /* (a part that does not decode: the list) */ }
  return [list]
}

export const top = (model: ConsoleModel): Screen => model.stack[model.stack.length - 1]!

/** The breadcrumb of the screen shown, cut to `width`. */
export const crumbOf = (model: ConsoleModel, app: string, tab?: string): string =>
  crumb(Screen.match(top(model), {
    Actors: () => [app, copy.screens.actors],
    Actor: ({ type, key }) => [app, type, key, ...(tab === undefined ? [] : [tab])],
    Events: () => [app, copy.screens.events]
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
  props: Schema.Struct({ start: Schema.NonEmptyArray(Screen), width: Schema.Number, height: Schema.Number }),
  model: ConsoleModel,
  message: ConsoleMessage,
  reads: { connection: Connection }
}).logic({
  init: ($) => ({ stack: $.props.start, palette: null, note: null, width: $.props.width, height: $.props.height }),
  update: ($, message) => reduce($.model, message)
})
