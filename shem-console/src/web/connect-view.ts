/**
 * Connect's web view (ticket 197, guide §1): the core's `ConnectLogic` and its screen (src/core/connect-screen.ts)
 * placed in the page. Two columns: the connections, each a card, and the New connection row; beside them the pane,
 * which is the picked connection's capability map, why it could not connect, an older Shem's warning, or the form.
 * Under the narrow fold (decision 971's 1120 px) the pane goes below the cards. Keys are the core's (`connectKeys`):
 * j and k move, Enter shows a map and then opens it, n opens the form, R asks again; none while a field is typed in.
 */
import { Html, HtmlSubscription } from "effect/ui/html"
import { BAND_COLOURS, type BandColour } from "../core/saved.ts"
import { type CapabilityLine, connectLabels, type ConnectRow, connectScreen, type Pane } from "../core/connect-screen.ts"
import { ConnectLogic, ConnectMessage, type TextField } from "../core/connect.ts"
import { copy } from "../core/copy.ts"
import { connectKeys, keyTable } from "../core/keys.ts"
import { webKeys } from "./keys.ts"

// (Connect's fixed words come from the core's screen module, which both hosts' Connect read)
const C = connectLabels
type H = Html.H<any>

const onEnter = (message: unknown) => (e: { readonly key: string }) => e.key === "Enter" ? message as never : undefined
const button = (h: H, message: unknown) =>
  h.button.attr("type", "button").on("click", () => message as never).on("keydown", onEnter(message), { preventDefault: true })

/** A capability's line: its mark, its label, its value, and what to use instead. */
const capLine = (h: H, l: CapabilityLine, i: number) =>
  h.li.key(`${i}`).attr("data-cap", l.label).class("cap", `t-${l.tone}`).children(
    h.span.attr("aria-hidden", "true").class("g").children(l.tone === "on" ? "✓" : "–"),
    h.span.class("label").children(l.label),
    h.span.class("val").children(l.value, l.instead === null ? null : h.span.class("sub").children(l.instead)))

const caps = (h: H, lines: ReadonlyArray<CapabilityLine>, label: string) =>
  h.ul.attrs({ "aria-label": label }).class("caps").children(lines.map((l, i) => capLine(h, l, i)))

/** A text field of the form: its label, its input, its hint. */
const field = (h: H, name: TextField, label: string, value: string, hint: string | null) =>
  h.label.key(name).class("field").children(
    h.span.class("label").children(label),
    h.input.attrs({ name, "aria-label": label, autocomplete: "off", spellcheck: "false" }).value(value)
      .on("input", ({ value: v }: { readonly value: string }) => ConnectMessage.ChangedField({ field: name, value: v })),
    hint === null ? null : h.span.class("hint").children(hint))

/** A choice among a few: buttons, the one chosen pressed. */
const choice = <A extends string>(h: H, label: string, options: ReadonlyArray<readonly [A, string]>, chosen: A, pick: (a: A) => unknown) =>
  h.div.attrs({ role: "group", "aria-label": label }).class("choice").children(
    h.span.class("label").children(label),
    // (the one chosen is marked current: choosing it again changes nothing)
    ...options.map(([a, text]) => button(h, pick(a)).key(a).attrs({ "aria-pressed": a === chosen ? "true" : "false", ...(a === chosen ? { "aria-current": "true" } : {}) }).class("opt").children(text)))

/** A switch: a button pressed while on, with its hint. */
const toggle = (h: H, label: string, on: boolean, message: unknown, hint: string) =>
  h.div.class("field", "toggle").children(
    button(h, message).attrs({ role: "switch", "aria-checked": on ? "true" : "false", "aria-label": label }).class("switch").children(label),
    h.span.class("hint").children(hint))

const formPane = (h: H, p: Extract<Pane, { _tag: "Form" }>, savedIn: string | null) => {
  const F = C.form
  const memory = p.form.kind === "memory"
  return h.section.attrs({ "aria-label": F.title }).class("card", "pane-form").children(
    h.h2.children(F.title),
    choice(h, F.kind, [["url", F.kinds.url], ["local", F.kinds.local], ["memory", F.kinds.memory]] as const, p.form.kind, (kind) => ConnectMessage.PickedKind({ kind })),
    memory ? field(h, "module", F.module, p.form.module, F.moduleHint) : field(h, "url", F.url, p.form.url, null),
    memory ? null : field(h, "types", F.types, p.form.types, F.typesHint),
    memory ? null : field(h, "tokenEnv", F.tokenEnv, p.form.tokenEnv, F.tokenHint),
    field(h, "name", F.name, p.form.name, F.nameHint(p.defaultName)),
    choice(h, F.colour, BAND_COLOURS.map((c) => [c, F.colours[c]] as const), p.form.colour, (colour: BandColour) => ConnectMessage.PickedColour({ colour })),
    toggle(h, F.writes, p.form.writes, ConnectMessage.ToggledWrites(), F.writesHint),
    memory ? null : toggle(h, F.production, p.production, ConnectMessage.ToggledProduction(), F.productionHint),
    h.p.class("hint").children(F.saved(memory ? null : savedIn)),
    p.error === null ? null : h.p.attr("role", "alert").class("error").children(p.error),
    p.busy === null ? null : h.p.attr("role", "status").class("busy").children(p.busy),
    p.tested === null ? null : h.p.attr("role", "status").class("tested").children(p.tested),
    p.testedLines.length === 0 ? null : caps(h, p.testedLines, C.serves),
    h.div.class("row-flex").children(
      button(h, ConnectMessage.RequestedTest()).class("btn").children(C.buttons.test),
      button(h, ConnectMessage.RequestedSave()).class("btn", "primary").children(C.buttons.save),
      p.closable ? button(h, ConnectMessage.ClosedForm()).class("btn").children(C.buttons.cancel) : null))
}

