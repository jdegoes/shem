/**
 * The web host's views (`effect/ui/html`): each core Logic finished with `Html.component(logic).make({ view })`.
 * Everything shown comes from the core's screens and copy; these place it in the page and add the browser's keys.
 * The look is the tokens' stylesheet (`style.ts`); a view adds only its class names, a status's as `s-<status>`.
 */
import { Effect, Queue, Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import { ActorDetailLogic, ActorDetailMessage } from "../core/actor-detail.ts"
import { ActorListLogic } from "../core/actor-list.ts"
import { ConsoleLogic, ConsoleMessage, crumbsOf, reduce, Screen, screenLabelOf, top } from "../core/console.ts"
import type { ConnectionInfo } from "../core/domain.ts"
import { agentPanelOf, connectionChipOf, foldOf, layoutOf, liveOf, PANE, type SidebarEntry, sidebarOf, statusBarOf, userMenuOf } from "../core/frame.ts"
import { historyOp, linkOf } from "../core/routes.ts"
import { copy } from "../core/copy.ts"
import { EventTailLogic } from "../core/event-tail.ts"
import { chromeKeys, detailKeys, frameKeys, type HostKeys, keyTable, listKeys, pauseKeys, stateKeys, tailKeys } from "../core/keys.ts"
import { frame } from "../core/tokens.ts"
import { connectionWord, detailScreen, listScreen, type Table, tailScreen } from "../core/screens.ts"

/** The browser's names for the core's keys (`KeyboardEvent.key`). */
export const webKeys: HostKeys = {
  down: { key: "ArrowDown" }, up: { key: "ArrowUp" }, j: { key: "j" }, k: { key: "k" }, g: { key: "g" }, G: { key: "G" },
  enter: { key: "Enter" }, escape: { key: "Escape" }, "1": { key: "1" }, "2": { key: "2" }, p: { key: "p" }, n: { key: "n" },
  R: { key: "R" }, ":": { key: ":" }, q: { key: "q" }, tab: { key: "Tab" }, o: { key: "o" }, a: { key: "a" }, sidebar: { key: "\\", ctrl: true },
  space: { key: " " }, h: { key: "h" }, l: { key: "l" }, "]": { key: "]" }, "[": { key: "[" }, y: { key: "y" }, "-": { key: "-" }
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
    const label = screenLabelOf(h.props.type === undefined ? Screen.Actors() : Screen.ActorsOfType({ type: h.props.type }))
    return h.section.attrs({ "aria-label": label, ...((h.props.shown ?? h.props.active) ? {} : { hidden: "" }) }).children(
      h.div.class("bar").children(
        h.p.class("count").children(s.count),
        s.banner === null ? null : h.p.attrs({ role: "status" }).class("banner").children(s.banner, " ", h.kbd("n")),
        s.stale === null ? null : h.p.attrs({ role: "status" }).class("stale").children(s.stale)),
      s.placeholder === null ? table(h, s.table, label) : h.p.attr("role", "status").class("placeholder").children(s.placeholder)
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
        h.h2.attr("title", `${h.props.type} ${h.props.key}`).class("title").children(h.span.class("type").children(h.props.type), " ", h.span.class("id").children(h.props.key)),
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
const WebMessage = UiSchema.TaggedEnum({ PressedPalette: {}, FocusedPalette: {}, Ticked: { now: Schema.Number } })

/** A row of the page's tables is this tall, in pixels (the tokens' row height, which `style.ts` sets). */
const ROW_PX = frame.row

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
        ...keyTable(frameKeys.filter((k) => k.key !== ":"), webKeys),
        { key: webKeys[":"].key, message: WebMessage.PressedPalette() },
        ...(model.palette === null ? keyTable(chromeKeys, webKeys) : []),
        ...(model.palette === null && list ? keyTable(pauseKeys, webKeys) : [])
      ]),
      HtmlSubscription.onWindow("resize", ({ width, height }) => ConsoleMessage.Resized({ width: Math.floor(width / 8), height: Math.floor(height / ROW_PX) })),
      popped,
      clock,
      historyWrite(linkOf({ connection: model.connection, screen }), model.history)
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
    const onPause = { Paused: ({ paused }: { readonly paused: boolean }) => ConsoleMessage.ChangedPause({ paused }) }
    const to = (s: Screen) => linkOf({ connection: model.connection, screen: s })
    const F = copy.web.frame

    // (the breadcrumb: each part but the last a link, to the list it names)
    const parts = crumbsOf(model)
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
        : screen._tag === "Actor" ? { view: "actor", type: screen.type } : { view: "events" }
    }).filter((e) => e.section !== "overview")

    const split = screen._tag === "Actor" && layoutOf({ width: model.width, full: model.full }) === "split"
    const keys = screen._tag === "Actor" ? copy.keys.detail : screen._tag === "Events" ? copy.keys.tail : copy.keys.list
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
          ...others.map((c) => h.a.key(c.name).attr("href", linkOf({ connection: c.name, screen })).class("other").children(c.name))),
        h.span.class("connection", `s-${h.reads.connection.state}`).children(connectionWord(h.reads.connection)),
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
          ? h.aside.attr("aria-label", F.sidebar).class("sidebar").children(h.nav(h.ul(sidebar.map((e) => entry(h, e, to)))))
          : null,
        h.main.class(split && "split", split && shareClass).children(
          // (the list stays mounted under what it opened, so Back finds its cursor where it was; beside the detail
          //  when split, hidden under it at full width)
          // (the list of every type stays mounted whichever list is the floor, so coming back to it finds its cursor)
          ...[undefined, ...(listed === undefined ? [] : [listed])].map((type) => {
            const floorShown = type === listed && screen._tag !== "Events" && !(screen._tag === "Actor" && !split)
            return WebActorList(h, {
              key: type === undefined ? "actors" : `actors:${type}`,
              props: {
                active: floorShown && screen._tag !== "Actor" && model.palette === null && !model.paused,
                shown: floorShown, rows, width: model.width, ...(type === undefined ? {} : { type })
              },
              onEmit: onOpen
            })
          }),
          split ? h.div.attrs({ role: "separator", "aria-orientation": "vertical", "aria-label": F.paneSeparator, tabindex: "0",
            "aria-valuemin": String(PANE.min * 100), "aria-valuemax": String(PANE.max * 100), "aria-valuenow": String(Math.round(model.pane * 100)) })
            .class("sep")
            .on("keydown", ({ key }) => key === "ArrowLeft" ? ConsoleMessage.ResizedPane({ by: PANE.step }) : key === "ArrowRight" ? ConsoleMessage.ResizedPane({ by: -PANE.step }) : undefined, { preventDefault: true })
            : null,
          screen._tag === "Actor"
            ? h.div.class("pane").children(WebActorDetail(h, {
              key: `actor:${screen.type}:${screen.key}`, props: { type: screen.type, key: screen.key, tab: screen.tab, active: model.palette === null, rows, width: model.width },
              onEmit: { ChangedTab: ({ tab }: { readonly tab: "state" | "events" }) => ConsoleMessage.ChangedTab({ tab }) }
            }))
            : null,
          screen._tag === "Events"
            ? WebEventTail(h, { key: "events", props: { scope: {}, active: model.palette === null, rows, width: model.width }, onEmit: { ...onOpen, ...onPause } })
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
            h.span.class("updated", bar.stale && "t-gold").children(bar.updated),
            model.note === null ? null : h.p.attr("title", model.note).class("note").children(model.note),
            h.ul.attrs({ "aria-label": F.keyHints }).class("keys", "hints").children(
              keys.map(([k, label]) => h.li.key(k).class("kh").children(h.kbd(k), label))),
            h.span.class("kq").children(bar.more))
          : h.form.on("submit", ConsoleMessage.SubmittedPalette()).children(
            h.label(copy.palette.prompt,
              h.input.ref(PaletteField).attrs({ "aria-label": F.paletteField }).value(model.palette)
                .on("input", ({ value }) => ConsoleMessage.ChangedPalette({ text: value }))))
      )
    )
  }
})

