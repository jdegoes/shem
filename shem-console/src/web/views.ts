/**
 * The web host's views (`effect/ui/html`): each core Logic finished with `Html.component(logic).make({ view })`.
 * Everything shown comes from the core's screens and copy; these place it in the page and add the browser's keys.
 */
import { Html, HtmlSubscription } from "effect/ui/html"
import { ActorDetailLogic, ActorDetailMessage } from "../core/actor-detail.ts"
import { ActorListLogic } from "../core/actor-list.ts"
import { ConsoleLogic, ConsoleMessage, crumbOf, top } from "../core/console.ts"
import { copy } from "../core/copy.ts"
import { EventTailLogic } from "../core/event-tail.ts"
import { detailKeys, frameKeys, type HostKeys, keyTable, listKeys, stateKeys, tailKeys } from "../core/keys.ts"
import { connectionWord, detailScreen, listScreen, type Table, tailScreen } from "../core/screens.ts"

/** The browser's names for the core's keys (`KeyboardEvent.key`). */
export const webKeys: HostKeys = {
  down: { key: "ArrowDown" }, up: { key: "ArrowUp" }, j: { key: "j" }, k: { key: "k" }, g: { key: "g" }, G: { key: "G" },
  enter: { key: "Enter" }, escape: { key: "Escape" }, "1": { key: "1" }, "2": { key: "2" }, p: { key: "p" }, n: { key: "n" },
  R: { key: "R" }, ":": { key: ":" }, q: { key: "q" }
}

const table = (h: Html.H<any>, t: Table, label: string) =>
  h.table.attrs({ role: "grid", "aria-label": label, "aria-rowcount": String(t.total) }).children(
    h.thead(h.tr(t.columns.map((c) => h.th.attr("scope", "col").children(c)))),
    h.tbody(t.rows.map((r, i) =>
      h.tr.key(r.id).attrs({
        "data-row": r.id, "aria-rowindex": String(t.start + i + 1), "aria-selected": r.selected ? "true" : "false",
        class: [r.selected ? "selected" : "", r.tone ?? ""].join(" ").trim()
      }).children(r.cells.map((c) => h.td(c)))))
  )

export const WebActorList = Html.component(ActorListLogic).make({
  subscriptions: ({ props }) => [props.active && HtmlSubscription.shortcuts(keyTable(listKeys, webKeys))],
  view: (h, model) => {
    const s = listScreen(model, Date.now())
    return h.section.attrs({ "aria-label": copy.screens.actors, ...(h.props.active ? {} : { hidden: "" }) }).children(
      s.banner === null ? null : h.p.attrs({ role: "status", class: "banner" }).children(s.banner, h.kbd(" n")),
      s.placeholder === null ? table(h, s.table, copy.screens.actors) : h.p.attr("role", "status").children(s.placeholder),
      h.p.attr("class", "count").children(s.count)
    )
  }
})

export const WebEventTail = Html.component(EventTailLogic).make({
  subscriptions: ({ props }) => [props.active && HtmlSubscription.shortcuts(keyTable(tailKeys, webKeys))],
  view: (h, model) => {
    const s = tailScreen(model)
    return h.section.attrs({ "aria-label": copy.screens.events }).children(
      h.p.attrs({ role: "status", class: model.paused ? "paused" : "live" }).children(s.live, s.held === null ? "" : ` · ${s.held}`),
      s.placeholder === null ? table(h, s.table, copy.screens.events) : h.p.attr("role", "status").children(s.placeholder),
      h.p.attr("class", "count").children(s.count)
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
      h.h2(s.title, ...s.facts.map((f) => h.span.attr("class", "fact").children(f))),
      h.div.attrs({ role: "tablist" }).children(s.tabs.map((t) =>
        h.button.attrs({ role: "tab", "aria-selected": t.selected ? "true" : "false", tabindex: t.selected ? "0" : "-1" })
          .on("click", ActorDetailMessage.SelectedTab({ tab: t.tab })).children(t.label))),
      model.tab === "state"
        ? h.div.attr("role", "tabpanel").children(
          s.placeholder !== null ? h.p.attr("role", "status").children(s.placeholder)
            : h.div(h.p.attr("class", "caption").children(s.caption ?? ""), h.pre.attr("aria-label", copy.tabs.state).children(s.lines.join("\n"))))
        : h.div.attr("role", "tabpanel").children(
          WebEventTail(h, { key: "tail", props: { scope: { actor: h.props.type, key: h.props.key }, active: h.props.active, rows: h.props.rows, width: h.props.width } }))
    )
  }
})

export const WebConsole = Html.component(ConsoleLogic).make({
  subscriptions: () => [HtmlSubscription.shortcuts(keyTable(frameKeys, webKeys))],
  view: (h, model) => {
    const screen = top(model)
    const rows = Math.max(5, model.height - 8)
    const onOpen = { Opened: ({ type, key }: { readonly type: string; readonly key: string }) => ConsoleMessage.OpenedActor({ type, key }) }
    return h.div.attr("class", "frame").children(
      h.header.children(
        h.strong(copy.product),
        h.span.attr("class", "connection").children(connectionWord(h.reads.connection)),
        h.nav.attr("aria-label", "breadcrumb").children(crumbOf(model, "app"))
      ),
      h.main(
        // (the list stays mounted under what it opened, so Back finds its cursor where it was)
        WebActorList(h, { key: "actors", props: { active: screen._tag === "Actors" && model.palette === null, rows, width: model.width }, onEmit: onOpen }),
        screen._tag === "Actor"
          ? WebActorDetail(h, { key: `actor:${screen.type}:${screen.key}`, props: { type: screen.type, key: screen.key, active: model.palette === null, rows, width: model.width } })
          : null,
        screen._tag === "Events"
          ? WebEventTail(h, { key: "events", props: { scope: {}, active: model.palette === null, rows, width: model.width }, onEmit: onOpen })
          : null
      ),
      h.footer.children(
        model.palette === null
          ? h.p.attr("class", "note").children(model.note ?? copy.palette.hint)
          : h.form.on("submit", ConsoleMessage.SubmittedPalette()).children(
            h.label(copy.palette.prompt,
              h.input.attrs({ "aria-label": "view", autofocus: "" }).value(model.palette)
                .on("input", ({ value }) => ConsoleMessage.ChangedPalette({ text: value }))))
      )
    )
  }
})
