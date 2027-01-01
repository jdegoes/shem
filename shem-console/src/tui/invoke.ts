/**
 * Invoke in the terminal (ticket 461): the core's `InvokeLogic` (src/core/invoke.ts) drawn in the dialog shell, as
 * the write dialogs are. Everything it shows is the core's `invokeScreen`.
 *
 * - **Pick**: `↑`/`↓` (or `j`/`k`) move over the methods, `Enter` picks one.
 * - **Form**: `↑`/`↓` move over the rows and Review; `Space` steps a row's value (a boolean, a choice, an optional
 *   field, an `Either`'s option, a list's length); `Enter` on a typed row edits it in a field (`Enter` again leaves the
 *   field), on Review checks the argument and opens the frame step, and on any other row steps it as `Space` does.
 * - **Frame**: the dialog frame's lines; `Enter` runs (on production, the word typed in its field first), `e` goes
 *   back to the form, `y` copies the `shem call` lines, `R` reads the actor again. `Esc` closes Invoke (the frame's).
 */
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiCommand from "@effect/ui-opentui/OpenTuiCommand"
import * as OpenTuiSubscription from "@effect/ui-opentui/OpenTuiSubscription"
import { TextAttributes } from "@opentui/core"
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { caps } from "../core/components.ts"
import { copy } from "../core/copy.ts"
import { FrameMessage } from "../core/dialog-frame.ts"
import { InvokeLogic, InvokeMessage, invokeScreen, reduce, rowsOf, shownValue } from "../core/invoke.ts"
import { keyTable, type Row } from "../core/keys.ts"
import { plain, paper } from "./colour.ts"
import { dialogBox } from "./components.ts"
import { tuiKeys } from "./keys.ts"
import { cell } from "./layout.ts"
import { cursor, ink, type Role, roleOfTone } from "./theme.ts"

export const INVOKE_REF = OpenTui.ref("invoke", "box")
/** The one field open at a time: the typed row being edited, or the frame's typed word on production. */
const FIELD_REF = OpenTui.ref("invoke-field", "input")

const TuiInvokeMessage = UiSchema.TaggedEnum({
  /** `Enter`: the focused row's own action (pick, edit, review, step). */
  Pressed: {},
  /** `Space`: the focused row stepped. */
  Stepped: {},
  /** The typed row's field left. */
  Left: {},
  TypedWord: { text: Schema.String },
  /** The keys given to a field or back to the shell. */
  Focused: {}
})
type TuiInvokeMessage = typeof TuiInvokeMessage.Type

/** The terminal's own part: the typed row being edited, by its key. */
const TuiInvokeModel = Schema.Struct({ editing: Schema.NullOr(Schema.String) })

const moves: ReadonlyArray<Row<TuiInvokeMessage | InvokeMessage>> = [
  { key: "down", message: InvokeMessage.Moved({ by: 1 }) }, { key: "j", message: InvokeMessage.Moved({ by: 1 }) },
  { key: "up", message: InvokeMessage.Moved({ by: -1 }) }, { key: "k", message: InvokeMessage.Moved({ by: -1 }) },
  { key: "enter", message: TuiInvokeMessage.Pressed() }
]
const formKeys: ReadonlyArray<Row<TuiInvokeMessage | InvokeMessage>> = [...moves, { key: "space", message: TuiInvokeMessage.Stepped() }]
const frameRows: ReadonlyArray<Row<TuiInvokeMessage | InvokeMessage>> = [
  { key: "enter", message: InvokeMessage.Frame({ message: FrameMessage.RequestedRun() }) },
  { key: "e", message: InvokeMessage.RequestedEdit() },
  { key: "y", message: InvokeMessage.Frame({ message: FrameMessage.RequestedCopy() }) },
  { key: "R", message: InvokeMessage.Frame({ message: FrameMessage.RequestedRefresh() }) }
]

