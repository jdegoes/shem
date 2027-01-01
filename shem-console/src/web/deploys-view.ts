/**
 * The web console's Deploys screen (C20, ticket 225, guide §6): the core's `DeploysLogic` drawn by `deploysScreen`.
 * The page head, then what the connection keeps: "no deployments" (inherent), "not served yet" with the command that
 * lists them (decision 1141), or the versions newest first, fitted to the card (`fitCard`, ticket 441); with a
 * version named, its detail. The rollback note is always beside, a note and never a button: rollback is ticket 428's.
 * Its keys move, open and read again; none writes.
 */
import { Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import { copy } from "../core/copy.ts"
import { DeploysLogic, DeploysMessage, deploysScreen } from "../core/deploys.ts"
import { deploysKeys, keyTable } from "../core/keys.ts"
import { fitCard, hiddenNote } from "../core/screens.ts"
import { cardWidth, cellProbe, headProbe, webKeys } from "./views.ts"

const CursorRow = Html.ref("DeploysCursor", "tr")
const WebDeploysMessage = UiSchema.TaggedEnum({ MovedCursor: {}, Done: {} })

export const WebDeploys = Html.component(DeploysLogic, { message: WebDeploysMessage }).make({
  update: {
    MovedCursor: ($) => $.run(HtmlCommand.scrollIntoView(CursorRow, () => WebDeploysMessage.Done(), { block: "nearest" })),
    Done: ($) => $.model
  },
  subscriptions: ({ props, model }) => [
    // (the list's keys while it is shown; a version's detail has none of its own: Esc is the frame's, back)
    props.active && props.version === undefined && HtmlSubscription.shortcuts(keyTable(deploysKeys, webKeys)),
    props.active && Subscription.make("cursor", model.cursor, () => Stream.make(WebDeploysMessage.MovedCursor()))
  ],
  view: (h, model) => {
    const result = h.queries.deployments
    const s = deploysScreen({
      model,
      props: { connection: h.props.connection, url: h.props.url, provider: h.props.provider, version: h.props.version },
      answer: result._tag === "Success" ? result.value : result._tag === "Failure" ? "failed" : "loading",
      failure: result._tag === "Failure" ? String(result.cause) : undefined
    })
    const T = s.title
    const busy = s.state === "loading" ? { "aria-busy": "true" as const } : {}
    const head = h.div.class("pagehead").children(
      h.div.children(h.h2.class("sec").children(s.detail === null ? T : `${T}: ${s.detail.id}`), h.p.class("dim").children(s.lede)))
    // (the provider's rollback, as a note: never a button, ticket 428)
    const rollback = h.aside.attrs({ role: "note", "aria-label": s.rollback.title }).class("where", "rollback").children(
      h.strong(s.rollback.lead), " ", s.rollback.text)
    const said = s.note === null ? null : h.p.attrs({ role: "status" }).class("placeholder").children(s.note)
    const instead = s.instead === null ? null : h.p.class("command").children(h.code(s.instead))
    if (h.props.version !== undefined) {
      const d = s.detail
      return h.section.attrs({ "aria-label": copy.screens.deploy(h.props.version), ...busy }).class("deploys", "deploy").children(head,
        said, instead,
        s.missing === null ? null : h.p.attrs({ role: "status" }).class("placeholder").children(s.missing),
        d === null ? null : h.dl.class("facts").children(d.facts.flatMap((f) => [
          h.dt.key(`t:${f.head}`).children(f.head),
          h.dd.key(`d:${f.head}`).attrs(f.why === null ? {} : { title: f.why }).class(f.unknown && "t-muted").children(f.value)])),
        rollback)
    }
    const heads = fitCard(s.heads, model.card, h.props.width ?? 120)
    // (ticket 439: a head widened to its header is a new head, so each is found by its id)
    const keep = heads.map((hd) => s.heads.findIndex((x) => x.id === hd.id))
    const hiddenCols = s.rows.length === 0 ? null : hiddenNote(s.heads, heads)
    return h.section.attrs({ "aria-label": T, ...busy }).class("deploys").onMount(cardWidth(DeploysMessage.MeasuredCard)).children(head,
      cellProbe(h, DeploysMessage.MeasuredCard),
      headProbe(h, DeploysMessage.MeasuredCard),
      said, instead,
      hiddenCols === null ? null : h.p.attrs({ role: "note" }).class("hiddencols").children(hiddenCols),
      s.rows.length === 0 ? null : h.table.attrs({ role: "grid", "aria-label": T, "aria-rowcount": String(s.rows.length) }).class("grid").children(
        h.colgroup(heads.map((hd) => h.col.key(hd.id).class(`c-${hd.id}`, `w-${hd.want}`))),
        h.thead(h.tr(heads.map((hd) => h.th.key(hd.id).attr("scope", "col").class(`c-${hd.id}`).children(hd.label)))),
        h.tbody(s.rows.map((r, i) => (r.selected ? h.tr.ref(CursorRow) : h.tr).key(r.id).attrs({
          "data-row": r.id, "aria-rowindex": String(i + 1), "aria-selected": r.selected ? "true" : "false"
        }).class(r.selected && "cursor").on("click", DeploysMessage.MovedCursor({ by: i - model.cursor }))
          .children(keep.map((at, j) => h.td.class(`c-${heads[j]!.id}`).children(r.cells[at]!)))))),
      rollback)
  }
})