/** The pane beside the cards: the map, the failure, the older Shem's warning, the form, or what it waits on. */
const paneOf = (h: H, p: Pane, savedIn: string | null) => {
  switch (p._tag) {
    case "Waiting":
      return h.section.attrs({ "aria-label": C.serves }).class("card", "pane-wait").children(h.p.attr("role", "status").class("placeholder").children(p.text))
    case "Form":
      return formPane(h, p, savedIn)
    case "Map":
      return h.section.attrs({ "aria-label": C.serves }).class("card", "pane-map").children(
        h.p.class("eyebrow").children(C.connected),
        h.h2.children(h.span.class("name").children(p.name), " ", h.span.class("id").children(p.url)),
        h.h3.children(C.serves, " ", h.span.attrs({ "data-source": p.source }).class("mark").children(p.source)),
        p.probedWhy === null ? null : h.p.class("hint").children(p.probedWhy),
        caps(h, p.lines, C.serves),
        h.h3.children(C.writes),
        h.ul.attrs({ "aria-label": C.writes }).class("caps", "writes").children(p.writes.map((w, i) => h.li.key(`${i}`).class("cap", p.reader && i === 0 && "reader").children(w))),
        h.div.class("row-flex").children(
          button(h, ConnectMessage.RequestedSwitch({ name: p.name })).class("btn", "primary").children(C.open),
          h.span.class("hint").children(C.openHint),
          button(h, ConnectMessage.RequestedRefresh()).class("btn").children(C.buttons.refresh)))
    case "Failed":
      return h.section.attrs({ "aria-label": p.head, role: "alert" }).class("card", "pane-failed").children(
        h.p.class("eyebrow").children(p.head),
        h.h2.children(p.title),
        h.pre.class("details").children(p.details),
        h.p.class("hint").children(p.hint),
        h.div.class("row-flex").children(button(h, ConnectMessage.RequestedRefresh()).class("btn", "primary").children(C.buttons.retry)))
    case "Older":
      return h.section.attrs({ "aria-label": p.title }).class("card", "pane-older").children(
        h.p.class("eyebrow").children(p.name),
        h.h2.children(p.title),
        h.p.children(p.what),
        h.p.class("hint").children(p.hint),
        caps(h, p.lines, C.serves),
        h.div.class("row-flex").children(button(h, ConnectMessage.RequestedSwitch({ name: p.name })).class("btn").children(C.anyway)))
  }
}

/** A connection's card: its colour swatch in a column of its own, then its name and its tags (chips), where it is,
 *  and when it was used (ticket 448: no text of it meets the swatch). */
const connCard = (h: H, r: ConnectRow) =>
  h.li.key(r.name).attrs({ role: "option", "aria-selected": r.selected ? "true" : "false", "data-conn": r.name })
    .class("card", "conn-card", `swatch-${r.colour}`, r.selected && "cursor").children(
      h.span.class("swatch").attr("aria-hidden", "true"),
      h.span.class("name").children(r.name),
      h.span.class("tags").children(
        h.span.class("badge").children(r.badge),
        r.current ? h.span.class("badge", "current").children(C.current) : null),
      h.span.class("detail").children(r.detail),
      h.span.class("meta").children(`${r.lastUsed} · ${r.writes}`))

export const WebConnect = Html.component(ConnectLogic).make({
  // (none while the form is open: its fields take the keys, and its buttons Enter)
  subscriptions: ({ props, model }) => [props.active && model.form === null && HtmlSubscription.shortcuts(keyTable(connectKeys, webKeys))],
  view: (h, model) => {
    const s = connectScreen(h.props, model, h.queries.saved, h.queries.map)
    const savedIn = h.queries.saved._tag === "Success" ? h.queries.saved.value.userPath : null
    return h.section.attrs({ "aria-label": copy.screens.connect }).class("connect").children(
      h.header.class("connect-head").children(
        h.p.class("eyebrow").children(C.eyebrow),
        h.h1.children(C.title),
        h.p.class("lede").children(s.lede)),
      h.div.class("connect-body").children(
        h.div.class("connect-list").children(
          s.found === null ? null : h.div.class("card", "found").children(
            h.p.children(s.found.text),
            button(h, ConnectMessage.RequestedSwitch({ name: s.found.name })).class("btn", "primary").children(C.open)),
          // (the connections found but not saved under their own heading, then the saved ones: decision 988)
          s.held.length === 0 ? null : h.h2.class("eyebrow").children(C.held),
          s.held.length === 0 ? null : h.ul.attrs({ role: "listbox", "aria-label": C.held, tabindex: "0" }).class("conns").children(...s.held.map((r) => connCard(h, r))),
          h.h2.class("eyebrow").children(C.saved),
          s.placeholder === null ? null : h.p.attr("role", "status").class("placeholder").children(s.placeholder),
          // (focusable, so the keyboard can leave a button for the list: its keys are the page's, j k Enter)
          h.ul.attrs({ role: "listbox", "aria-label": C.saved, tabindex: "0" }).class("conns").children(
            ...s.rows.map((r) => connCard(h, r)),
            h.li.key("new").attrs({ role: "option", "aria-selected": s.newSelected ? "true" : "false", "data-conn": "" })
              .class("card", "conn-card", "new", s.newSelected && "cursor").children(
                h.span.class("name").children(C.newConnection),
                h.span.class("detail").children(C.newHint)))),
        h.div.class("connect-pane").children(paneOf(h, s.pane, savedIn))))
  }
})
