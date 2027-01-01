/**
 * The web console's Invocations tab (ticket 206, guide §4.4): the core's `InvocationsLogic` drawn by
 * `invocationsScreenOf`. Serving (each running row with its Interrupt button, disabled with its reason until #247)
 * and the ended receipts side by side with the calls held, then the invocation shown: its sequence (a lane per actor,
 * a row per step, each step opening its receiving actor's History) or its times (a waterfall or Durations). What the
 * tab cannot show yet is said above it (the degraded state).
 *
 * Its layout (ticket 497): the cards stack, each as wide as the tab, and each table is fitted to the tab as measured
 * (`fitTable`): a column as wide as its header or its cells, an identifier's cells wrapping, a column that cannot fit
 * dropped and named. Opening an invocation brings its steps into view and focuses the one at the cursor.
 */
import { Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import { copy } from "../core/copy.ts"
import { type Fitted, InvocationsLogic, WANT_MOST, InvocationsMessage, invocationsScreenOf } from "../core/invocations.ts"
import { invocationKeys, keyTable } from "../core/keys.ts"
import { webKeys } from "./keys.ts"
import { cardWidth, cellProbe, headProbe } from "./views.ts"

/** A bar's offset and width as a class (no inline style): in steps of 2 %. */
const pct = (n: number) => Math.max(0, Math.min(100, Math.round(n / 2) * 2))

const CursorStep = Html.ref("InvocationsStep", "tr")
const WebInvocationsMessage = UiSchema.TaggedEnum({ OpenedSteps: {}, Scrolled: {}, Done: {} })

export const WebInvocations = Html.component(InvocationsLogic, { message: WebInvocationsMessage }).make({
  update: {
    // (ticket 497: the step at the cursor is brought into view, then focused)
    OpenedSteps: ($) => $.run(HtmlCommand.scrollIntoView(CursorStep, () => WebInvocationsMessage.Scrolled(), { block: "center" })),
    Scrolled: ($) => $.run(HtmlCommand.focus(CursorStep, () => WebInvocationsMessage.Done())),
    Done: ($) => $.model
  },
  subscriptions: ({ props, model }) => [
    props.active && HtmlSubscription.shortcuts(keyTable(invocationKeys, webKeys)),
    props.active && model.pane === "steps" && Subscription.make("steps", `${model.selected ?? ""}:${model.step}:${model.view}`, () => Stream.make(WebInvocationsMessage.OpenedSteps()))
  ],
  view: (h, model) => {
    const s = invocationsScreenOf(h.props, model, h.queries.calls)
    const section = h.section.attrs({ "aria-label": copy.tabs.invocations, ...(s.placeholder === copy.invocations.loading ? { "aria-busy": "true" } : {}) }).class("invocations")
      .onMount(cardWidth(InvocationsMessage.MeasuredCard))
    const probes = [cellProbe(h, InvocationsMessage.MeasuredCard), headProbe(h, InvocationsMessage.MeasuredCard)]
    const degraded = h.ul.attrs({ "aria-label": copy.invocations.degraded.steps }).class("degraded").children(s.degraded.map((d, i) => h.li.key(`d${i}`).class("caption").children(d)))
    if (s.placeholder !== null) return section.children(...probes, degraded, h.p.attr("role", "status").class("placeholder").children(s.placeholder))
    // (a fitted table's colgroup and headers, and the note of the columns it dropped)
    const cols = (t: Fitted<{ readonly cells: ReadonlyArray<string> }>) => h.colgroup(t.heads.map((hd) => h.col.key(hd.id).class(`w-${Math.min(WANT_MOST, hd.want)}`)))
    const heads = (t: Fitted<{ readonly cells: ReadonlyArray<string> }>) => h.thead(h.tr(t.heads.map((hd) => h.th.key(hd.id).attr("scope", "col").children(hd.label))))
    const hidden = (t: Fitted<{ readonly cells: ReadonlyArray<string> }>) => t.hidden === null ? null : h.p.attrs({ role: "note" }).class("hiddencols").children(t.hidden)
    const cell = (t: Fitted<{ readonly cells: ReadonlyArray<string> }>, j: number, text: string) =>
      h.td.key(t.heads[j]!.id).class(t.wraps.includes(t.heads[j]!.id) && "wrap").children(text)
    const rowsOf = (t: typeof s.serving | typeof s.receipts) => {
      const T = t.table
      return T.rows.length === 0 ? [h.p.class("placeholder").children(t.empty)] : [hidden(T),
        h.table.attrs({ "aria-label": t.caption }).class("grid").children(cols(T), heads(T),
          h.tbody(T.rows.map((r) => h.tr.key(r.id).attrs({ "data-row": r.id, "data-index": String(r.index), ...(r.focused ? { "aria-current": "true" } : {}), ...(r.picked ? { "data-picked": "true" } : {}) })
            .class("rowlink", r.focused && "cursor", r.picked && "picked", r.rose && "t-rose")
            .on("click", InvocationsMessage.PickedRow({ index: r.index }))
            .children(r.cells.map((c, j) => T.heads[j]!.id !== "x" ? cell(T, j, c)
              : h.td.key("x").class("right").children(h.button.attrs({ type: "button", disabled: "", "aria-disabled": "true", title: s.interrupt.off, "data-action": "interrupt" })
                .class("btn", "sm", "danger").children(s.interrupt.label, " ", h.kbd(s.interrupt.key))))))))]
    }
    const head = (caption: string, sub: string | null) =>
      h.div.class("frame-head").children(h.h3.class("navlabel").children(caption), sub === null ? null : h.span.class("muted").children(sub))
    const H = s.held.table
    const held = H.rows.length === 0 ? [h.p.class("placeholder").children(s.held.empty)]
      : [hidden(H), h.table.attrs({ "aria-label": s.held.caption }).class("grid").children(cols(H), heads(H),
        h.tbody(H.rows.map((r) => h.tr.key(r.id).attr("data-held", r.id).children(r.cells.map((c, j) => cell(H, j, c))))))]
    const shown = s.shown
    // (the segment's other half toggles the view, as `v` does; the one shown is pressed)
    const seg = (on: boolean, times: boolean) => {
      // (the one shown is pressed and does nothing, so it is disabled: no control that does nothing is live)
      const b = h.button.attrs({ type: "button", "aria-pressed": on ? "true" : "false", ...(on ? { disabled: "" } : {}) }).class("btn", "sm", on && "on")
      // (its key is the footer's `v times`, one owner a key shown: ticket 497)
      return (on ? b : b.on("click", InvocationsMessage.ToggledTimes())).children(times ? shown!.toggle.times : shown!.toggle.sequence)
    }
    const S = shown?.steps, W = shown?.times.table
    const seq = shown === null || S === undefined || W === undefined ? null : shown.view === "sequence"
      ? h.div.children(
        h.ol.attrs({ "aria-label": copy.invocations.sequence }).class("lanes").children(shown.lanes.map((l) => h.li.key(l).class("lane").children(l))),
        hidden(S),
        h.table.attrs({ "aria-label": shown.title }).class("grid", "sequence").children(cols(S), heads(S),
          h.tbody(S.rows.map((st, i) => (st.focused ? h.tr.ref(CursorStep) : h.tr).key(st.id).attrs({ "data-step": st.id, "data-kind": st.kind, tabindex: "-1", ...(st.focused ? { "aria-current": "true" } : {}) })
            .class("rowlink", st.focused && "cursor", st.rose && "t-rose", st.kind === "end" && "dashed")
            .on("click", InvocationsMessage.PickedStep({ index: i }))
            .children(st.cells.map((c, j) => S.heads[j]!.id === "at" ? h.td.key("at").attr("data-at", st.at ?? "").children(c) : cell(S, j, c)))))),
        shown.end === null ? null : h.p.class("caption").children(shown.end))
      : h.div.children(hidden(W), h.table.attr("aria-label", shown.title)
        .attr("data-times", shown.times.kind).class("grid", "times").children(cols(W), heads(W),
        h.tbody(W.rows.map((r) => h.tr.key(r.id).attrs({ "data-step": r.id, "data-start": r.start, "data-ms": r.ms === null ? "" : String(r.ms) }).children(
          r.cells.map((c, j) => W.heads[j]!.id === "bar"
            ? h.td.key("bar").class("barcell").children(h.div.class("bartrack").children(h.i.class("bar", `bl-${pct(r.offset)}`, `bw-${pct(r.width)}`)))
            : W.heads[j]!.id === "time" ? h.td.key("time").class("right").children(c) : cell(W, j, c)))))))
    return section.children(
      ...probes,
      degraded,
      model.note === null ? null : h.p.attr("role", "status").class("note").children(model.note),
      h.div.class("cards").children(
        h.div.key("serving").class("frame-card").children(head(s.serving.caption, s.serving.sub), ...rowsOf(s.serving)),
        h.div.key("receipts").class("frame-card").children(head(s.receipts.caption, s.receipts.sub), ...rowsOf(s.receipts)),
        h.div.key("held").class("frame-card").children(head(s.held.caption, null), ...held)),
      s.empty !== null ? h.p.class("placeholder").children(s.empty)
        : shown === null ? null
        : h.div.class("frame-card", "shown").attr("data-view", shown.view).children(
          h.div.class("frame-head").children(
            h.h3.class("navlabel").children(shown.title), h.span.class("muted").children(shown.sub), h.span.class("grow"),
            h.div.class("seg").children(seg(shown.view === "sequence", false), seg(shown.view === "times", true))),
          seq)
    )
  }
})
