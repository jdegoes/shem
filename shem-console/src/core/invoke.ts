/**
 * Invoke on existing actors (ticket 461; guide "Writes", web and terminal): `c` on an actor's detail, or on a list's
 * focused or marked rows of one type, asks Shem for the type's methods (`GET /<actor>?methods`, ticket 459) and:
 *
 * 1. **Picks the method** from that list, in its definition's order (one method is picked at once).
 * 2. **Fills its argument** in a form made from the argument's JSON Schema (schema-form.ts), each input checked
 *    against the schema before anything is sent: Review stays on the form, saying why, while the value is refused.
 * 3. **Confirms in the dialog frame** (ticket 208, dialog-frame.ts): the frame's rows, its Reason field, decision
 *    1151's "This runs even if … has changed since this view", the typed word on production, Copy as command (`shem
 *    call`, one line an actor), its run button. Its send is the frame's (`sendOnce`), one call an actor in turn.
 * 4. **Shows the answer** as the frame does, and checks it against the method's schemas: a result against its
 *    result schema, a typed error (Shem's 422) against its error schema.
 *
 * Where the route is not served (an older Shem answers the request as its listing, or not at all), Invoke closes with
 * decision 967's note: what decides is the answer, never the provider's name.
 */
import { Effect, Schema } from "effect"
import { AtomRegistry, Reactivity } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { ShemClient } from "./client.ts"
import { copy } from "./copy.ts"
import { commandOf, Write } from "./dialogs.ts"
import {
  actionOf, canRun, FrameMessage, FrameModel, FrameRead, frameInit, frameOf, type FrameScreen, frameScreen, Phase,
  reduce as frameReduce, sendOnce, unsupportedWritesAtom, withReason
} from "./dialog-frame.ts"
import { ActorDetail, ConnectionInfo, ServedMethod, type ShemError } from "./domain.ts"
import { CopyText } from "./saved-views.ts"
import { BOOLS, checkedValue, type FormProblem, type FormRow, formOf, formRows, type Inputs, NO_INPUTS, setInput, validate } from "./schema-form.ts"

const I = copy.invoke

/** What Invoke opens on: one type's actors, by key (one, or the marked rows). */
export const Invoked = Schema.Struct({
  type: Schema.String,
  keys: Schema.NonEmptyArray(Schema.String),
  /** Where `c` was pressed: on rows (a list's, a defect's), or on the actor's screen; decision 967's note says which. */
  from: Schema.Literals(["rows", "actor"])
})
export type Invoked = typeof Invoked.Type

export const InvokeProps = Schema.Struct({
  connection: ConnectionInfo,
  target: Invoked,
  /** The actor as the view read it, where one was (the frame's expected turn). */
  actor: Schema.optional(ActorDetail),
  /** When the view read (ms since the epoch); `null` where nothing was read. */
  readAt: Schema.NullOr(Schema.Number),
  now: Schema.Number,
  /** The terminal's width, in columns (the web sizes the dialog itself). */
  width: Schema.optional(Schema.Number)
})
export type InvokeProps = typeof InvokeProps.Type

export const Stage = Schema.Literals(["loading", "absent", "failed", "pick", "form", "frame"])
export type Stage = typeof Stage.Type

/** One actor's answer, once sent. */
export const Answer = Schema.Struct({ key: Schema.String, phase: Phase })
export type Answer = typeof Answer.Type

export const InvokeModel = Schema.Struct({
  stage: Stage,
  /** Why the stage is `absent` or `failed`. */
  note: Schema.NullOr(Schema.String),
  methods: Schema.Array(ServedMethod),
  /** The row the keys are on: a method in `pick`, a form row (or Review, past the last) in `form`. */
  focus: Schema.Number,
  /** The method picked, by its index in `methods`. */
  method: Schema.Number,
  inputs: Schema.Record(Schema.String, Schema.String),
  /** Why Review stayed on the form: the first problem with the value. */
  problem: Schema.NullOr(Schema.Struct({ path: Schema.String, message: Schema.String })),
  /** The argument the form made, once it is valid: what the frame sends. */
  argument: Schema.Json,
  frame: FrameModel,
  answers: Schema.Array(Answer)
})
export type InvokeModel = typeof InvokeModel.Type

