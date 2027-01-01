/**
 * The dialog frame on the web (ticket 208): the core's `DialogFrameLogic` drawn as a modal `dialog`, the dialog
 * shell and the typed-confirmation field on the tokens (decision 924; style.ts's `.dlg` rules). Everything shown is
 * the core's `frameScreen`; this places it and adds the browser's keys.
 *
 * - **The focus trap**: the dialog is shown with `showModal()` (`h.dialog.modal(true)`), so the page behind it is
 *   inert and the page's shortcuts stop matching behind it; a browser still lets `Tab` leave a modal for its own
 *   chrome, so a sentinel at each end sends the focus round to the other end.
 * - **Esc** is the dialog's close request (`cancel`), which closes it; **Enter** in the form runs it, where it can;
 *   **R** reads again and **y** copies the command (both `whileModal`, and not while typing, so a field takes them).
 * - The first focus goes to the typed-confirmation field where a word must be typed; else, for a write that cannot be
 *   undone, to Reason where it takes one, else Close; else to the run button, else to Close (`autofocus`; Close,
 *   keyed anew, also takes it as it mounts, where Run left: ticket 517, decision 1262).
 * - **Reason** takes typing only where the write's argument has a reason to fill; where Shem records none it is
 *   disabled, its note saying so (ticket 517, decision 1262).
 */
import { Effect, Schema } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import { copy } from "../core/copy.ts"
import { DialogFrameLogic, FrameMessage, frameOf, frameScreen, inputOf } from "../core/dialog-frame.ts"
import { frameDialogKeys, keyTable } from "../core/keys.ts"
// (views.ts mounts this view, and its key names are read only when the subscriptions run, so the cycle is harmless)
import { webKeys } from "./views.ts"

const onEnter = (message: unknown) => (e: { readonly key: string }) => e.key === "Enter" ? message as never : undefined

/** The dialog's first control and its last (Run where it can run, else Close): the focus trap's two ends. The first
 *  is the Reason field where it takes a reason, else the typed-confirmation field where one is asked, else Copy as
 *  command (ticket 517: where Shem records no reason, Reason is disabled, so it is no end). */
const FirstReason = Html.ref("FrameFirstReason", "input")
const FirstConfirm = Html.ref("FrameFirstConfirm", "input")
const FirstCopy = Html.ref("FrameFirstCopy", "button")
const LastRun = Html.ref("FrameRun", "button")
const LastClose = Html.ref("FrameClose", "button")
const First = Schema.Literals(["reason", "confirm", "copy"])
const WebFrameMessage = UiSchema.TaggedEnum({ WrappedToFirst: { to: First }, WrappedToLast: { run: Schema.Boolean }, Focused: {} })

/** Focuses its element as it mounts: the Close button, keyed anew when it becomes the first focus because Run left
 *  (ticket 517: a create that answered 501 draws Run until the frame hears so, and the focus Run held went nowhere). */
const FocusOnMount = Mount.make("FrameFocusOnMount", {}, (node: HTMLElement) => Effect.sync(() => node.focus()))

