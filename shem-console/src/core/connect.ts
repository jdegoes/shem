/**
 * Connect (guide §1, C1 to C3): the connections this console holds and those saved in the user's and the project's
 * files (project.ts); the capability map of the one picked (C2); a form to add one (a URL, a local `shem dev`, a
 * module served in memory), tested before it is added; and the switch to another connection.
 *
 * Its rules are host-free: the list moves by name, never by index alone, so a list that reloads keeps the cursor on
 * its connection; Enter on a connection shows its map, and Enter again (or Open) switches to it. A switch is an
 * event the frame records (`switchTo`, console.ts) for its host to follow (the web opens the connection's link in
 * the tab; the terminal, #343, rebuilds its client), since a tab's session is its connection.
 */
import { Effect, Schema } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { ProbeResult } from "./capabilities.ts"
import { defaultName, isLoopback } from "./connections.ts"
import { connectLists, type ConnectionSpec, ConnectionSpec as Spec, problemsOf } from "./project.ts"
import { BandColour, ConnectionKind } from "./saved.ts"
import { LoadSaved, ProbeConnection, Settings } from "./settings.ts"

/** The form's text fields. */
export const TextField = Schema.Literals(["url", "module", "types", "tokenEnv", "name"])
export type TextField = typeof TextField.Type

export const Form = Schema.Struct({
  kind: ConnectionKind,
  url: Schema.String,
  module: Schema.String,
  /** The actor types, comma or space separated. */
  types: Schema.String,
  tokenEnv: Schema.String,
  name: Schema.String,
  colour: BandColour,
  writes: Schema.Boolean,
  /** `null`: production follows the URL (on for any URL off this machine, guide §1). */
  production: Schema.NullOr(Schema.Boolean)
})
export type Form = typeof Form.Type

export const blankForm: Form = { kind: "url", url: "", module: "", types: "", tokenEnv: "", name: "", colour: "clay", writes: false, production: null }

export const ConnectMessage = UiSchema.TaggedEnum({
  MovedCursor: { by: Schema.Number },
  RequestedOpen: {},
  RequestedNew: {},
  RequestedRefresh: {},
  ClosedForm: {},
  ChangedField: { field: TextField, value: Schema.String },
  PickedKind: { kind: ConnectionKind },
  PickedColour: { colour: BandColour },
  ToggledWrites: {},
  ToggledProduction: {},
  RequestedTest: {},
  Tested: { result: ProbeResult },
  FailedTest: { message: Schema.String },
  RequestedSave: {},
  Added: { name: Schema.String },
  FailedAdd: { message: Schema.String },
  /** Open `name` in this tab (the first run's Found, an older Shem's Connect anyway). */
  RequestedSwitch: { name: Schema.String }
})
export type ConnectMessage = typeof ConnectMessage.Type

export const ConnectEvents = UiSchema.TaggedEnum({ Switched: { name: Schema.String } })

export const ConnectModel = Schema.Struct({
  /** The row the cursor is on, by name; `null` on the last row, New connection. */
  cursor: Schema.NullOr(Schema.String),
  /** The connection whose capability map is shown. */
  selected: Schema.NullOr(Schema.String),
  /** Bumped to read the list again (after an add) or a map again (R). */
  savedGeneration: Schema.Number,
  probeGeneration: Schema.Number,
  /** The new connection's form, while it is open. */
  form: Schema.NullOr(Form),
  /** The form's last Test. */
  tested: Schema.NullOr(ProbeResult),
  busy: Schema.NullOr(Schema.Literals(["testing", "saving"])),
  /** The last Test's or add's failure, as Shem or the backend said it. */
  error: Schema.NullOr(Schema.String)
})
export type ConnectModel = typeof ConnectModel.Type

export const connectInit = (current: string): ConnectModel =>
  ({ cursor: current, selected: current, savedGeneration: 0, probeGeneration: 0, form: null, tested: null, busy: null, error: null })

/** The form as a connection spec: the name defaults to the URL's (`local` on loopback) or the module's file name. */
export const specOf = (form: Form): ConnectionSpec => {
  const url = form.url.trim().replace(/\/+$/, ""), module = form.module.trim(), tokenEnv = form.tokenEnv.trim()
  const memory = form.kind === "memory"
  const name = form.name.trim() !== "" ? form.name.trim()
    : memory ? (module.split(/[\\/]/).pop() ?? "").replace(/\.[^.]*$/, "") || "memory"
    : defaultName(url)
  return {
    name, kind: form.kind, url: memory ? "" : url, module: memory ? module : "",
    types: memory ? [] : form.types.split(/[\s,]+/).filter((t) => t !== ""),
    tokenEnv: tokenEnv === "" || memory ? null : tokenEnv,
    colour: form.colour, writes: form.writes,
    production: form.production ?? (!memory && url !== "" && !isLoopback(url))
  }
}

/** The rows' names, in order, and then the New connection row (`null`). */
const rowsOf = (names: ReadonlyArray<string>): ReadonlyArray<string | null> => [...names, null]

const formOf = (model: ConnectModel, firstRun: boolean): Form | null => model.form ?? (firstRun ? blankForm : null)

const edit = (model: ConnectModel, firstRun: boolean, f: (form: Form) => Form): ConnectModel => {
  const form = formOf(model, firstRun) ?? blankForm
  return { ...model, form: f(form), tested: null, error: null }
}