export const InvokeMessage = UiSchema.TaggedEnum({
  HeardMethods: { methods: Schema.Array(ServedMethod) },
  /** The method list was not served (`absent`), or the request failed (`failed`). */
  MethodsFailed: { absent: Schema.Boolean, message: Schema.String },
  Moved: { by: Schema.Number },
  Picked: { index: Schema.Number },
  /** A form row's text set (typed, or picked from its options). */
  Changed: { key: Schema.String, text: Schema.String },
  /** A form row's value stepped: a choice or option to the next, a boolean or optional field flipped, a count. */
  Cycled: { key: Schema.String, by: Schema.Number },
  /** Review: the argument checked, and the frame opened with it where it is valid. */
  RequestedReview: {},
  /** Back from the frame to the form, the argument kept. */
  RequestedEdit: {},
  Frame: { message: FrameMessage },
  Answered: { answers: Schema.Array(Answer) },
  RequestedClose: {}
})
export type InvokeMessage = typeof InvokeMessage.Type

/** `Closed`; `Unserved` where the method list is not served here: the frame closes Invoke and says decision 967's
 *  note on its command line, as it did before the list was served. */
export const InvokeEvents = UiSchema.TaggedEnum({ Closed: {}, Unserved: { note: Schema.String } })

// ---------------------------------------------------------------- the commands

/** Whether a failure of the method list means the route is not served: a listing where the list should be (an older
 *  Shem reads `?methods` as `?limit`), a 404, a 405 or a 501. */
export const notServed = (e: ShemError): boolean => e.kind === "bad-answer" || e.kind === "not-found" || e.kind === "unsupported"

export class LoadMethods extends Command.Service<LoadMethods>()("shem-console/LoadMethods", {
  args: { type: Schema.String },
  success: InvokeMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return ({ type }) => client.methods(type).pipe(
      Effect.map((list): InvokeMessage => InvokeMessage.HeardMethods({ methods: list.methods })),
      Effect.catch((e: ShemError) => Effect.succeed(InvokeMessage.MethodsFailed({ absent: notServed(e), message: e.message }))))
  }))
}

/** The calls, one an actor in turn, each sent once through the frame's `sendOnce`; a 501 joins the connection's
 *  unsupported writes, as the frame's own `FrameWrite` has it. */
export class InvokeWrite extends Command.Service<InvokeWrite>()("shem-console/InvokeWrite", {
  args: { writes: Schema.Array(Write), connection: Schema.String },
  success: InvokeMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    const reactivity = yield* Reactivity.Reactivity
    const registry = yield* AtomRegistry.AtomRegistry
    return ({ writes, connection }) => Effect.forEach(writes, (write) => sendOnce(write).pipe(
      Effect.tap((phase) => Effect.sync(() => {
        if (phase._tag !== "Unsupported") return
        const all = registry.get(unsupportedWritesAtom), action = actionOf(write), had = all[connection] ?? []
        if (!had.includes(action)) registry.set(unsupportedWritesAtom, { ...all, [connection]: [...had, action] })
      })),
      Effect.map((phase): Answer => ({ key: write._tag === "Call" ? write.key : "", phase }))
    )).pipe(
      Effect.map((answers): InvokeMessage => InvokeMessage.Answered({ answers })),
      Effect.provideService(ShemClient, client),
      Effect.provideService(Reactivity.Reactivity, reactivity))
  }))
}

// ---------------------------------------------------------------- the form

export const methodOf = (model: InvokeModel): ServedMethod | undefined => model.methods[model.method]

/** The form's rows for the picked method: none for a method that takes no argument. */
export const rowsOf = (model: InvokeModel): ReadonlyArray<FormRow> => {
  const m = methodOf(model)
  return m === undefined || m.argument === undefined ? [] : formRows(formOf(m.argument), model.inputs)
}

/** The value the form makes, checked against the argument's schema: `null` for a method that takes none. */
export const argumentOf = (method: ServedMethod, inputs: Inputs): { readonly ok: true; readonly value: Schema.Json } | { readonly ok: false; readonly problem: FormProblem } =>
  method.argument === undefined ? { ok: true, value: null } : checkedValue(method.argument, inputs)

/** A row's value stepped by `by`: the next option, a flipped boolean or optional field, a longer or shorter list. */
export const cycled = (row: FormRow, by: number): string => {
  const wrap = (i: number, n: number) => String(((i % n) + n) % n)
  switch (row.takes) {
    case "bool": return BOOLS[(BOOLS.indexOf(row.text) + 1) % 2] ?? BOOLS[0]!
    case "toggle": return row.text === "1" ? "0" : "1"
    case "choice":
    // (a choice not yet picked steps to its first option, or back to its last)
    case "option": return row.options.length === 0 ? row.text : row.text === "" ? wrap(by > 0 ? 0 : -1, row.options.length) : wrap(Number(row.text) + by, row.options.length)
    case "count": return String(Math.max(0, (Number.parseInt(row.text, 10) || 0) + by))
    default: return row.text
  }
}

