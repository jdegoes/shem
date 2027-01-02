/**
 * The web host's views (`effect/ui/html`): each core Logic finished with `Html.component(logic).make({ view })`.
 * Everything shown comes from the core's screens and copy; these place it in the page and add the browser's keys.
 * The look is the tokens' stylesheet (`style.ts`); a view adds only its class names, a status's as `s-<status>`.
 */
import { Effect, Queue, Schema, Stream } from "effect"
import { Mount, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlMount, HtmlSubscription } from "effect/ui/html"
import { ActorDetailLogic, ActorDetailMessage, type DetailAction, tabOf } from "../core/actor-detail.ts"
import { actorScreenOf, detailHints, tabOwns } from "../core/actor-screen.ts"
import { tabOfScreen } from "../core/screen.ts"
import type { AnyTab } from "../core/trouble.ts"
import { ActorListLogic, ActorListMessage } from "../core/actor-list.ts"
import { ConsoleLogic, ConsoleMessage, crumbsOf, mountKeys, reduce, Screen, screenLabelOf, shownOf, top } from "../core/console.ts"
import { offered, ON_LIST, type Shown } from "../core/hints.ts"
import type { ActorId, ConnectionInfo } from "../core/domain.ts"
import { agentPanelOf, connectionChipOf, foldOf, layoutOf, liveOf, PANE, type SidebarEntry, sidebarOf, statusBarOf, userMenuOf } from "../core/frame.ts"
import { historyOp, linkOf } from "../core/routes.ts"
import { copy } from "../core/copy.ts"
import { EventTailLogic } from "../core/event-tail.ts"
import { deploysHints } from "../core/deploys.ts"
import { WebDeploys } from "./deploys-view.ts"
import { WebEvents } from "./events-view.ts"
import { WebInvocations } from "./invocations-view.ts"
import { invocationHints, OFF_HINTS } from "../core/invocations.ts"
import { isTab207, TAB_OFF_HINTS, type Tab207, tabHints } from "../core/actor-tabs.ts"
import { WebActorTabs } from "./actor-tabs-view.ts"
import { WebDialogFrame } from "./dialog-view.ts"
import { WebInvoke } from "./invoke-view.ts"
import { overviewHints, OverviewLogic, OverviewMessage, overviewScreen } from "../core/overview.ts"
import { CompareLogic, compareScreen } from "../core/compare.ts"
import { countsFollowStream } from "../core/cost.ts"
import { listViewOf, type ListView } from "../core/screen.ts"
import { viewLink, viewsOn } from "../core/saved-views.ts"
import type { WriteAction } from "../core/actor-list.ts"
import { actorKeys, askKeys, chromeKeys, compareKeys, frameKeys, keyTable, listKeys, overviewKeys, pauseKeys, stateKeys, tailKeys } from "../core/keys.ts"
import { WebConnect } from "./connect-view.ts"
import { webKeys } from "./keys.ts"
import { frame } from "../core/tokens.ts"
import { actorsScreen, besideHeads, COL_MOST, connectionChipWordOf, fitCard, hiddenNote, noteLines, type Table, tailScreen } from "../core/screens.ts"

// (the browser's names for the core's keys: keys.ts, shared with Connect's view)
export { webKeys }

const table = (h: Html.H<any>, t: Table, label: string) =>
  h.table.attrs({ role: "grid", "aria-label": label, "aria-rowcount": String(t.total) }).class("grid").children(
    h.thead(h.tr(t.columns.map((c) => h.th.attr("scope", "col").children(c)))),
    h.tbody(t.rows.map((r, i) =>
      h.tr.key(r.id).attrs({
        "data-row": r.id, "aria-rowindex": String(t.start + i + 1), "aria-selected": r.selected ? "true" : "false"
      }).class(r.selected && "cursor", r.tone !== null && `s-${r.tone}`).children(r.cells.map((c) => h.td(c)))))
  )

/** The Actors screen's fields: the query (`/` focuses it), a saved view's name, a state column's path. */
const QueryField = Html.ref("QueryField", "input")
const SaveField = Html.ref("SaveField", "input")
const ColumnField = Html.ref("ColumnField", "input")
/** The cursor's row, scrolled into view as the cursor moves (ticket 415: the rows past the fold scroll). */
const CursorRow = Html.ref("CursorRow", "tr")
const WebListMessage = UiSchema.TaggedEnum({ PressedSlash: {}, Focused: {}, LeftField: {}, LeftColumn: {}, MovedCursor: {} })

/** A table's card, measured (ticket 441): its content box's width, as the browser lays it out, for `fitCard`. */
export const cardWidth = <M>(message: (m: { readonly width: number }) => M) =>
  HtmlMount.Size().pipe(Mount.map(({ width }: { readonly width: number }) => message({ width })))
/** The cells' `ch`, measured (ticket 441): an unseen run of `PROBE_CHARS` zeros in the cells' face (`.cellprobe`, drawn
 *  from its `data-probe` by CSS, so no text of it is the page's), its width over their count. */
export const PROBE_CHARS = 10
export const cellProbe = <M>(h: Html.H<any>, message: (m: { readonly ch: number }) => M) =>
  h.span.attrs({ "aria-hidden": "true", "data-probe": "0".repeat(PROBE_CHARS) }).class("cellprobe")
    .onMount(HtmlMount.Size().pipe(Mount.map(({ width }: { readonly width: number }) => message({ ch: width / PROBE_CHARS }))))
/** The headers' `ch`, measured (ticket 439): the same unseen run in the headers' label face, uppercase and tracked
 *  (`.headprobe`), so the fit counts a header's characters as the browser draws them. */
export const headProbe = <M>(h: Html.H<any>, message: (m: { readonly head: number }) => M) =>
  h.span.attrs({ "aria-hidden": "true", "data-probe": "0".repeat(PROBE_CHARS) }).class("headprobe")
    .onMount(HtmlMount.Size().pipe(Mount.map(({ width }: { readonly width: number }) => message({ head: width / PROBE_CHARS }))))

/** The Actors screen (ticket 200): its query bar, its columns, marks and bulk bar, the cost notice and saved views,
 *  all from the core's `actorsScreen`. */