export const TuiInvoke = OpenTui.component(InvokeLogic, { message: TuiInvokeMessage, model: TuiInvokeModel }).make({
  init: () => ({ editing: null }),
  // (each terminal key is the core's message, reduced by the core: none of these runs a Command of the core's; a
  //  field opened is given the keys with `OpenTuiCommand.focus`, and the shell takes them back when it closes)
  update: {
    Pressed: ($) => {
      const m = $.model
      const core = (message: InvokeMessage) => {
        const next = { ...m, ...reduce($.props, m, message) }
        return next.stage === "frame" && invokeScreen($.props, next).frame?.confirm != null
          ? $.set(next).run(OpenTuiCommand.focus(FIELD_REF, () => TuiInvokeMessage.Focused())) : next
      }
      if (m.stage === "pick") return core(InvokeMessage.Picked({ index: m.focus }))
      if (m.stage !== "form") return m
      const row = rowsOf(m)[m.focus]
      if (row === undefined) return core(InvokeMessage.RequestedReview())
      if (row.takes === "text") return $.set({ ...m, editing: row.key }).run(OpenTuiCommand.focus(FIELD_REF, () => TuiInvokeMessage.Focused()))
      return row.takes === "fixed" ? m : core(InvokeMessage.Cycled({ key: row.key, by: 1 }))
    },
    Focused: ($) => $.model,
    Stepped: ($) => {
      const row = $.model.stage === "form" ? rowsOf($.model)[$.model.focus] : undefined
      return row === undefined || row.takes === "text" || row.takes === "fixed" ? $.model
        : { ...$.model, ...reduce($.props, $.model, InvokeMessage.Cycled({ key: row.key, by: 1 })) }
    },
    Left: ($) => $.set({ ...$.model, editing: null }).run(OpenTuiCommand.focus(INVOKE_REF, () => TuiInvokeMessage.Focused())),
    TypedWord: ($, { text }) => ({ ...$.model, ...reduce($.props, $.model, InvokeMessage.Frame({ message: FrameMessage.ChangedTyped({ text }) })) })
  },
  // (a field with the keys takes every key but its own Enter: nothing is bound while one is open)
  subscriptions: ({ model, props }) => {
    if (model.editing !== null) return []
    const s = model.stage
    // (on production the frame's typed word has a field, which takes the keys: Enter in it runs)
    const typing = s === "frame" && model.frame.phase._tag === "Editing" && invokeScreen(props, model).frame?.confirm != null
    return [OpenTuiSubscription.shortcuts(keyTable(s === "pick" ? moves : s === "form" ? formKeys : s === "frame" && !typing ? frameRows : [], tuiKeys))]
  },
  view: (h, model) => {
    const s = invokeScreen(h.props, model)
    const width = h.props.width ?? 80
    const w = Math.min(width - 4, 96)
    const inner = w - 4
    const line = (key: string, text: string, role: Role = "plain", focused = false) =>
      h.text.key(key).prop("id", `invoke-${key}`).style(focused ? { fg: cursor().fg, attributes: cursor().attributes } : { fg: role === "plain" ? plain() : ink(role), attributes: TextAttributes.NONE })
        .children(cell(`${focused ? "▸ " : "  "}${text}`, inner))
    const body: Array<any> = []
    if (s.note !== null) body.push(line("note", s.note, s.stage === "failed" ? "defect" : "dim"))
    s.methods.forEach((m, i) => body.push(line(`method${i}`, `${cell(m.name, 20, true)} ${m.takes}`, "plain", m.focused)))
    if (s.method !== null && s.frame === null) body.push(line("method", `${copy.invoke.method}: ${s.method}`, "dim"))
    s.rows.forEach((r, i) => {
      const editing = model.editing === r.key
      const label = `${"  ".repeat(r.depth)}${r.label}${r.required ? "" : "?"}`
      body.push(editing
        ? h.box.key(`row${i}`).style({ flexDirection: "row", height: 1 }).children(
          h.text.style({ fg: plain() }).children(cell(`▸ ${label}  `, Math.min(inner - 8, label.length + 4))),
          h.input.ref(FIELD_REF).style({ width: Math.max(6, inner - label.length - 6), textColor: plain(), focusedTextColor: plain(), cursorColor: plain() }).value(r.text).focused(true)
            .on("input", ({ value }: { readonly value: string }) => InvokeMessage.Changed({ key: r.key, text: value }))
            .on("enter", TuiInvokeMessage.Left()))
        : line(`row${i}`, `${cell(label, 24, true)} ${cell(shownValue(r), Math.max(4, inner - 40), true)} ${r.hint}`, "plain", r.focused))
    })
    if (s.takesNothing !== null) body.push(line("nothing", s.takesNothing, "dim"))
    if (s.problem !== null) body.push(line("problem", s.problem, "defect"))
    if (s.review !== null) body.push(line("review", `[ ${s.review.label} ]`, "plain", s.review.focused))
    const f = s.frame
    if (f !== null) {
      if (f.guard !== null) body.push(line("guard", f.guard, "caution"))
      f.notes.forEach((n, i) => body.push(line(`fnote${i}`, n, "dim")))
      body.push(line("expects", f.expects, "dim"))
      if (f.unguarded !== null) body.push(line("unguarded", f.unguarded, "caution"))
      if (f.stale !== null) body.push(line("stale", f.stale, "caution"))
      f.command.split("\n").forEach((c, i) => body.push(line(`command${i}`, `$ ${c}`, "dim")))
      if (f.copied !== null) body.push(line("copied", f.copied, "dim"))
      if (f.disabled !== null) body.push(line("disabled", f.disabled, "caution"))
      if (f.confirm !== null && model.frame.phase._tag === "Editing") {
        body.push(line("prompt", f.confirm.prompt, "caution"))
        body.push(h.box.key("confirm").style({ flexDirection: "row", height: 1 }).children(
          h.text.style({ fg: plain() }).children(copy.palette.prompt),
          h.input.ref(FIELD_REF).style({ width: Math.max(4, inner - 2), textColor: plain(), focusedTextColor: plain(), cursorColor: plain() }).value(model.frame.typed).focused(true)
            .on("input", ({ value }: { readonly value: string }) => TuiInvokeMessage.TypedWord({ text: value }))
            .on("enter", InvokeMessage.Frame({ message: FrameMessage.RequestedRun() }))))
      }
      if (s.answers.length === 0 && f.answer !== null) body.push(line("answer", f.answer.text, roleOfTone(f.answer.tone)))
    }
    s.answers.forEach((a, i) => {
      body.push(line(`answer${i}`, copy.invoke.answer(a.key, a.text), roleOfTone(a.tone)))
      if (a.check !== null) body.push(line(`check${i}`, a.check.text, a.check.ok ? "ok" : "caution"))
    })
    const shell = { title: f?.title ?? s.title, rows: f?.rows ?? [], actions: caps(s.keys) }
    return h.box.key("invoke-layer").style({ position: "absolute", top: 3, left: Math.max(0, Math.floor((width - w) / 2)), width: w, zIndex: 10 }).children(
      h.box.ref(INVOKE_REF).prop("id", "invoke").style({ flexDirection: "column", width: w, backgroundColor: paper() }).children(dialogBox(h, "invoke-box", shell, w, body)))
  }
})
