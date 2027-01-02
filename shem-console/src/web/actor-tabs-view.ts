/**
 * The web console's Modes, Timers, Outbox, Graph and Agent tabs (ticket 207; guide §4.3, §4.5, §4.15): the core's
 * `ActorTabsLogic` drawn by `tabScreenOf`. What a tab cannot show yet is said above it (its degraded state, from its
 * reader). Each table is fitted to the tab as measured, and the cards stack (ticket 497's layout).
 */
import { Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import { ActorTabsLogic, ActorTabsMessage, DEGRADED_LABEL, readingsOf, tabScreenOf } from "../core/actor-tabs.ts"
import { copy } from "../core/copy.ts"
import { type Fitted, WANT_MOST } from "../core/invocations.ts"
import { actorTabKeys, keyTable } from "../core/keys.ts"
import { webKeys } from "./keys.ts"
import { cardWidth, cellProbe, headProbe } from "./views.ts"

const CursorRow = Html.ref("ActorTabsCursor", "tr")
const WebTabsMessage = UiSchema.TaggedEnum({ MovedCursor: {}, Done: {} })

export const WebActorTabs = Html.component(ActorTabsLogic, { message: WebTabsMessage }).make({
  update: {
    MovedCursor: ($) => $.run(HtmlCommand.scrollIntoView(CursorRow, () => WebTabsMessage.Done(), { block: "nearest" })),
    Done: ($) => $.model
  },
  subscriptions: ({ props, model }) => [
    props.active && HtmlSubscription.shortcuts(keyTable(actorTabKeys[props.tab], webKeys)),
    props.active && Subscription.make("cursor", model.cursor, () => Stream.make(WebTabsMessage.MovedCursor())),
    // (the frame is told what the tab shows once it is mounted, and after each change of the props)
    props.tells === true && Subscription.make("told", model.told === undefined ? "" : JSON.stringify(model.told), () => model.told === undefined ? Stream.make(ActorTabsMessage.Changed()) : Stream.empty)
  ],
  view: (h, model) => {
    const s = tabScreenOf(h.props, model, readingsOf(h.queries))
    const section = h.section.attrs({ "aria-label": copy.tabs[h.props.tab] }).class("detailtab", `t-${h.props.tab}`)
      .onMount(cardWidth(ActorTabsMessage.MeasuredCard))
    const probes = [cellProbe(h, ActorTabsMessage.MeasuredCard), headProbe(h, ActorTabsMessage.MeasuredCard)]
    const degraded = s.degraded.length === 0 ? null
      : h.ul.attrs({ "aria-label": DEGRADED_LABEL }).class("degraded").children(s.degraded.map((d, i) => h.li.key(`d${i}`).class("caption").children(d)))
    const note = s.note === null ? null : h.p.attr("role", "status").class("note").children(s.note)
    const empty = (text: string | null) => text === null ? null : h.p.attr("role", "status").class("placeholder").children(text)
    type T = Fitted<{ readonly cells: ReadonlyArray<string> }>
    const cols = (t: T) => h.colgroup(t.heads.map((hd) => h.col.key(hd.id).class(`w-${Math.min(WANT_MOST, hd.want)}`)))
    const heads = (t: T) => h.thead(h.tr(t.heads.map((hd) => h.th.key(hd.id).attr("scope", "col").children(hd.label))))
    const hidden = (t: T) => t.hidden === null ? null : h.p.attrs({ role: "note" }).class("hiddencols").children(t.hidden)
    const cell = (t: T, j: number, text: string) => h.td.key(t.heads[j]!.id).class(t.wraps.includes(t.heads[j]!.id) && "wrap").children(text)
    const row = (r: { readonly id: string; readonly index: number; readonly focused: boolean }) =>
      (r.focused ? h.tr.ref(CursorRow) : h.tr).key(r.id).attrs({ "data-row": r.id, ...(r.focused ? { "aria-current": "true" } : {}) })
        .class("rowlink", r.focused && "cursor").on("click", ActorTabsMessage.PickedRow({ index: r.index }))
    const headOf = (caption: string) => h.div.class("frame-head").children(h.h3.class("navlabel").children(caption))
    switch (s._tag) {
      case "Modes": {
        const seg = (on: boolean, list: boolean) => {
          // (ticket 521: the shared toggle, `.btn` as Invocations' is, its selected one drawn by the shared style)
          const b = h.button.attrs({ type: "button", "aria-pressed": on ? "true" : "false", ...(on ? { disabled: "" } : {}) }).class("btn", "sm", on && "on")
          return (on ? b : b.on("click", ActorTabsMessage.ToggledView())).children(list ? s.toggle.list : s.toggle.chart)
        }
        const body = s.empty !== null ? empty(s.empty)
          : s.view === "chart"
            ? h.ol.attrs({ "aria-label": copy.tabs.modes }).class("modechart").children(s.nodes.map((n) =>
              h.li.key(`${n.depth}:${n.name}`).attrs({ "data-mode": n.name, ...(n.focused ? { "aria-current": "true" } : {}) }).class("mode", `d-${Math.min(4, n.depth)}`, n.focused && "on").children(n.name)))
            : h.ol.attrs({ "aria-label": s.path.caption }).class("modepath").children(s.path.rows.map((r, i) =>
              h.li.key(`p${i}`).attr("data-mode", r.mode).children(h.span.class("mode").children(r.mode), " ", h.span.class("muted").children(r.when))))
        return section.children(...probes, degraded, note, h.div.class("cards").children(
          h.div.key("modes").class("frame-card").children(
            h.div.class("frame-head").children(h.h3.class("navlabel").children(s.view === "chart" ? copy.tabs.modes : s.path.caption), h.span.class("grow"),
              h.div.class("seg").children(seg(s.view === "chart", false), seg(s.view === "list", true))),
            body)))
      }
      case "Timers": {
        const t = s.table
        return section.children(...probes, degraded, note, h.div.class("cards").children(h.div.key("timers").class("frame-card").children(headOf(copy.tabs.timers),
          s.empty !== null ? empty(s.empty) : hidden(t),
          s.empty !== null ? null : h.table.attrs({ "aria-label": copy.tabs.timers }).class("grid").children(cols(t), heads(t),
            // (ticket 521: DUE formatted, its full timestamp the cell's title)
            h.tbody(t.rows.map((r) => row(r).class(r.late && "t-gold").children(r.cells.map((c, j) => t.heads[j]!.id === "due" ? cell(t, j, c).attr("title", r.due)
              : t.heads[j]!.id !== "cancel" ? cell(t, j, c)
              : h.td.key("cancel").class("right").children(r.cancel === "off"
                ? h.button.attrs({ type: "button", disabled: "", "aria-disabled": "true", title: s.cancel.off, "data-action": "cancel-timer" }).class("btn", "sm", "danger").children(s.cancel.label, " ", h.kbd(copy.keyActs.cancel))
                : h.span.attr("title", s.cancel.cannotWhy).class("muted").children(s.cancel.cannot))))))))))
      }
      case "Outbox": {
        const t = s.table
        return section.children(...probes, degraded, note, h.div.class("cards").children(h.div.key("outbox").class("frame-card").children(headOf(copy.tabs.outbox),
          s.empty !== null ? empty(s.empty) : hidden(t),
          s.empty !== null ? null : h.table.attrs({ "aria-label": copy.tabs.outbox }).class("grid").children(cols(t), heads(t),
            h.tbody(t.rows.map((r) => row(r).children(r.cells.map((c, j) => cell(t, j, c)))))))))
      }
      case "Graph": {
        const t = s.table, g = s.statics
        // (ticket 550: the type's static graph, each kind of edge labelled, beside the runtime neighbours)
        const statics = h.div.key("static").attr("data-part", "static-graph").class("frame-card").children(headOf(g.caption),
          g.note === null ? null : h.p.attr("role", "status").class("placeholder", g.note.tone !== "muted" && `t-${g.note.tone}`).children(g.note.text),
          g.kinds.length === 0 ? null : h.dl.attrs({ "aria-label": g.caption }).class("statics").children(g.kinds.flatMap((k) => [
            h.dt.key(`t-${k.kind}`).attr("data-kind", k.kind).class("caption").children(k.label),
            h.dd.key(`d-${k.kind}`).attr("data-kind", k.kind).children(k.none !== null ? h.span.class("muted").children(k.none)
              : h.ul.class("names").children(k.names.map((n) => h.li.key(n).children(h.code(n)))))])))
        return section.children(...probes, degraded, note, h.div.class("cards").children(h.div.key("graph").class("frame-card").children(headOf(s.self),
          s.empty !== null ? empty(s.empty) : hidden(t),
          s.empty !== null ? null : h.table.attrs({ "aria-label": copy.tabs.graph }).class("grid").children(cols(t), heads(t),
            h.tbody(t.rows.map((r) => row(r).attr("data-opens", r.opens ? "true" : "false").children(r.cells.map((c, j) => cell(t, j, c))))))), statics))
      }
      case "Agent": {
        if (!s.harness) return section.children(...probes, note, empty(s.empty))
        const entries = s.entries.length === 0 ? empty(s.empty)
          : h.ol.attrs({ "aria-label": s.caption }).class("transcript").children(s.entries.map((e) =>
            h.li.key(e.id).attrs({ "data-entry": e.id, "data-role": e.role, ...(e.focused ? { "aria-current": "true" } : {}) })
              .class("msg", e.role, e.focused && "cursor", e.tool?.failed === true && "t-rose").on("click", ActorTabsMessage.PickedRow({ index: e.index })).children(
                h.div.class("who").children(e.who),
                h.p.class("body").children(e.text),
                e.calls.length === 0 ? null : h.ul.class("toolcalls").children(e.calls.map((c, j) => h.li.key(c.id).class("toolcall").children(
                  h.span.class("tcall").children(e.callLabels[j] ?? c.name),
                  e.expanded ? h.pre.class("targ").children(c.argument) : null))))))
        return section.children(...probes, degraded, note, h.div.class("cards").children(
          h.div.key("transcript").class("frame-card").children(
            h.div.class("frame-head").children(h.h3.class("navlabel").children(s.caption), h.span.class("muted").children(s.sub), h.span.class("grow"),
              s.interrupt.live
                ? h.button.attrs({ type: "button", "data-action": "interrupt-prompt" }).class("btn", "sm", "danger").on("click", ActorTabsMessage.RequestedX()).children(s.interrupt.label, " ", h.kbd(s.interrupt.key))
                : null),
            s.running === null ? null : h.p.attr("role", "status").class("caption").children(s.running),
            entries),
          h.div.key("tools").class("frame-card").children(h.div.class("frame-head").children(h.h3.class("navlabel").children(s.tools.caption)),
            h.ul.attr("aria-label", s.tools.caption).class("plain").children(s.tools.items.map((t, i) => h.li.key(`t${i}`).class("mono").children(t)))),
          // (ticket 551: a bar per running prompt, its steps of the limit, as a meter a screen reader reads; else one line)
          h.div.key("budget").class("frame-card").children(h.div.class("frame-head").children(h.h3.class("navlabel").children(s.budget.caption)),
            s.budget.text === null ? null : h.p.attrs({ "data-budget": "", ...(s.budget.why === null ? {} : { title: s.budget.why }) }).class("muted").children(s.budget.text),
            s.budget.bars.length === 0 ? null : h.ul.attr("aria-label", s.budget.caption).class("plain", "spend").children(s.budget.bars.map((b) =>
              h.li.key(b.handle).attrs({ "data-spend": b.handle, ...(b.atLimit ? { "data-at-limit": "" } : {}) }).class("spendrow", b.atLimit && "full").children(
                h.span.class("mono", "spendhandle").children(b.handle),
                h.div.attrs({ role: "meter", "aria-label": b.handle, "aria-valuemin": "0", "aria-valuemax": String(b.limit), "aria-valuenow": String(b.steps), "aria-valuetext": b.text })
                  .class("spendtrack").children(h.i.class("spendbar", `sp-${b.percent - (b.percent % 2)}`)),
                h.span.class("spendtext").children(b.text)))))))
      }
    }
  }
})