/** Connect's rules, given the connections' names in order (the list's Query) and whether it is a first run. */
export const reduce = (model: ConnectModel, message: ConnectMessage, names: ReadonlyArray<string>, firstRun = false): ConnectModel => {
  switch (message._tag) {
    case "MovedCursor": {
      const rows = rowsOf(names)
      const at = Math.max(0, rows.indexOf(model.cursor))
      return { ...model, cursor: rows[Math.min(Math.max(0, at + message.by), rows.length - 1)] ?? null }
    }
    case "RequestedOpen":
      if (model.cursor === null || !names.includes(model.cursor)) return { ...model, form: model.form ?? blankForm, tested: null, error: null }
      return model.selected === model.cursor ? model : { ...model, selected: model.cursor, form: null }
    case "RequestedNew":
      return { ...model, form: model.form ?? blankForm, cursor: null, tested: null, error: null }
    case "RequestedRefresh":
      return { ...model, probeGeneration: model.probeGeneration + 1, savedGeneration: model.savedGeneration + 1 }
    case "ClosedForm":
      return { ...model, form: null, tested: null, error: null, busy: null }
    case "ChangedField":
      return edit(model, firstRun, (f) => ({ ...f, [message.field]: message.value }))
    case "PickedKind":
      return edit(model, firstRun, (f) => ({ ...f, kind: message.kind }))
    case "PickedColour":
      return edit(model, firstRun, (f) => ({ ...f, colour: message.colour }))
    case "ToggledWrites":
      return edit(model, firstRun, (f) => ({ ...f, writes: !f.writes }))
    case "ToggledProduction":
      return edit(model, firstRun, (f) => ({ ...f, production: !(f.production ?? specOf(f).production) }))
    case "RequestedTest": {
      const form = formOf(model, firstRun)
      if (form === null) return model
      const problems = problemsOf(specOf(form))
      return problems.length > 0 ? { ...model, form, error: problems.join(" "), tested: null } : { ...model, form, busy: "testing", error: null, tested: null }
    }
    case "Tested":
      return { ...model, busy: null, tested: message.result }
    case "FailedTest":
      return { ...model, busy: null, error: message.message }
    case "RequestedSave": {
      const form = formOf(model, firstRun)
      if (form === null) return model
      const problems = problemsOf(specOf(form))
      return problems.length > 0 ? { ...model, form, error: problems.join(" ") } : { ...model, form, busy: "saving", error: null }
    }
    case "Added":
      return {
        ...model, busy: null, form: null, tested: null, error: null, cursor: message.name, selected: message.name,
        savedGeneration: model.savedGeneration + 1, probeGeneration: model.probeGeneration + 1
      }
    case "FailedAdd":
      return { ...model, busy: null, error: message.message }
    case "RequestedSwitch":
      return model
  }
}

export class TestConnection extends Command.Service<TestConnection>()("shem-console/TestConnection", {
  args: { spec: Spec },
  success: ConnectMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const settings = yield* Settings
    return ({ spec }) => settings.test(spec).pipe(Effect.match({
      onSuccess: (result) => ConnectMessage.Tested({ result }),
      onFailure: (e) => ConnectMessage.FailedTest({ message: e.message })
    }))
  }))
}

export class AddConnection extends Command.Service<AddConnection>()("shem-console/AddConnection", {
  args: { spec: Spec },
  success: ConnectMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const settings = yield* Settings
    return ({ spec }) => settings.add(spec).pipe(Effect.match({
      onSuccess: () => ConnectMessage.Added({ name: spec.name }),
      onFailure: (e) => ConnectMessage.FailedAdd({ message: e.message })
    }))
  }))
}

export const ConnectLogic = Component.define({
  name: "Connect",
  props: Schema.Struct({
    /** The connection this tab is on, by name. */
    current: Schema.String,
    active: Schema.Boolean,
    rows: Schema.Number,
    width: Schema.Number
  }),
  model: ConnectModel,
  message: ConnectMessage,
  events: ConnectEvents,
  queries: {
    saved: { query: LoadSaved, args: ({ model }) => ({ generation: model.savedGeneration }) },
    map: { query: ProbeConnection, args: ({ model }) => model.selected === null ? undefined : { name: model.selected, generation: model.probeGeneration } }
  }
}).logic({
  init: ($) => connectInit($.props.current),
  update: ($, message) => {
    const saved = $.queries.saved
    // (in the order Connect draws them: found, then saved; decision 988)
    const lists = saved._tag === "Success" ? connectLists(saved.value) : undefined
    const names = lists === undefined ? [$.props.current] : [...lists.found, ...lists.saved].map((c) => c.name)
    const firstRun = saved._tag === "Success" && saved.value.firstRun
    const next = reduce($.model, message, names, firstRun)
    switch (message._tag) {
      case "RequestedOpen": {
        const map = $.queries.map
        const switching = $.model.cursor !== null && $.model.cursor === $.model.selected && names.includes($.model.cursor) && map._tag === "Success" && map.value._tag === "Probed"
        return switching ? $.set(next).emit(ConnectEvents.Switched({ name: $.model.cursor! })) : next
      }
      case "RequestedSwitch":
        return $.set(next).emit(ConnectEvents.Switched({ name: message.name }))
      case "RequestedTest":
        return next.busy === "testing" ? $.set(next).run(TestConnection.make({ spec: specOf(next.form!) })) : next
      case "RequestedSave":
        return next.busy === "saving" ? $.set(next).run(AddConnection.make({ spec: specOf(next.form!) })) : next
      default:
        return next
    }
  }
})
