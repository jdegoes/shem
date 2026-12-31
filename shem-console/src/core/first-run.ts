/**
 * The first run (guide 1 Connect, "First run"; ticket 336): what the console shows when it has no connection to open,
 * neither a `--url` nor a saved one. It says how to make one (`shem console --url ... --token-env ...`) and where saved
 * connections live. The Connect screen's list and form are ticket 343's (the terminal) and 197's (the web); this is
 * the state before either exists.
 */
import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"

export const FirstRunMessage = UiSchema.TaggedEnum({
  Resized: { width: Schema.Number, height: Schema.Number }
})
export type FirstRunMessage = typeof FirstRunMessage.Type

export const FirstRunModel = Schema.Struct({ width: Schema.Number, height: Schema.Number })
export type FirstRunModel = typeof FirstRunModel.Type

export const FirstRunLogic = Component.define({
  name: "FirstRun",
  props: Schema.Struct({
    width: Schema.Number,
    height: Schema.Number,
    /** What the link could not open (a connection it names that is not saved), else `null`. */
    note: Schema.NullOr(Schema.String),
    /** How many connections are saved (none, or several and none of them the last). */
    saved: Schema.Number
  }),
  model: FirstRunModel,
  message: FirstRunMessage
}).logic({
  init: ($) => ({ width: $.props.width, height: $.props.height }),
  update: (_$, message) => ({ width: Math.max(1, Math.floor(message.width)), height: Math.max(1, Math.floor(message.height)) })
})
