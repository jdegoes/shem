/**
 * Invoke on the web (ticket 461): the core's `InvokeLogic` (src/core/invoke.ts) drawn as a modal `dialog` in the
 * dialog frame's shell (`.dlg`, dialog-view.ts's), everything shown from the core's `invokeScreen`.
 *
 * - **Pick**: each method a button, in its definition's order, with what its argument takes.
 * - **Form**: a field a row: a text box for typed values, a select for a boolean, a choice or an `Either`'s option,
 *   a checkbox for an optional field, a number box for a list's length; Review (the form's submit) checks the value
 *   against the schema and stays, saying why, while it is refused.
 * - **Frame**: the dialog frame's lines (decision 1151's sentence among them), its Reason, the typed word on
 *   production, Copy as command (`shem call`), Run; then the answer, checked against the method's schemas.
 *
 * Esc is the dialog's `cancel`, which closes it.
 */
import { Html } from "effect/ui/html"
import { copy } from "../core/copy.ts"
import { FrameMessage } from "../core/dialog-frame.ts"
import { InvokeLogic, InvokeMessage, invokeScreen, shownValue } from "../core/invoke.ts"

export const WebInvoke = Html.component(InvokeLogic).make({
  view: (h, model) => {
    const s = invokeScreen(h.props, model)
    const f = s.frame
    const button = (message: unknown) => h.button.attr("type", "button").on("click", () => message as never)
    const field = (r: (typeof s.rows)[number]) => {
      const changed = (text: string) => InvokeMessage.Changed({ key: r.key, text })
      const attrs = { "data-key": r.key, "aria-label": r.label, ...(r.focused ? { autofocus: "" } : {}) }
      switch (r.takes) {
        case "text":
          return h.input.attrs({ ...attrs, autocomplete: "off", spellcheck: "false", placeholder: r.hint }).value(r.text).on("input", ({ value }) => changed(value))
        case "bool":
        case "choice":
        case "option": {
          const values = r.takes === "bool" ? r.options : r.options.map((_, i) => String(i))
          return h.select.attrs(attrs).on("change", ({ value }) => changed(value)).children(
            ...(r.text === "" ? [h.option.key("none").attrs({ value: "", selected: "" }).children(copy.invoke.form.pick)] : []),
            ...r.options.map((o, i) => h.option.key(`${i}`).attrs({ value: values[i]!, ...(values[i] === r.text ? { selected: "" } : {}) }).children(o)))
        }
        case "toggle":
          return h.input.attrs({ ...attrs, type: "checkbox", ...(r.text === "1" ? { checked: "" } : {}) }).on("change", () => changed(r.text === "1" ? "0" : "1"))
        case "count":
          return h.input.attrs({ ...attrs, type: "number", min: "0", step: "1" }).value(r.text).on("input", ({ value }) => changed(value))
        case "fixed":
          return h.code.attrs({ "data-key": r.key }).children(shownValue(r))
      }
    }
    // (a dialog a stage, keyed by it: each is shown anew with `showModal()`, which gives its `autofocus` the focus,
    //  the method focused, the form's first field, then Run or the typed word)
    return h.dialog.key(s.stage).modal(true).attrs({ "aria-labelledby": "invoke-title" }).attr("data-part", "invoke").attr("data-stage", s.stage)
      .class("dlg", f?.production === true && "production")
      .on("cancel", () => InvokeMessage.RequestedClose())
      .children(
        h.form.on("submit", s.stage === "frame" ? InvokeMessage.Frame({ message: FrameMessage.RequestedRun() }) : InvokeMessage.RequestedReview()).class("dlg-form").children(
          h.header.class("dlg-head").children(h.h2.attr("id", "invoke-title").class("dlg-title").children(f?.title ?? s.title)),
          s.note === null ? null : h.p.attrs({ role: s.stage === "failed" ? "alert" : "status", "data-part": "note" }).class("dlg-hint", s.stage === "failed" && "t-rose").children(s.note),
          // (the methods, in their definition's order)
          s.methods.length === 0 ? null : h.ul.attrs({ "aria-label": copy.invoke.method, "data-part": "methods" }).class("dlg-methods").children(
            s.methods.map((m, i) => h.li.key(m.name).children(
              button(InvokeMessage.Picked({ index: i })).attrs({ "data-method": m.name, ...(m.focused ? { autofocus: "" } : {}) }).class("btn", "quiet").children(
                h.code(m.name), " ", h.span.class("dlg-hint").children(m.takes))))),
          s.method === null || f !== null ? null : h.p.attr("data-part", "method").class("dlg-row").children(h.span.class("dlg-label").children(copy.invoke.method), " ", h.code(s.method)),
          // (the argument's form: a row a field, nested by depth)
          s.rows.length === 0 ? null : h.div.attr("data-part", "form").class("dlg-rows").children(
            s.rows.map((r) => h.label.key(r.key).attrs({ "data-row": r.key, style: `padding-left: ${r.depth}em` }).class("dlg-field").children(
              h.span.class("dlg-label").children(r.label, r.required ? "" : "?"), field(r), h.span.class("dlg-hint").children(r.hint)))),
          s.takesNothing === null ? null : h.p.class("dlg-hint").children(s.takesNothing),
          s.problem === null ? null : h.p.attrs({ role: "alert", "data-part": "problem" }).class("dlg-error", "t-rose").children(s.problem),
          // (the frame step: the dialog frame's lines)
          f === null ? null : h.div.attr("data-part", "frame").children(
            h.dl.class("dlg-rows").children(f.rows.map((r) => h.div.key(r.label).class("dlg-row").children(h.dt(r.label), h.dd.class("id").children(r.value)))),
            h.div.class("dlg-notes").children(f.notes.map((n, i) => h.p.key(`${i}`).children(n))),
            f.guard === null ? null : h.p.attrs({ role: "alert", "data-part": "guard" }).class("dlg-disabled", "t-gold").children(f.guard),
            h.p.attr("data-part", "expects").class("dlg-expects").children(f.expects),
            f.unguarded === null ? null : h.p.attr("data-part", "unguarded").class("dlg-unguarded", "t-gold").children(f.unguarded),
            f.stale === null ? null : h.p.attr("data-part", "stale").class("stale").children(f.stale),
            h.label.class("dlg-field").children(
              h.span.class("dlg-label").children(f.reason.label),
              // (where Shem records no reason, the field takes no typing: nothing typed there would be sent, ticket 458)
              h.input.attrs({ name: "reason", autocomplete: "off", "data-part": "reason", ...(f.reason.note === null ? {} : { disabled: "" }) }).value(model.frame.reason)
                .on("input", ({ value }) => InvokeMessage.Frame({ message: FrameMessage.ChangedReason({ text: value }) })),
              f.reason.note === null ? null : h.span.class("dlg-hint").children(f.reason.note)),
            f.confirm === null ? null : h.label.class("dlg-field", "dlg-confirm").children(
              h.span.class("dlg-label").children(f.confirm.prompt),
              h.input.attrs({ name: "confirm", autocomplete: "off", spellcheck: "false", "aria-label": f.labels.confirm, "data-part": "confirm", autofocus: "" })
                .value(model.frame.typed).on("input", ({ value }) => InvokeMessage.Frame({ message: FrameMessage.ChangedTyped({ text: value }) }))),
            f.disabled === null ? null : h.p.attr("role", "alert").class("dlg-disabled", "t-gold").children(f.disabled),
            s.answers.length > 0 || f.answer === null ? null : h.div.attrs({ role: "status", "data-part": "answer" }).class("dlg-answer", `t-${f.answer.tone}`).children(h.p.children(f.answer.text)),
            h.div.class("dlg-command").children(
              h.span.class("dlg-label").children(f.labels.command),
              h.pre.attr("data-part", "command").class("code").children(f.command),
              h.div.class("dlg-copy").children(
                button(InvokeMessage.Frame({ message: FrameMessage.RequestedCopy() })).class("btn", "sm").children(f.labels.copy),
                f.copied === null ? null : h.span.attr("role", "status").class("dlg-hint").children(f.copied)))),
          // (each actor's answer, checked against the method's schemas)
          s.answers.length === 0 ? null : h.div.attr("data-part", "answers").children(s.answers.map((a) =>
            h.div.key(a.key).attrs({ role: a.tone === "sage" ? "status" : "alert", "data-answer": a.key }).class("dlg-answer", `t-${a.tone}`).children(
              h.p.children(a.line),
              a.check === null ? null : h.p.attrs({ "data-part": "check", "data-ok": String(a.check.ok) }).class(a.check.ok ? "t-sage" : "t-gold").children(a.check.text)))),
          h.footer.class("dlg-acts").children(
            h.ul.attrs({ "aria-label": copy.web.frame.keyHints }).class("keys").children(s.keys.map(([k, label]) => h.li.key(k).class("kh").children(h.kbd(k), label))),
            h.span.class("grow"),
            button(InvokeMessage.RequestedClose()).class("btn").children(copy.dialogFrame.close),
            s.edit === null ? null : button(InvokeMessage.RequestedEdit()).attr("data-part", "edit").class("btn").children(s.edit),
            s.review === null ? null : h.button.attrs({ type: "submit", "data-part": "review" }).class("btn", "primary").children(s.review.label),
            f === null || f.run === null || model.frame.phase._tag !== "Editing" ? null
              : h.button.attrs({ type: "submit", "data-part": "run", ...(f.confirm === null ? { autofocus: "" } : {}) }).disabled(!f.run.enabled).class("btn", "primary", f.production && "danger").children(f.run.label))
        ))
  }
})