/** A sidebar entry: a link to its screen, or, for one not served here, its label and its mark, not a link. */
const entry = (h: Html.H<any>, e: SidebarEntry, to: (s: Screen) => string) => {
  const body = [h.span.class("label").children(e.label), e.badge === null ? null : h.span.class("count", e.tone !== null && `t-${e.tone}`).children(e.badge)]
  if (e.target === null)
    return h.li.key(e.id).attr("data-entry", e.id).children(h.span.attrs({ "aria-disabled": "true", title: e.note ?? "" }).class("nav", "off").children(...body))
  const screen: Screen = e.target.view === "events" ? Screen.Events() : e.target.type === undefined ? Screen.Actors() : Screen.ActorsOfType({ type: e.target.type })
  const message = e.target.view === "events" ? ConsoleMessage.RequestedView({ view: "events" })
    : e.target.type === undefined ? ConsoleMessage.RequestedView({ view: "actors" }) : ConsoleMessage.RequestedView({ view: "actors", type: e.target.type })
  // (the entry of the screen shown is marked, and no link: following it would change nothing)
  if (e.current) return h.li.key(e.id).attr("data-entry", e.id).class(e.sub && "sub").children(h.span.attr("aria-current", "page").class("nav", "on").children(...body))
  return h.li.key(e.id).attr("data-entry", e.id).class(e.sub && "sub").children(link(h, to(screen), message).class("nav").children(...body))
}

/** What each breadcrumb part links to: the connection's and Actors' parts to the list, a type to its list. */
const crumbTargets = (screen: Screen): ReadonlyArray<Screen | null> => {
  const all = Screen.Actors()
  switch (screen._tag) {
    case "Actors": return [all, null]
    case "ActorsOfType": return [all, all, null]
    case "Actor": return [all, Screen.ActorsOfType({ type: screen.type }), null, null]
    case "Events": return [all, null]
  }
}

/** The counts Query's result as the sidebar reads it. */
const countsOf = (result: any) =>
  result === undefined || result._tag === "Initial" ? "loading" as const : result._tag === "Failure" ? "failed" as const : result.value