/** A row's value as both hosts show it: the text, the option picked, whether an optional field is given, a count. */
export const shownValue = (row: FormRow): string => {
  switch (row.takes) {
    case "choice":
    case "option": return row.options[Number(row.text)] ?? ""
    case "toggle": return row.text === "1" ? I.given : I.omitted
    case "count": return I.items(row.text === "" ? "0" : row.text)
    default: return row.text
  }
}

// ---------------------------------------------------------------- the frame step

/** The calls the frame sends: the method on each actor, with the argument (and the frame's Reason, where it fills). */
export const writesOf = (props: InvokeProps, model: InvokeModel): ReadonlyArray<Write> => {
  const m = methodOf(model)
  if (m === undefined) return []
  return props.target.keys.map((key) =>
    withReason(Write.Call({ type: props.target.type, key, method: m.name, argument: model.argument }), model.frame.reason))
}

const frameInput = (props: InvokeProps, model: InvokeModel, write: Write) => ({
  connection: props.connection, write, actor: model.frame.actor ?? props.actor, readAt: model.frame.readAt, now: props.now,
  unsupported: model.frame.unsupported
})

/** The frame of the first call: the one the dialog frame draws, with every actor's command. */
export const invokeFrameOf = (props: InvokeProps, model: InvokeModel) => {
  const writes = writesOf(props, model)
  return writes.length === 0 ? null : frameOf(frameInput(props, model, writes[0]!))
}

/** An answer checked against the method's schemas: a result against its result schema, a typed error against its
 *  error schema; `null` for any other answer (a refusal, a 501, a lost connection: no method answered). */
export const checkOf = (method: ServedMethod, phase: Phase): { readonly ok: boolean; readonly text: string } | null => {
  const first = (ps: ReadonlyArray<FormProblem>) => I.problem(ps[0]!.path, ps[0]!.message)
  if (phase._tag === "Done") {
    const ps = validate(method.result, phase.answer)
    return ps.length === 0 ? { ok: true, text: I.check.result } : { ok: false, text: I.check.notResult(first(ps)) }
  }
  if (phase._tag === "Errored") {
    if (method.error === undefined) return { ok: false, text: I.check.noError }
    const ps = validate(method.error, phase.error)
    return ps.length === 0 ? { ok: true, text: I.check.error } : { ok: false, text: I.check.notError(first(ps)) }
  }
  return null
}

// ---------------------------------------------------------------- the reducer

export const invokeInit = (props: InvokeProps): InvokeModel => ({
  stage: "loading", note: null, methods: [], focus: 0, method: 0, inputs: NO_INPUTS, problem: null, argument: null,
  frame: frameInit({ readAt: props.readAt, actor: props.actor }), answers: []
})

const picked = (model: InvokeModel, index: number): InvokeModel =>
  ({ ...model, stage: "form", method: index, focus: 0, inputs: NO_INPUTS, problem: null })

/** `model` after `message`, without the commands it runs (the Logic's update adds them). */
export const reduce = (props: InvokeProps, model: InvokeModel, message: InvokeMessage): InvokeModel => {
  switch (message._tag) {
    case "HeardMethods":
      if (message.methods.length === 0) return { ...model, stage: "absent", note: I.none(props.target.type), methods: [] }
      // (one method: nothing to pick)
      return message.methods.length === 1 ? picked({ ...model, methods: message.methods }, 0) : { ...model, stage: "pick", methods: message.methods, focus: 0 }
    case "MethodsFailed":
      return message.absent
        ? { ...model, stage: "absent", note: props.target.from === "actor" ? copy.writes.noMethods(props.target.type) : copy.writes.noMethodsOn(props.target.keys.length) }
        : { ...model, stage: "failed", note: I.failed(message.message) }
    case "Moved": {
      const n = model.stage === "pick" ? model.methods.length : model.stage === "form" ? rowsOf(model).length + 1 : 0
      return n === 0 ? model : { ...model, focus: Math.max(0, Math.min(n - 1, model.focus + message.by)) }
    }
    case "Picked":
      return model.stage !== "pick" || model.methods[message.index] === undefined ? model : picked(model, message.index)
    case "Changed":
      return model.stage !== "form" ? model : { ...model, inputs: setInput(model.inputs, message.key, message.text), problem: null }
    case "Cycled": {
      const row = rowsOf(model).find((r) => r.key === message.key)
      return model.stage !== "form" || row === undefined ? model : { ...model, inputs: setInput(model.inputs, row.key, cycled(row, message.by)), problem: null }
    }
    case "RequestedReview": {
      const m = methodOf(model)
      if (model.stage !== "form" || m === undefined) return model
      const v = argumentOf(m, model.inputs)
      return v.ok ? { ...model, stage: "frame", argument: v.value, problem: null, answers: [], frame: { ...model.frame, typed: "", phase: Phase.Editing(), copied: null } }
        : { ...model, problem: v.problem }
    }
    case "RequestedEdit":
      return model.stage !== "frame" || model.frame.phase._tag === "Running" ? model : { ...model, stage: "form", answers: [] }
    case "Frame":
      return model.stage !== "frame" ? model : { ...model, frame: frameReduce(model.frame, message.message) }
    case "Answered": {
      // (the frame's answer is the first non-result, else the last: one refusal among the actors is what it says)
      const shown = message.answers.find((a) => a.phase._tag !== "Done") ?? message.answers[message.answers.length - 1]
      return { ...model, answers: message.answers, frame: frameReduce(model.frame, FrameMessage.Answered({ phase: shown?.phase ?? Phase.Editing() })) }
    }
    case "RequestedClose":
      return model
  }
}