export const WebActorList = Html.component(ActorListLogic, { message: WebListMessage }).make({
  update: {
    PressedSlash: ($) => $.run(HtmlCommand.focus(QueryField, () => WebListMessage.Focused())),
    Focused: ($) => $.model,
    LeftField: ($) => $.run(HtmlCommand.blur(QueryField, () => WebListMessage.Focused())),
    // (Esc in the column field gives the keys back to the list, as in the query)
    LeftColumn: ($) => $.run(HtmlCommand.blur(ColumnField, () => WebListMessage.Focused())),
    MovedCursor: ($) => $.run(HtmlCommand.scrollIntoView(CursorRow, () => WebListMessage.Focused(), { block: "nearest" }))
  },
  subscriptions: ({ props, model }) => [
    props.active && model.saving === null && HtmlSubscription.shortcuts([
      ...keyTable(listKeys, webKeys),
      { key: webKeys["/"]!.key, message: WebListMessage.PressedSlash() }
    ]),
    // (keyed by the cursor's actor: each move scrolls its row into view, once it is drawn)
    props.active && model.cursor !== null && Subscription.make("cursor", `${model.cursor.type}\u0000${model.cursor.key}`, () => Stream.make(WebListMessage.MovedCursor()))
  ],
  view: (h, model) => {
    const s = actorsScreen(model, Date.now())
    const label = screenLabelOf(h.props.type === undefined ? Screen.Actors({}) : Screen.ActorsOfType({ type: h.props.type }))
    const L = copy.web.list
    const V = copy.web.views
    // (Enter on a focused button is the button's, never also the list's open: `onEnter`, below)
    const btn = (message: unknown) => h.button.attr("type", "button").on("click", () => message as never).on("keydown", onEnter(message), { preventDefault: true })
    const hidden = (h.props.shown ?? h.props.active) ? {} : { hidden: "" }
    if (s.ask !== null)
      return h.section.attrs({ "aria-label": label, ...hidden }).class("actors").children(
        h.div.attrs({ role: "region", "aria-label": s.ask.eyebrow }).class("costask").children(
          h.p.class("eyebrow", "t-gold").children(s.ask.eyebrow),
          h.h2.class("sec").children(s.ask.head),
          h.p.class("dim").children(s.ask.text),
          h.div.class("row").children(
            btn(ActorListMessage.AcceptedCost()).class("btn", "primary").children(s.ask.accept),
            btn(ActorListMessage.DeclinedCost()).class("btn").children(s.ask.decline))))
    // (ticket 422: the columns that fit the card, by the core's `fitHeads`; each row's cells follow them; beside the
    //  detail, its compact columns fitted the same way (decision 1016); ticket 441: to the card and the `ch` the
    //  browser measured, `cardMeasures`, not to an assumed 8px a cell; ticket 439: each column as wide as the wider
    //  of its header and its cells, so no header is cut)
    const heads = fitCard(h.props.beside === true ? besideHeads(s.heads) : s.heads, model.card, h.props.width)
    const keep = heads.map((hd) => s.heads.findIndex((x) => x.id === hd.id))
    const hiddenCols = hiddenNote(s.heads, heads)
    const cls = (i: number) => [`c-${heads[i]!.path === null ? heads[i]!.id : "state"}`, heads[i]!.order !== "none" && "sorted"] as const
    const grid = h.table.attrs({ role: "grid", "aria-label": label, "aria-rowcount": String(s.table.total), "aria-multiselectable": "true" }).class("grid", "actgrid").children(
      // (each column at its `want` in the cells' own face, the key taking the rest: beside the detail too, ticket 424)
      h.colgroup(heads.map((hd) => h.col.key(hd.id).class(hd.id === "key" ? "c-key" : `w-${Math.min(COL_MOST, hd.want)}`))),
      h.thead(h.tr(heads.map((hd, i) => h.th.key(hd.id).attrs({ scope: "col", ...(hd.sort === null ? {} : { "aria-sort": hd.order }) }).class(...cls(i)).children(
        hd.sort !== null ? btn(ActorListMessage.SortedBy({ by: hd.sort })).attrs({ title: L.sortBy(hd.label.toLowerCase()) }).class("sorter").children(hd.label, hd.order === "none" ? "" : hd.order === "descending" ? " ↓" : " ↑")
          : hd.path !== null ? h.span.class("statecol").children(hd.label, " ", btn(ActorListMessage.RemovedColumn({ path: hd.path })).attrs({ "aria-label": L.removeColumn(hd.path), title: L.removeColumn(hd.path) }).class("x").children("×"))
          : hd.id === "mark" ? h.span.class("sr").children(hd.label) : hd.label)))),
      h.tbody(s.table.rows.map((r, i) =>
        (r.selected ? h.tr.ref(CursorRow) : h.tr).key(r.id).attrs({
          "data-row": r.id, "aria-rowindex": String(s.table.start + i + 1), "aria-selected": r.selected ? "true" : "false", "data-marked": r.marked === true ? "true" : "false"
        }).class(r.selected && "cursor", r.marked === true && "marked").children(keep.map((at, j) => {
          const title = r.titles?.[at] ?? null
          return h.td.attrs(title === null ? {} : { title }).class(...cls(j)).children(r.cells[at]!)
        })))))
    const q = s.query
    // (aria-busy while the first read is out: the page says it is still loading, which the walks wait on, ticket 411)
    const busy = model.loaded ? {} : { "aria-busy": "true" as const }
    return h.section.attrs({ "aria-label": label, ...busy, ...hidden }).class("actors").onMount(cardWidth(ActorListMessage.MeasuredCard)).children(
      cellProbe(h, ActorListMessage.MeasuredCard),
      headProbe(h, ActorListMessage.MeasuredCard),
      h.div.class("qbar").children(
        h.form.attrs({ role: "search" }).class("qbox", q.error !== null && "err").on("submit", WebListMessage.LeftField()).children(
          h.label.class("slash").children(h.kbd("/"), h.span.class("sr").children(L.queryField)),
          h.input.ref(QueryField).attrs({ "aria-label": L.queryField, spellcheck: "false", autocomplete: "off" }).value(q.text)
            .on("input", ({ value }) => ActorListMessage.ChangedQuery({ text: value }))
            .on("keydown", ({ key }) => key === "Escape" ? WebListMessage.LeftField() : undefined)),
        q.count === null ? null : h.span.class("count").children(q.count),
        model.saving === null || model.saving === undefined
          ? btn(ActorListMessage.OpenedSave()).class("btn", "sm").children(V.save)
          : h.form.attrs({ "aria-label": V.save }).class("saveform").on("submit", ActorListMessage.SubmittedSave()).children(
            h.input.ref(SaveField).attrs({ "aria-label": V.name, autocomplete: "off" }).value(model.saving)
              .on("input", ({ value }) => ActorListMessage.ChangedSaveName({ text: value })),
            h.button.attr("type", "submit").class("btn", "sm", "primary").children(V.save),
            btn(ActorListMessage.ClosedSave()).class("btn", "sm").children(V.close)),
        btn(ActorListMessage.RequestedCopyLink()).class("btn", "sm").children(V.copyLink)),
      q.error === null ? null : h.div.attrs({ role: "alert" }).class("qerr").children(h.pre.class("caret").children(q.error.caret), h.p.children(q.error.line)),
      q.where === null ? null : h.p.class("where", q.gold && "t-gold").children(q.where),
      q.unserved === null ? null : h.p.class("where", "t-gold").children(q.unserved),
      h.div.class("bar").children(
        h.p.class("count").children(s.count),
        // (the hidden-columns count and the sort note read together: beside each other, or the note under the
        //  count's left edge, ticket 458)
        h.div.class("barnote").children(
          hiddenCols === null ? null : h.p.attrs({ role: "note" }).class("hiddencols").children(hiddenCols),
          h.p.class("sortedby").children(s.sortedBy)),
        s.banner === null ? null : h.p.attrs({ role: "status" }).class("banner").children(s.banner, " ", h.kbd("n")),
        s.byHand === null ? null : h.p.class("byhand").children(s.byHand),
        s.stale === null ? null : h.p.attrs({ role: "status" }).class("stale").children(s.stale),
        // (ticket 520: a type the read could not list, named with the server's words, above the others' rows)
        s.unread === null ? null : h.p.attrs({ role: "status", "data-part": "unread" }).class("stale").children(s.unread)),
      h.p.class("notserved").children(s.notServed),
      // (ticket 415: the column field, the bulk bar and the note above the table, so the rows fill the card below
      //  them and a scroll never hides them; the next page's cue ends the rows)
      h.form.attrs({ "aria-label": L.addColumn }).class("colform").on("submit", ({ fields }) => ActorListMessage.AddedColumn({ path: fields.path ?? "" })).children(
        h.input.ref(ColumnField).attrs({ "aria-label": L.columnField, name: "path", autocomplete: "off", placeholder: L.columnExample })
          .on("keydown", ({ key }) => key === "Escape" ? WebListMessage.LeftColumn() : undefined),
        h.button.attr("type", "submit").class("btn", "sm").children(L.addColumn)),
      s.bulk === null ? null : h.div.attrs({ role: "toolbar", "aria-label": s.bulk.count }).class("bulk").children(
        h.span.class("n").children(s.bulk.count),
        ...s.bulk.actions.map((a) => btn(ActorListMessage.RequestedWrite({ action: a.action })).key(a.action).class("btn", "sm").children(a.label)),
        h.span.class("all").children(s.bulk.all),
        btn(ActorListMessage.ClearedMarks()).class("btn", "sm", "quiet").children(s.bulk.clear)),
      s.note === null ? null : h.p.attrs({ role: "status" }).class("listnote").children(s.note),
      s.held !== null ? h.div.class("placeholder").children(h.p.children(s.held.text), btn(ActorListMessage.AcceptedCost()).class("btn", "primary").children(s.held.accept))
        : s.placeholder === null ? grid : h.p.attr("role", "status").class("placeholder").children(s.placeholder),
      s.more === null ? null : h.div.class("more").children(h.p.class("count").children(s.more.note), btn(ActorListMessage.RequestedMore()).class("btn", "sm").children(s.more.label))
    )
  }
})

