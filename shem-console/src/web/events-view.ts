/**
 * The web console's Events screen (ticket 221, guide §5.3): the core's `EventsLogic` drawn by `eventsScreen`. The
 * page head with the rate and Pause (`p`), the filter (`/` focuses it, Enter gives the keys back, as the Actors list's query), the count against the
 * cap and the held chip, then the tail. Where no stream is served, the unsupported state in place of the table
 * (Golem, Cloudflare), or the poll's notice above the changes it saw (Cluster).
 */
import { Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import { copy } from "../core/copy.ts"
import { EventsLogic, EventsMessage, eventsScreen } from "../core/events.ts"
import { keyTable, tailKeys } from "../core/keys.ts"
import { fitCard, hiddenNote } from "../core/screens.ts"
import { cardWidth, cellProbe, headProbe, webKeys } from "./views.ts"

const FilterField = Html.ref("EventsFilter", "input")
const CursorRow = Html.ref("EventsCursor", "tr")
const WebEventsMessage = UiSchema.TaggedEnum({ PressedSlash: {}, LeftField: {}, Done: {}, MovedCursor: {} })

export const WebEvents = Html.component(EventsLogic, { message: WebEventsMessage }).make({
  update: {
    PressedSlash: ($) => $.run(HtmlCommand.focus(FilterField, () => WebEventsMessage.Done())),
    LeftField: ($) => $.run(HtmlCommand.blur(FilterField, () => WebEventsMessage.Done())),
    Done: ($) => $.model,
    MovedCursor: ($) => $.run(HtmlCommand.scrollIntoView(CursorRow, () => WebEventsMessage.Done(), { block: "nearest" }))
  },
  subscriptions: ({ props, model }) => [
    props.active && HtmlSubscription.shortcuts([
      ...keyTable(model.follow === null ? tailKeys : [], webKeys),
      { key: webKeys["/"]!.key, message: WebEventsMessage.PressedSlash() }
    ]),
    props.active && model.tail.paused && Subscription.make("cursor", model.tail.cursor, () => Stream.make(WebEventsMessage.MovedCursor()))
  ],
  view: (h, model) => {
    const s = eventsScreen(model, h.props.types)
    const head = h.div.class("pagehead", "evhead").children(
      h.div.children(h.h2.class("sec").children(copy.screens.events), h.p.class("dim").children(copy.web.events.lede)),
      s.live === null ? null : h.div.class("evlive").children(
        h.span.attrs({ role: "status" }).class("live", s.paused ? "s-tailPaused" : "s-live").children(s.paused ? s.live : s.rate === null ? s.live : `${s.live} · ${s.rate}`),
        h.button.attrs({ type: "button", "aria-pressed": s.paused ? "true" : "false" }).class("btn", "sm").on("click", EventsMessage.ToggledPause())
          .children(s.paused ? copy.web.events.resume : copy.web.events.pause, " ", h.kbd("p"))))
    if (s.notice !== null && s.notice.unsupported)
      return h.section.attrs({ "aria-label": copy.screens.events }).class("events").children(head,
        h.div.attrs({ role: "region", "aria-label": s.notice.title }).class("costask", "unsupported").children(
          h.h2.class("sec").children(s.notice.title), h.p.class("dim").children(s.notice.text)))
    const t = s.table
    // (ticket 432: the columns that fit the card, by 422's `fitHeads`; each row's cells follow them, and the note names
    //  what went; the actor's and the handle's full text in their title, where they are cut with …)
    //  (ticket 441: to the card and the `ch` the browser measured; ticket 439: each column as wide as the wider of its
    //  header and its cells, so no header is cut)
    const heads = fitCard(s.heads, model.card, h.props.width)
    const keep = heads.map((hd) => s.heads.findIndex((x) => x.id === hd.id))
    const hiddenCols = hiddenNote(s.heads, heads)
    const titled = (id: string) => id === "actor" || id === "handle"
    return h.section.attrs({ "aria-label": copy.screens.events }).class("events").onMount(cardWidth(EventsMessage.MeasuredCard)).children(head,
      cellProbe(h, EventsMessage.MeasuredCard),
      headProbe(h, EventsMessage.MeasuredCard),
      h.div.class("qbar").children(
        h.form.attrs({ role: "search" }).class("qbox", s.filterError !== null && "err").on("submit", WebEventsMessage.LeftField()).children(
          h.label.class("slash").children(h.kbd("/"), h.span.class("sr").children(copy.web.events.filter)),
          h.input.ref(FilterField).attrs({ "aria-label": copy.web.events.filter, placeholder: copy.web.events.filterHint, spellcheck: "false", autocomplete: "off" }).value(model.filter)
            .on("input", ({ value }) => EventsMessage.ChangedFilter({ text: value }))
            .on("keydown", ({ key }) => key === "Escape" ? WebEventsMessage.LeftField() : undefined)),
        s.match === null ? null : h.span.class("count").children(s.match)),
      s.filterError === null ? null : h.p.attrs({ role: "alert" }).class("qerr").children(s.filterError),
      s.notice === null ? null : h.div.attrs({ role: "note", "aria-label": s.notice.title }).class("where", "t-gold").children(h.strong(s.notice.title), " ", s.notice.text),
      h.div.class("bar").children(
        s.count === null ? null : h.p.class("count").children(s.count),
        hiddenCols === null || s.placeholder !== null ? null : h.p.attrs({ role: "note" }).class("hiddencols").children(hiddenCols),
        s.held === null ? null : h.p.attrs({ role: "status" }).class("banner").children(s.held)),
      s.placeholder !== null ? h.p.attr("role", "status").class("placeholder").children(s.placeholder)
        : h.table.attrs({ role: "grid", "aria-label": copy.screens.events, "aria-rowcount": String(t.total), "data-received": String(model.arrived) }).class("grid", "evgrid").children(
          // (each column's width on its col, in the cells' own font: a head's label font is smaller, ticket 432)
          h.colgroup(heads.map((hd) => h.col.key(hd.id).class(`c-${hd.id}`, hd.id !== "actor" && `w-${hd.want}`))),
          h.thead(h.tr(heads.map((hd) => h.th.key(hd.id).attr("scope", "col").class(`c-${hd.id}`).children(hd.label)))),
          h.tbody(t.rows.map((r, i) =>
            (r.selected ? h.tr.ref(CursorRow) : h.tr).key(r.id).attrs({
              "data-row": r.id, "aria-rowindex": String(t.start + i + 1), "aria-selected": r.selected ? "true" : "false"
            }).class(r.selected && "cursor", r.tone !== null && `s-${r.tone}`).children(keep.map((at, j) => {
              const c = r.cells[at]!
              return h.td.attrs(titled(heads[j]!.id) ? { title: c } : {}).class(`c-${heads[j]!.id}`).children(c)
            })))))
    )
  }
})
