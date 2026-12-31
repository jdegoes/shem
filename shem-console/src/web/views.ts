/**
 * The web host's views (`effect/ui/html`): each core Logic finished with `Html.component(logic).make({ view })`.
 * Everything shown comes from the core's screens and copy; these place it in the page and add the browser's keys.
 * The look is the tokens' stylesheet (`style.ts`); a view adds only its class names, a status's as `s-<status>`.
 */
import { UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import { ActorDetailLogic, ActorDetailMessage } from "../core/actor-detail.ts"
import { ActorListLogic } from "../core/actor-list.ts"
import { ConsoleLogic, ConsoleMessage, crumbOf, reduce, top } from "../core/console.ts"
import { copy } from "../core/copy.ts"
import { EventTailLogic } from "../core/event-tail.ts"
import { detailKeys, frameKeys, type HostKeys, keyTable, listKeys, stateKeys, tailKeys } from "../core/keys.ts"
import { connectionWord, detailScreen, listScreen, type Table, tailScreen } from "../core/screens.ts"

/** The browser's names for the core's keys (`KeyboardEvent.key`). */
export const webKeys: HostKeys = {
  down: { key: "ArrowDown" }, up: { key: "ArrowUp" }, j: { key: "j" }, k: { key: "k" }, g: { key: "g" }, G: { key: "G" },
  enter: { key: "Enter" }, escape: { key: "Escape" }, "1": { key: "1" }, "2": { key: "2" }, p: { key: "p" }, n: { key: "n" },
  R: { key: "R" }, ":": { key: ":" }, q: { key: "q" }, tab: { key: "Tab" }
}

const table = (h: Html.H<any>, t: Table, label: string) =>
  h.table.attrs({ role: "grid", "aria-label": label, "aria-rowcount": String(t.total) }).class("grid").children(
    h.thead(h.tr(t.columns.map((c) => h.th.attr("scope", "col").children(c)))),
    h.tbody(t.rows.map((r, i) =>
      h.tr.key(r.id).attrs({
        "data-row": r.id, "aria-rowindex": String(t.start + i + 1), "aria-selected": r.selected ? "true" : "false"
      }).class(r.selected && "cursor", r.tone !== null && `s-${r.tone}`).children(r.cells.map((c) => h.td(c)))))
  )

export const WebActorList = Html.component(ActorListLogic).make({
  subscriptions: ({ props }) => [props.active && HtmlSubscription.shortcuts(keyTable(listKeys, webKeys))],
  view: (h, model) => {
    const s = listScreen(model, Date.now())
    return h.section.attrs({ "aria-label": copy.screens.actors, ...(h.props.active ? {} : { hidden: "" }) }).children(
      h.div.class("bar").children(
        h.p.class("count").children(s.count),
        s.banner === null ? null : h.p.attrs({ role: "status" }).class("banner").children(s.banner, " ", h.kbd("n"))),
      s.placeholder === null ? table(h, s.table, copy.screens.actors) : h.p.attr("role", "status").class("placeholder").children(s.placeholder)
    )
  }
})

export const WebEventTail = Html.component(EventTailLogic).make({
  subscriptions: ({ props }) => [props.active && HtmlSubscription.shortcuts(keyTable(tailKeys, webKeys))],
  view: (h, model) => {
    const s = tailScreen(model)
    return h.section.attrs({ "aria-label": copy.screens.events }).children(
      h.div.class("bar").children(
        h.p.attrs({ role: "status" }).class("live", model.paused ? "s-tailPaused" : "s-live").children(s.live, s.held === null ? "" : ` · ${s.held}`),
        h.p.class("count").children(s.count)),
      s.placeholder === null ? table(h, s.table, copy.screens.events) : h.p.attr("role", "status").class("placeholder").children(s.placeholder)
    )
  }
})

export const WebActorDetail = Html.component(ActorDetailLogic).make({
  subscriptions: ({ props, model }) => [
    props.active && HtmlSubscription.shortcuts(keyTable(model.tab === "state" ? [...detailKeys, ...stateKeys] : detailKeys, webKeys))
  ],
  view: (h, model) => {
    const s = detailScreen(h.props, model, h.queries.detail)
    return h.section.attrs({ "aria-label": s.title }).children(
      // (the type's name in the display face, the key, an identifier, in mono)
      h.div.class("detail-head").children(
        h.h2.class("title").children(h.span.class("type").children(h.props.type), " ", h.span.class("id").children(h.props.key)),
        ...s.facts.map((f) => h.span.class("fact").children(f))),
      h.div.attrs({ role: "tablist" }).class("tabs").children(s.tabs.map((t) =>
        h.button.attrs({ role: "tab", "aria-selected": t.selected ? "true" : "false", tabindex: t.selected ? "0" : "-1" })
          .on("click", ActorDetailMessage.SelectedTab({ tab: t.tab })).children(t.label))),
      model.tab === "state"
        ? h.div.attr("role", "tabpanel").children(
          s.placeholder !== null ? h.p.attr("role", "status").class("placeholder").children(s.placeholder)
            : h.div(h.p.class("caption").children(s.caption ?? ""), h.pre.attr("aria-label", copy.tabs.state).class("state").children(s.lines.join("\n"))))
        : h.div.attr("role", "tabpanel").children(
          WebEventTail(h, { key: "tail", props: { scope: { actor: h.props.type, key: h.props.key }, active: h.props.active, rows: h.props.rows, width: h.props.width } }))
    )
  }
})

/** The palette's field: `:` opens the palette and focuses it (a field added after load does not take `autofocus`). */
const PaletteField = Html.ref("PaletteField", "input")
const WebMessage = UiSchema.TaggedEnum({ PressedPalette: {}, FocusedPalette: {} })

export const WebConsole = Html.component(ConsoleLogic, { message: WebMessage }).make({
  update: {
    PressedPalette: ($) => $.set(reduce($.model, ConsoleMessage.OpenedPalette())).run(HtmlCommand.focus(PaletteField, () => WebMessage.FocusedPalette())),
    FocusedPalette: ($) => $.model
  },
  subscriptions: () => [HtmlSubscription.shortcuts([
    ...keyTable(frameKeys.filter((k) => k.key !== ":"), webKeys),
    { key: webKeys[":"].key, message: WebMessage.PressedPalette() }
  ])],
  view: (h, model) => {
    const screen = top(model)
    const rows = Math.max(5, model.height - 8)
    const onOpen = { Opened: ({ type, key }: { readonly type: string; readonly key: string }) => ConsoleMessage.OpenedActor({ type, key }) }
    return h.div.class("frame").children(
      h.header.class("topbar").children(
        h.strong.class("brand").children(copy.product),
        h.span.class("connection", `s-${h.reads.connection.state}`).children(connectionWord(h.reads.connection)),
        h.nav.attr("aria-label", copy.web.frame.breadcrumb).class("crumbs").children(crumbOf(model))
      ),
      h.main(
        // (the list stays mounted under what it opened, so Back finds its cursor where it was)
        WebActorList(h, { key: "actors", props: { active: screen._tag === "Actors" && model.palette === null, rows, width: model.width }, onEmit: onOpen }),
        screen._tag === "Actor"
          ? WebActorDetail(h, { key: `actor:${screen.type}:${screen.key}`, props: { type: screen.type, key: screen.key, tab: screen.tab, active: model.palette === null, rows, width: model.width } })
          : null,
        screen._tag === "Events"
          ? WebEventTail(h, { key: "events", props: { scope: {}, active: model.palette === null, rows, width: model.width }, onEmit: onOpen })
          : null
      ),
      h.footer.class("statusbar").children(
        model.palette === null
          ? h.div.class("keys").children(
            model.note === null ? null : h.p.class("note").children(model.note),
            h.ul.attrs({ "aria-label": copy.web.frame.keyHints }).class("keys").children(
              (screen._tag === "Actors" ? copy.keys.list : screen._tag === "Actor" ? copy.keys.detail : copy.keys.tail)
                .map(([k, label]) => h.li.key(k).class("kh").children(h.kbd(k), label))))
          : h.form.on("submit", ConsoleMessage.SubmittedPalette()).children(
            h.label(copy.palette.prompt,
              h.input.ref(PaletteField).attrs({ "aria-label": copy.web.frame.paletteField }).value(model.palette)
                .on("input", ({ value }) => ConsoleMessage.ChangedPalette({ text: value }))))
      )
    )
  }
})