/** Overview (C4): its cards, each from its own source, each saying alone what it lacks. */
export const WebOverview = Html.component(OverviewLogic).make({
  subscriptions: ({ props, model }) => [props.active && model.restart.state !== "confirm" && HtmlSubscription.shortcuts(keyTable(overviewKeys, webKeys))],
  view: (h, model) => {
    const types = h.props.types
    const counts = h.queries.counts
    const s = overviewScreen({
      model, props: { connection: h.props.connection, url: h.props.url, types },
      counts: counts._tag === "Success" ? counts.value : counts._tag === "Failure" ? "failed" : "loading",
      failure: counts._tag === "Failure" ? String(counts.cause) : undefined
    })
    const card = (c: { readonly id: string; readonly title: string; readonly note: string | null; readonly tone: string | null }, ...body: ReadonlyArray<unknown>) =>
      h.section.key(c.id).attr("data-card", c.id).attr("aria-label", c.title).class("card").children(
        h.h3.children(c.title),
        c.note === null ? null : h.p.attr("role", "status").class("cardnote", c.tone !== null && `t-${c.tone}`).children(c.note),
        ...(body as Array<never>))
    return h.section.attrs({ "aria-label": copy.screens.overview }).class("overview").children(
      h.h2.class("headline").children(s.headline),
      s.empty === null ? null : h.p.attr("role", "status").class("placeholder").children(h.code(s.empty)),
      h.div.class("cards").children(
        card(s.types, s.types.rows.length === 0 ? null : h.table.attrs({ "aria-label": s.types.title }).class("grid").children(
          h.tbody(s.types.rows.map((r) => h.tr.key(r.type).attr("data-type", r.type).children(
            h.td(link(h, linkOf({ connection: h.props.connection, screen: Screen.ActorsOfType({ type: r.type }) }), OverviewMessage.RequestedType({ type: r.type })).children(r.type)),
            h.td.class("num").children(r.count)))))),
        card(s.status),
        card(s.checks),
        card(s.defects, s.defects.rows.length === 0 ? null : h.table.attr("aria-rowcount", String(s.defects.rows.length)).attrs({ role: "grid", "aria-label": s.defects.title }).class("grid").children(
          h.thead(h.tr(s.defects.columns.map((c) => h.th.attr("scope", "col").children(c)))),
          h.tbody(s.defects.rows.map((r, i) => h.tr.key(`${i}`).attrs({ "data-row": `${r.actor} ${r.key}`, "aria-selected": r.selected ? "true" : "false" })
            .on("click", OverviewMessage.MovedCursor({ by: i - model.cursor }))
            .children(h.td(r.time), h.td(r.actor), h.td.class("id").children(r.key), h.td(r.method), h.td(r.end)))))),
        card(s.version),
        s.restart === null ? null : card(s.restart,
          h.p.class("command").children(h.code(s.restart.command)),
          s.restart.state === "confirm"
            ? h.div.class("actions").children(
              button(h, OverviewMessage.ConfirmedRestart()).attr("autofocus", "").class("primary").children(s.restart.buttons.confirm),
              button(h, OverviewMessage.CancelledRestart()).children(s.restart.buttons.cancel))
            : h.div.class("actions").children(
              button(h, OverviewMessage.RequestedRestart()).attrs(s.restart.state === "running" ? { disabled: "" } : {}).children(s.restart.buttons.offer)))
      )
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

/**
 * The actor detail (guide §4; ticket 202): the core's `actorScreenOf` drawn. The Golem ask in place of everything
 * until the agent is opened; else the header (status chip with its "as inspected" mark, the id with its copy button,
 * the facts, the verbs and More, folding below 1200 px), the band that names its trouble, the guide's tabs and the
 * tab shown.
 */
export const WebActorDetail = Html.component(ActorDetailLogic).make({
  subscriptions: ({ props, model }) => [
    props.active && HtmlSubscription.shortcuts(keyTable(model.gate === "ask" ? askKeys : tabOf(model) === "state" ? [...actorKeys, ...stateKeys]
      // (tickets 206, 497: a key the tab binds itself is the tab's, as Invocations' `x`)
      : actorKeys.filter((r) => !tabOwns(tabOf(model), r.key)), webKeys))
  ],
  view: (h, model) => {
    const s = actorScreenOf({ ...h.props, px: h.props.foldPx ?? h.props.width * 8 }, model, h.queries.detail, Date.now())
    const reading = s.ask === null && s.placeholder === copy.detail.loading
    const section = h.section.attrs({ "aria-label": s.title, ...(reading ? { "aria-busy": "true" } : {}) }).class("actor")
    if (s.ask !== null) {
      const K = s.ask
      return section.children(h.div.attrs({ role: "dialog", "aria-label": K.head }).class("ask").children(
        h.p.class("eyebrow").children(K.eyebrow),
        h.h2.class("title").children(K.head),
        h.p.children(K.text),
        h.p.class("muted").children(K.why),
        h.p.children(h.code.class("command").children(K.command)),
        h.div.class("acts").children(
          h.button.attrs({ type: "button" }).class("btn", "primary").on("click", ActorDetailMessage.AcceptedOpen()).children(K.open, " ", h.kbd(K.openKey)),
          h.button.attrs({ type: "button" }).class("btn").on("click", ActorDetailMessage.DeclinedOpen()).children(K.back, " ", h.kbd(K.backKey)))))
    }
    const facts = s.fold ? s.facts.filter((f) => !f.folds) : s.facts
    const folded = s.fold ? s.facts.filter((f) => f.folds) : []
    const isCancel = (a: (typeof s.actions)[number]) => a.action === "cancel"
    const verb = (a: (typeof s.actions)[number]) =>
      h.button.key(a.action).attrs({ type: "button", "data-action": a.action }).class("btn", "sm", isCancel(a) && "danger")
        .on("click", ActorDetailMessage.RequestedWrite({ action: a.action })).children(a.label, a.key === null ? null : " ", a.key === null ? null : h.kbd(a.key))
    const body = s.body
    return section.children(
      h.div.class("detail-head").children(
        h.div.class("ad-title").children(
          // (the status, the title and its copy icon on one line, the key giving way: ticket 458)
          h.div.class("ad-name").children(
            s.status === null ? null : h.span.attrs({ "data-status": s.status.status }).class("chip", "detail-status", `s-${s.status.status}`).children(
              s.status.text, s.status.asInspected === null ? null : h.span.class("inspected").children(` · ${s.status.asInspected}`)),
            // (the type's name in the display face, the key, an identifier, in mono)
            h.h2.attr("title", s.title).class("title").children(h.span.class("type").children(h.props.type), " ", h.span.class("id").children(h.props.key)),
            h.button.attrs({ type: "button", "aria-label": s.copyLabel, title: s.copyLabel, "data-copy": s.id }).class("icon-btn").on("click", ActorDetailMessage.RequestedCopy()).children("⧉")),
          h.div.class("ad-acts").children(
            ...(s.fold ? [] : s.actions.map(verb)),
            h.details.class("morewrap").children(
              h.summary.class("btn", "sm", "quiet").children(s.more.label, folded.length === 0 ? null : ` ⋯ ${folded.length}`),
              h.div.attrs({ role: "menu" }).class("menu").children(
                ...(s.fold ? s.actions.map(verb) : []),
                ...folded.map((f) => h.p.key(f.id).class("fact").children(`${f.label} ${f.value}`)),
                ...s.more.items.map((m) => h.button.key(m.id).attrs({ type: "button", role: "menuitem", ...(m.off === null ? {} : { disabled: "", title: m.off }) })
                  .on("click", ActorDetailMessage.RequestedCopy()).children(m.label, m.key === null ? null : h.kbd(m.key))))))),
        h.dl.class("ad-meta").children(...facts.map((f) => h.div.key(f.id).attr("data-fact", f.id).class("m").children(
          h.dt.class("l").children(f.label), h.dd.class("v").children(f.value, f.note === null ? null : h.span.class("muted").children(` · ${f.note}`))))),
        s.inspectedNote === null ? null : h.p.class("caption", "inspected-note").children(s.inspectedNote),
        s.band === null ? null : h.div.attrs({ role: "status", "data-trouble": s.band.kind }).class("band", `t-${s.band.tone}`).children(s.band.text),
        s.note === null ? null : h.p.attr("role", "status").class("note").children(s.note)),
      // (the notes the project file pins on this actor and its type: C3, web-51)
      ...noteLines(h.queries.notes, h.props.type, h.props.key).map((n, i) =>
        h.aside.key(`note${i}`).attrs({ "aria-label": n.label, title: n.kept }).class("note-pin").children(
          h.span.class("label").children(n.label), h.span.class("text").children(n.text),
          n.meta === "" ? null : h.span.class("meta").children(n.meta))),
      h.div.attrs({ role: "tablist" }).class("tabs").children(s.tabs.map((t) =>
        h.button.key(t.tab).attrs({ role: "tab", "aria-selected": t.selected ? "true" : "false", tabindex: t.selected ? "0" : "-1", "data-tab": t.tab })
          .on("click", ActorDetailMessage.SelectedAnyTab({ tab: t.tab })).children(t.label, t.count === null ? null : h.span.class("cnt").children(t.count)))),
      h.div.attr("role", "tabpanel").attr("data-tab", s.tab).children(
        s.placeholder !== null || body === null ? h.p.attr("role", "status").class("placeholder").children(s.placeholder ?? "")
          : body._tag === "State" ? h.div(h.p.class("caption").children(body.caption), h.pre.attr("aria-label", copy.tabs.state).class("state").children(body.lines.join("\n")))
          : body._tag === "Events" ? WebEventTail(h, { key: "tail", props: { scope: { actor: h.props.type, key: h.props.key }, active: h.props.active, rows: h.props.rows, width: h.props.width } })
          : body._tag === "Invocations" ? WebInvocations(h, {
            key: "invocations",
            props: { type: h.props.type, key: h.props.key, active: h.props.active, serving: body.serving, held: body.held, generation: model.generation,
              ...(body.focus === undefined ? {} : { focus: body.focus }), ...(h.props.tells === true ? { tells: true } : {}) },
            onEmit: {
              OpenedTurn: ({ type, key }: { readonly type: string; readonly key: string }) => ActorDetailMessage.OpenedStep({ type, key }),
              Shown: (shown: Shown) => ActorDetailMessage.ShowedInvocations(shown)
            }
          })
          : body._tag === "NotHere" ? h.p.attr("role", "status").class("placeholder").children(body.text)
          // (ticket 207: Modes, Timers, Outbox, Graph and Agent, each its tab of ActorTabsLogic)
          : WebActorTabs(h, {
            key: `tab:${body.tab}`,
            props: { tab: body.tab, type: h.props.type, key: h.props.key, active: h.props.active, detail: body.detail, now: body.now,
              ...(h.props.provider === undefined ? {} : { provider: h.props.provider }), ...(body.focus === undefined ? {} : { focus: body.focus }),
              ...(h.props.tells === true ? { tells: true } : {}) },
            onEmit: {
              OpenedActor: ({ type, key }: { readonly type: string; readonly key: string }) => ActorDetailMessage.OpenedNeighbour({ type, key }),
              RequestedInterrupt: ({ prompts, tools, spend }: { readonly prompts: ReadonlyArray<string>; readonly tools: ReadonlyArray<string>; readonly spend: string }) =>
                ActorDetailMessage.RequestedInterruptPrompt({ prompts, tools, spend }),
              Shown: (shown: Shown) => ActorDetailMessage.ShowedInvocations(shown)
            }
          }))
    )
  }
})

export const WebCompare = Html.component(CompareLogic).make({
  subscriptions: ({ props }) => [props.active && HtmlSubscription.shortcuts(keyTable(compareKeys, webKeys))],
  view: (h, model) => {
    const s = compareScreen(h.props, model, h.queries.a, h.queries.b)
    return h.section.attrs({ "aria-label": s.title }).class("compare").children(
      h.div.class("detail-head").children(h.h2.attr("title", s.title).class("title").children(h.span.class("type").children(h.props.type), " ", h.span.class("id").children(`${h.props.key} · ${h.props.other}`)),
        s.differ === null ? null : h.span.class("fact").children(s.differ)),
      h.p.class("caption").children(s.caption),
      s.placeholder !== null ? h.p.attr("role", "status").class("placeholder").children(s.placeholder)
        : h.table.attrs({ "aria-label": s.title }).class("grid", "cmpgrid").children(
          h.thead(h.tr(s.heads!.map((c, i) => h.th.key(`${i}`).attr("scope", "col").children(c)))),
          h.tbody(s.rows.map((r) => h.tr.key(r.path).attr("data-path", r.path).class(r.differs && "differs").children(
            h.td.children(r.mark), h.td.attr("title", r.path).children(r.path), h.td.attr("title", r.a).children(r.a), h.td.attr("title", r.b).children(r.b))))))
  }
})

/** The palette's field: `:` opens the palette and focuses it (a field added after load does not take `autofocus`). */
const PaletteField = Html.ref("PaletteField", "input")
const WebMessage = UiSchema.TaggedEnum({ PressedPalette: {}, FocusedPalette: {}, Ticked: { now: Schema.Number } })

/** A row of the page's tables is this tall, in pixels (the tokens' row height, which `style.ts` sets). */
const ROW_PX = frame.row

/** The Actors list card's room, and the Events table's (ticket 432), in cells of 8px (ticket 422): the window's width less the sidebar, the agent panel
 *  where it takes a column, main's padding (16px a side, `--space-8`) and the card's scrollbar (16px). */
const listRoom = (model: { readonly width: number; readonly sidebar: boolean; readonly agent: boolean }, fold: { readonly narrow: boolean; readonly agentOverlays: boolean }) => {
  const sidebar = !model.sidebar ? 0 : fold.narrow ? frame.sidebarNarrow : frame.sidebar
  const agent = model.agent && !fold.agentOverlays ? frame.agent + 2 * 16 + 1 : 0
  return Math.max(0, Math.floor((model.width * 8 - sidebar - agent - 2 * 16 - 16) / 8))
}

/** The actor detail's fold width (ticket 458): beside the list, the window at which the detail alone would have its
 *  pane's room, the pane being its share of main less the 6px separator; alone, the window's own. So its actions fold
 *  into More by the room they have, not the window's (beside the list at 1440, "More" wrapped under them). */
const detailFoldPx = (model: { readonly width: number; readonly sidebar: boolean; readonly agent: boolean; readonly pane: number },
  fold: { readonly narrow: boolean; readonly agentOverlays: boolean }, split: boolean) => {
  if (!split) return model.width * 8
  const sidebar = !model.sidebar ? 0 : fold.narrow ? frame.sidebarNarrow : frame.sidebar
  const agent = model.agent && !fold.agentOverlays ? frame.agent + 2 * 16 + 1 : 0
  const main = model.width * 8 - sidebar - agent - 2 * 16
  return Math.floor((main - 6) * model.pane) + (model.width * 8 - main)
}

/** The browser's address, as a link (its path and query). */
const here = () => `${location.pathname}${location.search}`

/**
 * The browser's history follows the frame: each change of screen is written as `historyOp` says (a view opened is
 * pushed; Esc, a dialog and the browser's own back and forward replace), keyed by the link, so it runs once a change.
 * The backend's own parameters (`secret`, taken off on the way in) are never written back.
 */
const inBrowser = typeof window !== "undefined" && typeof history !== "undefined"

const historyWrite = (link: string, mode: "push" | "replace") =>
  Subscription.make("history", [link, mode], ([to, frame]) => !inBrowser ? Stream.empty : Stream.fromEffectDrain(Effect.sync(() => {
    const op = historyOp(here(), to, frame)
    if (op === "push") history.pushState(null, "", to)
    else if (op === "replace") history.replaceState(null, "", to)
  })))

/** The browser's back and forward: the frame shows the address's screen. */
const popped = Subscription.make("popstate", !inBrowser ? Stream.empty : Stream.callback<ConsoleMessage>((queue) => Effect.acquireRelease(
  Effect.sync(() => {
    const f = () => { Queue.offerUnsafe(queue, ConsoleMessage.Navigated({ link: here() })) }
    addEventListener("popstate", f)
    return f
  }),
  (f) => Effect.sync(() => removeEventListener("popstate", f)))))

/** Connect switched the tab to `name` (C1): a tab's session is its connection, so the page loads that connection's
 *  actors in its place (the backend holds its token), and Back comes back here. */
const switching = (name: string) =>
  Subscription.make("switch", [name], ([to]) => !inBrowser ? Stream.empty : Stream.fromEffectDrain(Effect.sync(() => {
    location.assign(linkOf({ connection: to, screen: Screen.Actors({}) }))
  })))

/** The clock the live indicator and the last update read, each second. */
const clock = Subscription.make("clock", !inBrowser ? Stream.empty : Stream.tick("1 second").pipe(Stream.map(() => WebMessage.Ticked({ now: Date.now() }))))

/** A link that the frame follows itself (the browser's address written as `historyOp` says); the address is a real
 *  link, so it opens in a new tab as any link does. */
// (Enter on a focused control is the control's: its keydown sends the message and prevents the default, so the
//  document's shortcuts, which skip a prevented event, never also read it as the list's Enter)
const onEnter = (message: unknown) => (e: { readonly key: string }) => e.key === "Enter" ? message as never : undefined
const link = (h: Html.H<any>, href: string, message: unknown) =>
  h.a.attr("href", href).on("click", () => message as never, { preventDefault: true }).on("keydown", onEnter(message), { preventDefault: true })
const button = (h: Html.H<any>, message: unknown) =>
  h.button.attr("type", "button").on("click", () => message as never).on("keydown", onEnter(message), { preventDefault: true })

export const WebConsole = Html.component(ConsoleLogic, {
  message: WebMessage
}).make({
  update: {
    PressedPalette: ($) => $.set(reduce($.model, ConsoleMessage.OpenedPalette())).run(HtmlCommand.focus(PaletteField, () => WebMessage.FocusedPalette())),
    FocusedPalette: ($) => $.model,
    Ticked: ($, { now }) => reduce($.model, ConsoleMessage.Ticked({ now }))
  },
  subscriptions: ({ model }) => {
    const screen = top(model)
    const list = screen._tag === "Actors" || screen._tag === "ActorsOfType"
    return [
      HtmlSubscription.shortcuts([
        ...keyTable(frameKeys.filter((k) => k.key !== ":" && k.key !== "ctrlK"), webKeys),
        { key: webKeys[":"]!.key, message: WebMessage.PressedPalette() },
        { key: webKeys.ctrlK!.key, ctrl: true, whileTyping: true, message: WebMessage.PressedPalette() },
        ...(model.palette === null ? keyTable(chromeKeys, webKeys) : []),
        ...(model.palette === null && list ? keyTable(pauseKeys, webKeys) : [])
      ]),
      HtmlSubscription.onWindow("resize", ({ width, height }) => ConsoleMessage.Resized({ width: Math.floor(width / 8), height: Math.floor(height / ROW_PX) })),
      popped,
      clock,
      historyWrite(linkOf({ connection: model.connection, screen }), model.history),
      model.switchTo !== null && switching(model.switchTo)
    ]
  },
  view: (h, model) => {
    const screen = top(model)
    const floor = model.stack[0]!
    const listed = floor._tag === "ActorsOfType" ? floor.type : undefined
    const info = (h.props.connection ?? { name: model.connection, url: "", types: [], production: false }) as ConnectionInfo
    const others = (h.props.connections ?? []).filter((c) => c.name !== model.connection)
    const fold = foldOf(model.width)
    const live = liveOf({ paused: model.paused, connection: h.reads.connection, now: model.now })
    const user = userMenuOf(info.identity, model.connection)
    const writes = info.writes !== false
    const liveClass = `s-${live.state === "paused" ? "tailPaused" : live.state}`
    const chipOfConn = connectionChipOf(info)
    const agent = agentPanelOf()
    const bar = statusBarOf({ connection: model.connection, state: h.reads.connection, writes, jobs: model.jobs, live })
    const rows = Math.max(5, model.height - 8)
    const onOpen = { Opened: ({ type, key }: { readonly type: string; readonly key: string }) => ConsoleMessage.OpenedActor({ type, key }) }
    const onList = {
      ...onOpen,
      Compared: ({ type, key, other }: { readonly type: string; readonly key: string; readonly other: string }) => ConsoleMessage.Compared({ type, key, other }),
      ChangedView: ({ view }: { readonly view?: ListView | undefined }) => ConsoleMessage.ChangedListView(view === undefined ? {} : { view }),
      RequestedWrite: ({ action, actors }: { readonly action: WriteAction; readonly actors: ReadonlyArray<ActorId> }) => ConsoleMessage.RequestedWrite({ action, n: actors.length, actors })
    }
    const onPause = { Paused: ({ paused }: { readonly paused: boolean }) => ConsoleMessage.ChangedPause({ paused }) }
    // (ticket 475: each list tells the frame what it shows, by its mount key, and the key hints follow)
    const told = (key: string) => ({ Shown: ({ _tag: _, ...shown }: Shown & { readonly _tag?: string }) => ConsoleMessage.Showed({ key, ...shown }) })
    const to = (s: Screen) => linkOf({ connection: model.connection, screen: s })
    const F = copy.web.frame

    // (the breadcrumb: each part but the last a link, to the list it names)
    // (an actor's breadcrumb ends with the tab it shows, guide §4)
    const parts = crumbsOf(model, screen._tag === "Actor" && screen.compare === undefined ? copy.tabs[tabOfScreen(screen)] : undefined)
    const partLinks: ReadonlyArray<Screen | null> = crumbTargets(screen)
    const crumbs = h.nav.attr("aria-label", F.breadcrumb).class("crumbs").children(
      h.ol(parts.map((p, i) => {
        // (a part naming the screen shown is no link: following it would change nothing)
        const named = partLinks[i] ?? null
        const target = named !== null && JSON.stringify(named) === JSON.stringify(screen) ? null : named
        const last = i === parts.length - 1
        return h.li.key(`${i}`).children(
          last || target === null ? h.span.attrs(last ? { "aria-current": "page" } : {}).children(p)
            : link(h, to(target), target._tag === "Actors" ? ConsoleMessage.RequestedView({ view: "actors" })
              : ConsoleMessage.RequestedView({ view: "actors", type: (target as { readonly type: string }).type })).children(p))
      })))
    const search = button(h, WebMessage.PressedPalette()).class("search").children(F.search, " ", h.kbd(":"))
    const agentButton = button(h, ConsoleMessage.ToggledAgent()).attrs({ "aria-pressed": model.agent ? "true" : "false" }).class("agent-btn").children(agent.button, " ", h.kbd("a"))
    const userMenu = h.div.class("menuwrap").children(
      button(h, ConsoleMessage.ToggledMenu({ menu: "user" })).attrs({ "aria-label": F.userMenu(user.label), "aria-expanded": model.menu === "user" ? "true" : "false", title: F.userMenu(user.label) })
        .class("avatar").children(h.span.attr("aria-hidden", "true").children(user.initials)),
      model.menu === "user" ? h.div.attrs({ role: "dialog", "aria-label": F.userMenuLabel }).class("menu").children(user.lines.map((l, i) => h.p.key(`${i}`).children(l))) : null)

    const sidebar = sidebarOf({
      types: info.types,
      counts: countsOf(h.queries.counts),
      jobs: model.jobs,
      current: screen._tag === "Actors" ? { view: "actors" } : screen._tag === "ActorsOfType" ? { view: "actors", type: screen.type }
        : screen._tag === "Actor" ? { view: "actor", type: screen.type } : screen._tag === "Overview" ? { view: "overview" }
        : screen._tag === "Connect" ? { view: "connect" } : screen._tag === "Deploys" ? { view: "deploys" } : { view: "events" },
      // (decision 1136: while Events is shown where the provider's listing is costly, the stream reads no counts,
      //  so the sidebar says how old they are)
      countsAge: (() => {
        const c = countsOf(h.queries.counts)
        return screen._tag !== "Events" || countsFollowStream(info.provider ?? "unknown") || typeof c !== "object" || c.countedAt === undefined ? null : model.now - c.countedAt
      })()
    })

    const split = screen._tag === "Actor" && layoutOf({ width: model.width, full: model.full }) === "split"
    // (ticket 475, decision 1230: only the keys that can happen on the screen as it is; Connect always lists the New
    //  connection row beside the connections, so each of its keys can)
    const keys = screen._tag === "Actor"
      // (ticket 206: on Invocations, the tab's keys for what it shows, then the detail's)
      ? (screen.compare !== undefined ? detailHints(true)
        : tabOfScreen(screen) === "invocations" ? invocationHints(shownOf(model, mountKeys.invocations(screen.type, screen.key)), detailHints(true))
        // (ticket 207: each tab tells the frame what it shows on the same mount key)
        : isTab207(tabOfScreen(screen)) ? tabHints(tabOfScreen(screen) as Tab207, shownOf(model, mountKeys.invocations(screen.type, screen.key)), detailHints(true))
        : detailHints(true))
      : screen._tag === "Events" ? offered(copy.keys.tail, shownOf(model, mountKeys.events(model.connection)))
      : screen._tag === "Overview" ? offered(overviewHints, shownOf(model, mountKeys.overview(model.connection)))
      : screen._tag === "Connect" ? copy.keys.connect
      : screen._tag === "Deploys" ? (screen.version === undefined ? offered(deploysHints, shownOf(model, mountKeys.deploys(model.connection, undefined))) : copy.keys.back)
      : offered(copy.keys.list, shownOf(model, mountKeys.list(listed)), ON_LIST)
    const shareClass = `pane-${Math.round(model.pane * 100)}`

    return h.div.class("frame", fold.narrow && "narrow", !model.sidebar && "nosidebar", model.agent && "agent-open").children(
      h.header.class("topbar").children(
        h.strong.class("brand").children(copy.product),
        h.nav.attr("aria-label", F.connections).class("switcher").children(
          h.span.class("conn", info.production && "production").children(
            h.span.class("band").attr("aria-hidden", "true"),
            h.span.class("name").children(chipOfConn.name),
            chipOfConn.production === null ? null : h.span.class("prod").children(chipOfConn.production),
            chipOfConn.lock === null ? null : h.span.class("lock").children(chipOfConn.lock)),
          ...others.map((c) => h.a.key(c.name).attr("href", linkOf({ connection: c.name, screen })).class("other").children(c.name)),
          // (Connect: every connection, their maps, and a new one; `:connect` too)
          screen._tag === "Connect" ? null
            : link(h, to(Screen.Connect()), ConsoleMessage.RequestedView({ view: "connect" })).attr("data-entry", "connect").class("other", "to-connect").children(copy.screens.connect)),
        // (ticket 560: the mark and word whole, what follows cut to the room left, the whole status in the title; after
        //  an events stream was heard again, the title says in full what the chip's `not shown` means: ticket 559)
        (() => {
          const c = connectionChipWordOf(h.reads.connection)
          return h.span.attrs({ title: c.title }).class("connection", `s-${h.reads.connection.state}`).children(
            h.span.attr("data-part", "word").class("word").children(c.word),
            c.why === null ? null : h.span.attr("data-part", "why").class("why").children(c.why))
        })(),
        fold.narrow ? null : crumbs,
        h.span.class("grow"),
        fold.narrow ? null : search,
        h.span.attrs({ role: "status", title: live.updated }).class("live", liveClass).children(live.word),
        fold.narrow ? null : agentButton,
        fold.narrow ? h.div.class("menuwrap").children(
          button(h, ConsoleMessage.ToggledMenu({ menu: "more" })).attrs({ "aria-label": F.more, "aria-expanded": model.menu === "more" ? "true" : "false" })
            .class("more").children("⋯"),
          model.menu === "more" ? h.div.attrs({ role: "dialog", "aria-label": F.more }).class("menu").children(crumbs, search, agentButton) : null) : null,
        userMenu
      ),
      h.div.class("body").children(
        model.sidebar
          ? h.aside.attrs({ "aria-label": F.sidebar, ...(countsOf(h.queries.counts) === "loading" ? { "aria-busy": "true" } : {}) }).class("sidebar").children(
            h.nav(h.ul(sidebar.map((e) => entry(h, e, to)))),
            // (the connection's saved views, each a link to its list: C7)
            h.nav.attr("aria-label", copy.web.views.section).class("views").children(
              h.p.class("navlabel").children(copy.web.views.section),
              h.ul(viewsOn(model.views ?? [], model.connection).map((v) => {
                const link = viewLink(v)
                const current = JSON.stringify(v.screen) === JSON.stringify(screen)
                return h.li.key(v.name).attr("data-view", v.name).children(current
                  ? h.span.attr("aria-current", "page").class("nav", "on").children(h.span.class("label").children(v.name))
                  : h.a.attr("href", link).class("nav").on("click", () => ConsoleMessage.OpenedLink({ link }) as never, { preventDefault: true })
                    .on("keydown", onEnter(ConsoleMessage.OpenedLink({ link })), { preventDefault: true }).children(h.span.class("label").children(v.name)))
              }))))
          : null,
        h.main.class(split && "split", split && shareClass).children(
          // (the list stays mounted under what it opened, so Back finds its cursor where it was; beside the detail
          //  when split, hidden under it at full width)
          // (the list of every type stays mounted whichever list is the floor, so coming back to it finds its cursor)
          ...[undefined, ...(listed === undefined ? [] : [listed])].map((type) => {
            const floorShown = type === listed && screen._tag !== "Events" && screen._tag !== "Connect" && screen._tag !== "Deploys" && !(screen._tag === "Actor" && !split)
            // (the floor's view goes to the list that is the floor: its address names it)
            const view = type === listed ? listViewOf(floor) : undefined
            return WebActorList(h, {
              key: mountKeys.list(type),
              props: {
                active: floorShown && screen._tag !== "Actor" && model.palette === null && !model.paused,
                // (ticket 415: a window of the viewport's whole height in rows, at least the rows that fit below the
                //  list's bars, so they fill the card down to the status bar; those past the fold scroll in it)
                // (ticket 422: `width` the list card's room in cells of 8px, which its columns are fitted to; beside the
                //  detail it keeps its compact columns and the sort, decision 1016)
                shown: floorShown, rows: Math.max(5, model.height), width: listRoom(model, fold), beside: split, ...(type === undefined ? {} : { type }),
                ...(view === undefined ? {} : { view }), ...(info.provider === undefined ? {} : { provider: info.provider }),
                connection: model.connection, types: info.types, ...(inBrowser ? { origin: location.origin } : {}), tells: true
              },
              onEmit: { ...onList, ...told(mountKeys.list(type)) }
            })
          }),
          split ? h.div.attrs({ role: "separator", "aria-orientation": "vertical", "aria-label": F.paneSeparator, tabindex: "0",
            "aria-valuemin": String(PANE.min * 100), "aria-valuemax": String(PANE.max * 100), "aria-valuenow": String(Math.round(model.pane * 100)) })
            .class("sep")
            .on("keydown", ({ key }) => key === "ArrowLeft" ? ConsoleMessage.ResizedPane({ by: PANE.step }) : key === "ArrowRight" ? ConsoleMessage.ResizedPane({ by: -PANE.step }) : undefined, { preventDefault: true })
            : null,
          screen._tag === "Actor" && screen.compare !== undefined
            ? h.div.class("pane").children(WebCompare(h, {
              key: `compare:${screen.type}:${screen.key}:${screen.compare}`, props: { type: screen.type, key: screen.key, other: screen.compare, active: model.palette === null, rows }
            }))
            : screen._tag === "Actor"
            ? h.div.class("pane").children(WebActorDetail(h, {
              key: `actor:${screen.type}:${screen.key}`,
              props: {
                type: screen.type, key: screen.key, ...(screen.tab === undefined ? {} : { tab: screen.tab }), ...(screen.at === undefined ? {} : { at: screen.at }),
                active: model.palette === null, rows, width: model.width, foldPx: detailFoldPx(model, fold, split), opensAtTrouble: true, url: info.url, tells: true,
                ...(info.provider === undefined ? {} : { provider: info.provider })
              },
              onEmit: {
                ChangedTab: ({ tab }: { readonly tab: AnyTab }) => ConsoleMessage.ChangedTab({ tab }),
                RequestedWrite: ({ action }: { readonly action: DetailAction }) => ConsoleMessage.RequestedWrite({ action, n: 1, actors: [{ type: screen.type, key: screen.key }] }),
                Declined: () => ConsoleMessage.RequestedBack(),
                // (ticket 206: a step's receiving actor on its History; what the Invocations tab shows, for the hints)
                OpenedTurn: ({ type, key }: { readonly type: string; readonly key: string }) => ConsoleMessage.OpenedTurn({ type, key }),
                // (ticket 207: a Graph neighbour opened; the Agent tab's Interrupt dialog)
                OpenedActor: ({ type, key }: { readonly type: string; readonly key: string }) => ConsoleMessage.OpenedActor({ type, key }),
                RequestedInterrupt: ({ prompts, tools, spend }: { readonly prompts: ReadonlyArray<string>; readonly tools: ReadonlyArray<string>; readonly spend: string }) =>
                  ConsoleMessage.RequestedInterruptPrompt({ type: screen.type, key: screen.key, prompts, tools, spend }),
                ...told(mountKeys.invocations(screen.type, screen.key))
              }
            }))
            : null,
          screen._tag === "Overview"
            ? WebOverview(h, { key: mountKeys.overview(model.connection), props: { connection: model.connection, url: info.url, types: info.types, active: model.palette === null, rows, width: model.width, tells: true },
              // (the web binds no write key on a recent defect: RequestedWrite is the terminal's, ticket 344)
              onEmit: { ...onOpen, OpenedType: ({ type }: { readonly type: string }) => ConsoleMessage.RequestedView({ view: "actors", type }), RequestedWrite: () => undefined, ...told(mountKeys.overview(model.connection)) } })
            : null,
          screen._tag === "Events"
            // (ticket 221: the Events screen; the detail's Events tab keeps the tail alone, WebEventTail)
            ? WebEvents(h, { key: mountKeys.events(model.connection), props: { provider: info.provider ?? "unknown", types: info.types, live: true, active: model.palette === null, rows, width: listRoom(model, fold), tells: true },
              onEmit: { ...onOpen, ...onPause, ...told(mountKeys.events(model.connection)) } })
            : null,
          screen._tag === "Connect"
            ? WebConnect(h, {
              key: "connect", props: { current: model.connection, active: model.palette === null, rows, width: model.width },
              onEmit: { Switched: ({ name }: { readonly name: string }) => ConsoleMessage.SwitchedConnection({ name }) }
            })
            : null,
          screen._tag === "Deploys"
            // (ticket 225: the versions, or one's detail; it writes nothing)
            ? WebDeploys(h, {
              key: mountKeys.deploys(model.connection, screen.version),
              props: { connection: model.connection, url: info.url, ...(info.provider === undefined ? {} : { provider: info.provider }),
                ...(screen.version === undefined ? {} : { version: screen.version }), active: model.palette === null, width: listRoom(model, fold), tells: true },
              onEmit: { OpenedVersion: ({ version }: { readonly version: string }) => ConsoleMessage.OpenedVersion({ version }), ...told(mountKeys.deploys(model.connection, screen.version)) }
            })
            : null
        ),
        model.agent
          ? h.aside.attrs({ "aria-label": agent.title }).class("agentpanel", fold.agentOverlays && "overlay").children(
            h.h2.children(agent.title), h.p.attr("role", "status").class("placeholder").children(agent.note))
          : null
      ),
      h.footer.class("statusbar").children(
        model.palette === null
          ? h.div.class("sb").children(
            h.span.class("sb-conn").children(bar.connection),
            bar.job === null ? null : h.span.class("job", `t-${bar.job.tone}`).children(bar.job.text, bar.job.cont === null ? "" : ` · ${bar.job.cont}`),
            // (ticket 589: its age ticks by itself each second, so it is a timer, the live region it is; a timer is not announced)
            h.span.attr("role", "timer").class("updated", bar.stale && "t-gold").children(bar.updated),
            model.note === null ? null : h.p.attr("title", model.note).class("note").children(model.note),
            h.ul.attrs({ "aria-label": F.keyHints }).class("keys", "hints").children(
              keys.map(([k, label]) => {
                // (decision 1230: a key that cannot act yet, with its reason: Invocations' `x` until #247)
                const tab = screen._tag === "Actor" ? tabOfScreen(screen) : undefined
                const off = tab === undefined ? undefined : isTab207(tab) ? TAB_OFF_HINTS[tab][k] : tab === "invocations" ? OFF_HINTS[k] : undefined
                return off === undefined ? h.li.key(k).class("kh").children(h.kbd(k), label)
                  : h.li.key(k).attrs({ "aria-disabled": "true", title: off.why, "data-off": k }).class("kh", "off").children(h.kbd(k), label, h.span.class("why").children(` ${off.short}`))
              })),
            h.span.class("kq").children(bar.more))
          : h.form.on("submit", ConsoleMessage.SubmittedPalette()).children(
            h.label(copy.palette.prompt,
              h.input.ref(PaletteField).attrs({ "aria-label": F.paletteField }).value(model.palette)
                .on("input", ({ value }) => ConsoleMessage.ChangedPalette({ text: value }))))
      ),
      // (ticket 208: the open write's dialog, in the dialog frame; its view's age from when Shem last answered)
      model.dialog === null ? null : WebDialogFrame(h, {
        key: `dialog:${JSON.stringify(model.dialog.write)}`,
        props: { connection: info, write: model.dialog.write, readAt: h.reads.connection.at ?? null, now: model.now, ...(model.dialog.names === undefined ? {} : { names: model.dialog.names }) },
        onEmit: {
          Closed: () => ConsoleMessage.RequestedBack(),
          OpenedTurn: ({ type, key, turn }: { readonly type: string; readonly key: string; readonly turn: number }) => ConsoleMessage.OpenedTurn({ type, key, turn })
        }
      }),
      // (ticket 461: Invoke on existing actors, from Shem's method list, in the frame's shell)
      model.invoke === undefined || model.invoke === null ? null : WebInvoke(h, {
        key: `invoke:${model.invoke.type}:${model.invoke.keys.join(",")}`,
        props: { connection: info, target: model.invoke, readAt: h.reads.connection.at ?? null, now: model.now },
        onEmit: { Closed: () => ConsoleMessage.ClosedInvoke({}), Unserved: ({ note }: { readonly note: string }) => ConsoleMessage.ClosedInvoke({ note }) }
      })
    )
  }
})

/** A sidebar entry: a link to its screen, or, for one not served here, its label and its mark, not a link. */
const entry = (h: Html.H<any>, e: SidebarEntry, to: (s: Screen) => string) => {
  const body = [h.span.class("label").children(e.label), e.badge === null ? null : h.span.class("count", e.tone !== null && `t-${e.tone}`).children(e.badge)]
  // (a linked entry's note, the counts' age (decision 1136), is said beneath its label)
  const note = e.target !== null && e.note !== null ? h.span.class("age").children(e.note) : null
  if (note !== null) body.push(note)
  if (e.target === null)
    return h.li.key(e.id).attr("data-entry", e.id).children(h.span.attrs({ "aria-disabled": "true", title: e.note ?? "" }).class("nav", "off").children(...body))
  const screen: Screen = e.target.view === "overview" ? Screen.Overview() : e.target.view === "events" ? Screen.Events() : e.target.view === "deploys" ? Screen.Deploys({})
    : e.target.type === undefined ? Screen.Actors({}) : Screen.ActorsOfType({ type: e.target.type })
  const message = e.target.view === "overview" ? ConsoleMessage.RequestedView({ view: "overview" }) : e.target.view === "events" ? ConsoleMessage.RequestedView({ view: "events" })
    : e.target.view === "deploys" ? ConsoleMessage.RequestedView({ view: "deploys" })
    : e.target.type === undefined ? ConsoleMessage.RequestedView({ view: "actors" }) : ConsoleMessage.RequestedView({ view: "actors", type: e.target.type })
  // (the entry of the screen shown is marked, and no link: following it would change nothing)
  if (e.current) return h.li.key(e.id).attr("data-entry", e.id).class(e.sub && "sub").children(h.span.attr("aria-current", "page").class("nav", "on").children(...body))
  return h.li.key(e.id).attr("data-entry", e.id).class(e.sub && "sub").children(link(h, to(screen), message).class("nav").children(...body))
}

/** What each breadcrumb part links to: the connection's and Actors' parts to the list, a type to its list. */
const crumbTargets = (screen: Screen): ReadonlyArray<Screen | null> => {
  const all = Screen.Actors({})
  switch (screen._tag) {
    case "Actors": return [all, null]
    case "ActorsOfType": return [all, all, null]
    case "Actor": return [all, Screen.ActorsOfType({ type: screen.type }), null, null]
    case "Events": return [all, null]
    case "Connect": return [all, null]
    case "Overview": return [all, null]
    case "Deploys": return screen.version === undefined ? [all, null] : [all, Screen.Deploys({}), null]
  }
}

/** The counts Query's result as the sidebar reads it. */
const countsOf = (result: any) =>
  result === undefined || result._tag === "Initial" ? "loading" as const : result._tag === "Failure" ? "failed" as const : result.value