export const InvokeLogic = Component.define({
  name: "Invoke",
  props: InvokeProps,
  model: InvokeModel,
  message: InvokeMessage,
  events: InvokeEvents
}).logic({
  init: ($) => $.set(invokeInit($.props)).run(LoadMethods.make({ type: $.props.target.type })),
  update: ($, message) => {
    const next = reduce($.props, $.model, message)
    if (message._tag === "RequestedClose") return $.emit(InvokeEvents.Closed())
    if (message._tag === "MethodsFailed" && message.absent) return $.set(next).emit(InvokeEvents.Unserved({ note: next.note ?? "" }))
    if (message._tag !== "Frame" || $.model.stage !== "frame") return next
    const f = message.message
    const writes = writesOf($.props, $.model)
    const frame = invokeFrameOf($.props, $.model)
    switch (f._tag) {
      case "RequestedRun":
        return frame !== null && canRun(frame, $.model.frame)
          ? $.set(next).run(InvokeWrite.make({ writes, connection: $.props.connection.name })) : $.model
      case "RequestedRefresh":
        return $.model.frame.phase._tag === "Running" || writes.length === 0 ? next
          : $.set(next).run(Command.map(FrameRead.make({ write: writes[0]! }), (m) => InvokeMessage.Frame({ message: m })))
      case "RequestedCopy":
        return $.run(Command.map(CopyText.make({ text: commandsOf($.props, $.model) }), (r) =>
          InvokeMessage.Frame({ message: r._tag === "Copied" ? FrameMessage.Copied({ text: r.text }) : FrameMessage.CopyFailed({ message: r.message }) })))
      case "RequestedClose":
        return $.emit(InvokeEvents.Closed())
      default:
        return next
    }
  }
})

/** Copy as command: `shem call`, one line an actor. */
export const commandsOf = (props: InvokeProps, model: InvokeModel): string =>
  writesOf(props, model).map((w) => commandOf(w, props.connection)).join("\n")

// ---------------------------------------------------------------- the screen, both hosts' text

export interface InvokeMethodLine { readonly name: string; readonly takes: string; readonly focused: boolean }
export interface InvokeAnswerLine {
  readonly key: string
  readonly text: string
  /** The line shown: the text, led by the actor's key only where several actors answer (one is named by the title,
   *  ticket 458). */
  readonly line: string
  readonly tone: "sage" | "gold" | "rose" | "muted"
  readonly check: { readonly ok: boolean; readonly text: string } | null
}

/** Invoke as both hosts draw it: every line it shows. */
export interface InvokeScreen {
  readonly title: string
  readonly stage: Stage
  readonly note: string | null
  readonly methods: ReadonlyArray<InvokeMethodLine>
  /** The method picked, in `form` and `frame`. */
  readonly method: string | null
  readonly rows: ReadonlyArray<FormRow & { readonly focused: boolean }>
  /** The method takes no argument (`form`). */
  readonly takesNothing: string | null
  readonly review: { readonly label: string; readonly focused: boolean } | null
  /** Back to the form from the frame step, while nothing is sending (`e` in the terminal). */
  readonly edit: string | null
  readonly problem: string | null
  /** The dialog frame's screen, in `frame`. */
  readonly frame: FrameScreen | null
  readonly answers: ReadonlyArray<InvokeAnswerLine>
  readonly keys: ReadonlyArray<readonly [string, string]>
}

const toneOf = (phase: Phase): InvokeAnswerLine["tone"] =>
  phase._tag === "Done" ? "sage" : phase._tag === "Refused" || phase._tag === "Unsupported" ? "gold" : phase._tag === "Running" || phase._tag === "Editing" ? "muted" : "rose"

