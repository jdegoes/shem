/**
 * The web console's Invocations tab (ticket 206, guide §4.4): the core's `InvocationsLogic` drawn by
 * `invocationsScreenOf`. Serving (each running row with its Interrupt button, disabled with its reason until #247)
 * and the ended receipts side by side with the calls held, then the invocation shown: its sequence (a lane per actor,
 * a row per step, each step opening its receiving actor's History) or its times (a waterfall or Durations). What the
 * tab cannot show yet is said above it (the degraded state).
 */
import { Html, HtmlSubscription } from "effect/ui/html"
import { copy } from "../core/copy.ts"
import { InvocationsLogic, InvocationsMessage, invocationsScreenOf } from "../core/invocations.ts"
import { invocationKeys, keyTable } from "../core/keys.ts"
import { webKeys } from "./keys.ts"

/** A bar's offset and width as a class (no inline style): in steps of 2 %. */
const pct = (n: number) => Math.max(0, Math.min(100, Math.round(n / 2) * 2))

export const WebInvocations = Html.component(InvocationsLogic).make({
  subscriptions: ({ props }) => [props.active && HtmlSubscription.shortcuts(keyTable(invocationKeys, webKeys))],
  view: (h, model) => {
    const s = invocationsScreenOf(h.props, model, h.queries.calls)
    const section = h.section.attrs({ "aria-label": copy.tabs.invocations, ...(s.placeholder === copy.invocations.loading ? { "aria-busy": "true" } : {}) }).class("invocations")
    const degraded = h.ul.attrs({ "aria-label": copy.invocations.degraded.steps }).class("degraded").children(s.degraded.map((d, i) => h.li.key(`d${i}`).class("caption").children(d)))
    if (s.placeholder !== null) return section.children(degraded, h.p.attr("role", "status").class("placeholder").children(s.placeholder))
    const rowsOf = (t: typeof s.serving | typeof s.receipts, running: boolean) =>
      t.rows.length === 0 ? h.p.class("placeholder").children(t.empty)
        : h.table.attrs({ "aria-label": t.caption }).class("grid").children(
          h.thead(h.tr(...t.columns.map((c) => h.th.attr("scope", "col").children(c)), running ? h.th.attr("scope", "col").children("") : null)),
          h.tbody(t.rows.map((r) => h.tr.key(r.id).attrs({ "data-row": r.id, "data-index": String(r.index), ...(r.focused ? { "aria-current": "true" } : {}), ...(r.picked ? { "data-picked": "true" } : {}) })
            .class("rowlink", r.focused && "cursor", r.picked && "picked", r.rose && "t-rose")
            .on("click", InvocationsMessage.PickedRow({ index: r.index }))
            .children(...r.cells.map((c, i) => h.td.key(`c${i}`).children(c)),
              running ? h.td.key("x").class("right").children(h.button.attrs({ type: "button", disabled: "", "aria-disabled": "true", title: s.interrupt.off, "data-action": "interrupt" })
                .class("btn", "sm", "danger").children(s.interrupt.label, " ", h.kbd(s.interrupt.key))) : null))))
    const head = (caption: string, sub: string | null) =>
      h.div.class("frame-head").children(h.h3.class("navlabel").children(caption), sub === null ? null : h.span.class("muted").children(sub))
    const held = s.held.rows.length === 0 ? h.p.class("placeholder").children(s.held.empty)
      : h.table.attrs({ "aria-label": s.held.caption }).class("grid").children(
        h.thead(h.tr(s.held.columns.map((c) => h.th.attr("scope", "col").children(c)))),
        h.tbody(s.held.rows.map((r) => h.tr.key(r.id).attr("data-held", r.id).children(r.cells.map((c, i) => h.td.key(`c${i}`).children(c))))))
    const shown = s.shown
    // (the segment's other half toggles the view, as `v` does; the one shown is pressed)
    const seg = (on: boolean, times: boolean) => {
      // (the one shown is pressed and does nothing, so it is disabled: no control that does nothing is live)
      const b = h.button.attrs({ type: "button", "aria-pressed": on ? "true" : "false", ...(on ? { disabled: "" } : {}) }).class(on && "on")
      return (on ? b : b.on("click", InvocationsMessage.ToggledTimes())).children(times ? shown!.toggle.times : shown!.toggle.sequence, times ? " " : null, times ? h.kbd(shown!.toggle.key) : null)
    }
    const seq = shown === null ? null : shown.view === "sequence"
      ? h.div.children(
        h.ol.attrs({ "aria-label": copy.invocations.sequence }).class("lanes").children(shown.lanes.map((l) => h.li.key(l).class("lane").children(l))),
        h.table.attrs({ "aria-label": shown.title }).class("grid", "sequence").children(
          h.thead(h.tr(shown.sequenceColumns.map((c) => h.th.attr("scope", "col").children(c)))),
          h.tbody(shown.steps.map((st, i) => h.tr.key(st.id).attrs({ "data-step": st.id, "data-kind": st.kind, ...(st.focused ? { "aria-current": "true" } : {}) })
            .class("rowlink", st.focused && "cursor", st.rose && "t-rose", st.kind === "end" && "dashed")
            .on("click", InvocationsMessage.PickedStep({ index: i }))
            .children(h.td.children(st.from), h.td.children(`→ ${st.to}`), h.td.children(st.label), h.td.attr("data-at", st.at ?? "").children(st.time))))),
        shown.end === null ? null : h.p.class("caption").children(shown.end))
      : h.table.attr("aria-label", shown.title)
        .attr("data-times", shown.times.kind).class("grid", "times").children(
        h.thead(h.tr(shown.timesColumns.map((c) => h.th.attr("scope", "col").children(c)))),
        h.tbody(shown.times.rows.map((r) => h.tr.key(r.id).attrs({ "data-step": r.id, "data-start": r.start, "data-ms": r.ms === null ? "" : String(r.ms) }).children(
          h.td.children(r.label), h.td.children(r.time),
          h.td.class("barcell").children(h.div.class("bartrack").children(h.i.class("bar", `bl-${pct(r.offset)}`, `bw-${pct(r.width)}`))),
          h.td.class("right").children(r.msText)))))
    return section.children(
      degraded,
      model.note === null ? null : h.p.attr("role", "status").class("note").children(model.note),
      h.div.class("cols2").children(
        h.div.children(
          h.div.key("serving").class("frame-card").children(head(s.serving.caption, s.serving.sub), rowsOf(s.serving, true)),
          h.div.key("receipts").class("frame-card").children(head(s.receipts.caption, s.receipts.sub), rowsOf(s.receipts, false))),
        h.div.key("held").class("frame-card").children(head(s.held.caption, null), held)),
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