export const WebDialogFrame = Html.component(DialogFrameLogic, { message: WebFrameMessage }).make({
  update: {
    // (a browser lets Tab leave even a modal dialog, for its own chrome: two sentinels at its ends send the focus round)
    WrappedToFirst: ($, { to }) => $.run(to === "copy" ? HtmlCommand.focus(FirstCopy, () => WebFrameMessage.Focused())
      : HtmlCommand.focus(to === "reason" ? FirstReason : FirstConfirm, () => WebFrameMessage.Focused())),
    WrappedToLast: ($, { run }) => $.run(HtmlCommand.focus(run ? LastRun : LastClose, () => WebFrameMessage.Focused())),
    Focused: ($) => $.model
  },
  subscriptions: () => [HtmlSubscription.shortcuts(keyTable(frameDialogKeys, webKeys).map((row) => ({ ...row, whileModal: true })))],
  view: (h, model) => {
    const frame = frameOf(inputOf(h.props, model))
    const s = frameScreen(frame, model)
    const L = s.labels
    const button = (message: unknown) =>
      h.button.attr("type", "button").on("click", () => message as never).on("keydown", onEnter(message), { preventDefault: true })
    const runs = s.run !== null && s.run.enabled
    // (decision 1261: where Shem records no reason, Reason takes no typing)
    const reasons = s.reason.note === null
    // (decision 1262: the first focus is the typed word where one is asked; a dialog whose write cannot be undone
    //  (`Dialog.undoable`, which its notes say) opens on Reason where it takes one, else Close, so Enter on open never
    //  runs it; one that can be undone opens on its Run)
    const focus = s.confirm !== null ? "confirm" : !frame.dialog.undoable ? (reasons ? "reason" : "close") : runs ? "run" : "close"
    const auto = (part: string) => (part === focus ? { autofocus: "" } : {})
    const first = reasons ? "reason" : s.confirm !== null ? "confirm" : "copy"
    const sentinel = (message: unknown) => h.span.attrs({ tabindex: "0" }).class("sr").on("focus", () => message as never)
    return h.dialog.modal(true).attrs({ "aria-labelledby": "dlg-title" })
      .class("dlg", s.production && "production")
      .on("cancel", () => FrameMessage.RequestedClose())
      .children(
        sentinel(WebFrameMessage.WrappedToLast({ run: runs })),
        h.form.on("submit", FrameMessage.RequestedRun()).class("dlg-form").children(
          h.header.class("dlg-head").children(
            h.h2.attr("id", "dlg-title").class("dlg-title").children(s.title, s.held === null ? null : h.span.class("chip", "s-held").children(s.held)),
            s.job === null ? null : h.p.class("dlg-job").children(s.job)),
          h.dl.class("dlg-rows").children(s.rows.map((r) => h.div.key(r.label).class("dlg-row").children(h.dt(r.label), h.dd.class("id").children(r.value)))),
          h.div.class("dlg-notes").children(s.notes.map((n, i) => h.p.key(`${i}`).children(n))),
          h.p.attr("data-part", "preview").class("dlg-hint").children(s.preview),
          s.guard === null ? null : h.p.attr("role", "alert").class("dlg-guard", "t-rose").children(s.guard),
          h.p.attr("data-part", "expects").class("dlg-expects").children(s.expects),
          // (decision 1151: where no guard is served, the confirm step says the write runs whatever the actor did since)
          s.unguarded === null ? null : h.p.attr("data-part", "unguarded").class("dlg-unguarded", "t-gold").children(s.unguarded),
          s.stale === null ? null
            : h.p.attr("data-part", "stale").class("stale").children(s.stale, " · ", h.kbd("R"), " ", button(FrameMessage.RequestedRefresh()).class("btn", "sm", "quiet").children(L.refresh)),
          s.readError === null ? null : h.p.attr("role", "alert").class("dlg-error", "t-rose").children(s.readError),
          h.label.class("dlg-field").children(
            h.span.class("dlg-label").children(s.reason.label),
            h.input.ref(FirstReason).attrs({ name: "reason", autocomplete: "off", "data-part": "reason", ...(reasons ? auto("reason") : { disabled: "" }) }).value(model.reason)
              .on("input", ({ value }) => FrameMessage.ChangedReason({ text: value })),
            s.reason.note === null ? null : h.span.class("dlg-hint").children(s.reason.note)),
          // (the typed-confirmation field: the prompt, then the word typed; Enter in it runs once it matches)
          s.confirm === null ? null : h.label.class("dlg-field", "dlg-confirm").children(
            h.span.class("dlg-label").children(s.confirm.prompt),
            h.input.ref(FirstConfirm).attrs({ name: "confirm", autocomplete: "off", spellcheck: "false", "aria-label": L.confirm, "data-part": "confirm", "data-word": s.confirm.word, ...auto("confirm") })
              .class(model.typed !== "" && model.typed !== s.confirm.word && "mismatch")
              .value(model.typed).on("input", ({ value }) => FrameMessage.ChangedTyped({ text: value }))),
          s.disabled === null ? null : h.p.attr("role", "alert").class("dlg-disabled", "t-gold").children(s.disabled),
          s.answer === null ? null : h.div.attrs({ role: s.answer.tone === "muted" || s.answer.tone === "sage" ? "status" : "alert", "data-part": "answer" }).class("dlg-answer", `t-${s.answer.tone}`).children(
            h.p.children(s.answer.text),
            s.answer.instead === null ? null : h.p.class("dlg-instead").children(h.code(s.answer.instead)),
            s.answer.next.length === 0 ? null : h.div.class("dlg-next").children(s.answer.next.map((n) =>
              button(FrameMessage.ChoseNext({ next: n.next })).key(n.label).class("btn", "sm").children(n.label)))),
          h.div.class("dlg-command").children(
            h.span.class("dlg-label").children(L.command),
            h.pre.attr("data-part", "command").class("code").children(s.command),
            h.div.class("dlg-copy").children(
              button(FrameMessage.RequestedCopy()).ref(FirstCopy).class("btn", "sm").children(L.copy, " ", h.kbd("y")),
              s.copied === null ? null : h.span.attr("role", "status").class("dlg-hint").children(s.copied)),
            h.p.attr("data-part", "mcp").class("dlg-hint").children(s.mcp)),
          h.footer.class("dlg-acts").children(
            h.ul.attrs({ "aria-label": copy.web.frame.keyHints }).class("keys").children(s.keys.map(([k, label]) => h.li.key(k).class("kh").children(h.kbd(k), label))),
            h.span.class("grow"),
            // (the first focus, Close is keyed anew and focused as it mounts: Run may have held the focus and left)
            focus === "close"
              ? button(FrameMessage.RequestedClose()).key("close-first").ref(LastClose).attrs(auto("close"))
                .onMount(FocusOnMount().pipe(Mount.map(() => WebFrameMessage.Focused()))).class("btn").children(s.close)
              : button(FrameMessage.RequestedClose()).key("close").ref(LastClose).class("btn").children(s.close),
            s.run === null ? null
              : h.button.ref(LastRun).attrs({ type: "submit", "data-part": "run", ...auto("run") }).disabled(!s.run.enabled).class("btn", "primary", s.production && "danger").children(s.run.label))
        ),
        sentinel(WebFrameMessage.WrappedToFirst({ to: first }))
      )
  }
})