const takesOf = (m: ServedMethod): string => m.argument === undefined ? I.takesNothing : formRows(formOf(m.argument), NO_INPUTS)[0]?.hint ?? ""

export const invokeScreen = (props: InvokeProps, model: InvokeModel): InvokeScreen => {
  const t = props.target
  const m = methodOf(model)
  const rows = model.stage === "form" ? rowsOf(model) : []
  const frame = model.stage === "frame" ? invokeFrameOf(props, model) : null
  const many = t.keys.length > 1
  let fs = frame === null ? null : frameScreen(frame, model.frame)
  // (marked rows: the frame names every actor, its 1151 sentence all of them, and Copy as command prints a line each)
  if (fs !== null && many) {
    const D = copy.dialogs.rows
    fs = {
      ...fs,
      title: I.callMany(m?.name ?? "", t.keys.length, t.type),
      rows: fs.rows.map((r) => r.label === D.actor ? { ...r, value: `${t.type} ${I.actors(t.keys)}` } : r),
      unguarded: fs.unguarded === null ? null : copy.dialogFrame.unguarded(I.many(t.keys.length, t.type), props.readAt === null ? null : copy.dialogFrame.age(props.now - props.readAt)),
      command: commandsOf(props, model)
    }
  }
  return {
    title: I.title(t.type, t.keys),
    stage: model.stage,
    note: model.stage === "loading" ? I.loading : model.note,
    methods: model.stage === "pick" ? model.methods.map((x, i) => ({ name: x.name, takes: takesOf(x), focused: i === model.focus })) : [],
    method: model.stage === "form" || model.stage === "frame" ? (m?.name ?? null) : null,
    rows: rows.map((r, i) => ({ ...r, focused: i === model.focus })),
    takesNothing: model.stage === "form" && m?.argument === undefined ? I.takesNothing : null,
    review: model.stage === "form" ? { label: I.review, focused: model.focus >= rows.length } : null,
    edit: model.stage === "frame" && model.frame.phase._tag !== "Running" ? I.edit : null,
    problem: model.problem === null ? null : I.problem(model.problem.path, model.problem.message),
    frame: fs,
    answers: m === undefined ? [] : model.answers.map((a) => ({
      key: a.key, text: answerText(a.phase), line: model.answers.length > 1 ? I.answer(a.key, answerText(a.phase)) : answerText(a.phase),
      tone: toneOf(a.phase), check: checkOf(m, a.phase)
    })),
    // (the frame's Enter only where it can run: a guard, or a write turned off, leaves edit, copy and close)
    keys: model.stage === "pick" ? I.keys.pick : model.stage === "form" ? I.keys.form
      : model.stage === "frame" ? (fs?.run?.enabled === true ? I.keys.frame : I.keys.frame.filter(([k]) => k !== "enter"))
      : [["esc", "close"]]
  }
}

const answerText = (phase: Phase): string => {
  const F = copy.dialogFrame
  switch (phase._tag) {
    case "Done": return F.done(JSON.stringify(phase.answer))
    case "Errored": return F.errored(JSON.stringify(phase.error))
    case "Refused": return F.refused(`${phase.refusal.actor.actor} ${phase.refusal.actor.key}`, phase.refusal.expected, phase.refusal.turn, phase.refusal.by?.method ?? null)
    case "Unsupported": return F.unsupported(phase.message)
    case "Failed": return F.failed(phase.message, phase.maybe)
    case "Running": return F.running
    case "Editing": return ""
  }
}

/** Every line of text Invoke shows, in order: what a test reads for what is on screen, on either host. */
export const invokeLines = (s: InvokeScreen): ReadonlyArray<string> => [
  s.title, ...(s.note === null ? [] : [s.note]),
  ...s.methods.map((x) => `${x.name} ${x.takes}`),
  ...(s.method === null ? [] : [s.method]),
  ...s.rows.map((r) => `${r.label} ${shownValue(r)}`), ...(s.takesNothing === null ? [] : [s.takesNothing]),
  ...(s.problem === null ? [] : [s.problem]), ...(s.review === null ? [] : [s.review.label]),
  ...(s.frame === null ? [] : [s.frame.title, ...s.frame.rows.map((r) => `${r.label} ${r.value}`), s.frame.expects,
    ...(s.frame.unguarded === null ? [] : [s.frame.unguarded]), s.frame.command]),
  ...s.answers.flatMap((a) => [I.answer(a.key, a.text), ...(a.check === null ? [] : [a.check.text])])
]
