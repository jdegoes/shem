/**
 * The terminal's component set (ticket 338): each part drawn from its core model (src/core/components.ts), the same
 * one the web's component draws. Every colour is a theme role (src/tui/theme.ts), every glyph the status table's
 * terminal glyph, every word the core's copy. FFI-free, as views.ts is: the unit tier mounts these under OpenTuiPlay.
 *
 * - `chipText`, `capsLine`, `commandLine`, `tabsLine`, `toastLine`, `stateLine`: one line each;
 * - `TuiTable` (virtualised: only the rows `tableWindow` gives mount), `TuiTree`, `TuiConfirm` (the typed field);
 * - `dialogBox`: the dialog shell, a bordered box with its title, rows and actions around its body.
 */
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiSubscription from "@effect/ui-opentui/OpenTuiSubscription"
import { TextAttributes } from "@opentui/core"
import {
  type Cap, type Chip, type CommandBlock, ConfirmLogic, ConfirmMessage, confirmation, type DialogShell, type StateView, type Tab,
  TableLogic, tableWindow, type Toast, TreeLogic, treeWindow
} from "../core/components.ts"
import { copy } from "../core/copy.ts"
import { keyTable, tableKeys, treeKeys } from "../core/keys.ts"
import { columns, keyBar } from "../core/layout.ts"
import { cell, cellLine } from "./layout.ts"
import { keyCap, statuses, terminalText } from "../core/tokens.ts"
import { cursor, ink, MARKED, statusInk } from "./theme.ts"
import { tuiKeys } from "./keys.ts"

type H = OpenTui.H<any>

/** A chip's text: the terminal's glyph and the word (`✘ defect`). */
export const chipLabel = (c: Chip): string => `${statuses[c.status].terminal} ${c.word}`

/** A chip as a span, in its status's role. */
export const chipSpan = (h: H, c: Chip, width?: number) =>
  h.span.style({ fg: statusInk(c.status) }).children(width === undefined ? chipLabel(c) : cell(chipLabel(c), width, true))

/** A line of text in a role (default plain), fitted to `width`, in the terminal's glyphs. */
export const textLine = (h: H, key: string, text: string, width: number, role: Parameters<typeof ink>[0] = "plain", bold = false) =>
  h.text.key(key).style({ fg: ink(role), attributes: bold ? TextAttributes.BOLD : TextAttributes.NONE }).children(terminalText(cell(text, width)))

/** A heading: bold, plain. */
export const heading = (h: H, key: string, text: string, width: number) => textLine(h, key, text, width, "plain", true)

/**
 * A row of key caps in the kit's terminal form (the tokens' `keyCap`): each key bold, its label muted, as many as
 * fit `width` (the same pairs `keyBar` keeps).
 */
export const capsLine = (h: H, key: string, caps: ReadonlyArray<Cap>, width: number) => {
  const pairs = caps.map((c) => [c.key, c.label] as const)
  const joined = (ks: ReadonlyArray<readonly [string, string]>) => ks.map(([k, label]) => `${k} ${label}`).join("   ")
  let n = 0
  while (n < pairs.length && keyBar(pairs.slice(0, n + 1), width - 1) === joined(pairs.slice(0, n + 1))) n++
  return h.text.key(key).style({ fg: ink("plain") }).children(" ", ...pairs.slice(0, n).flatMap(([k, label], i) => [
    i === 0 ? "" : "   ",
    h.span.style({ attributes: keyCap.terminal.bold ? TextAttributes.BOLD : TextAttributes.NONE }).children(k),
    h.span.style({ fg: ink("dim") }).children(` ${label}`)
  ]))
}

/** Chips set in rows, each chip padded to the widest, as many to a row as fit. */
export const chipRows = (h: H, key: string, chips: ReadonlyArray<Chip>, width: number) => {
  const each = Math.max(...chips.map((c) => Array.from(chipLabel(c)).length)) + 2
  const per = Math.max(1, Math.floor((width - 1) / each))
  const out = []
  for (let i = 0; i < chips.length; i += per) {
    out.push(h.text.key(`${key}${i}`).style({ fg: ink("plain") }).children(" ", ...chips.slice(i, i + per).map((c) => chipSpan(h, c, each))))
  }
  return out
}

/** The copy-as-command block: `$ command`, and its copy key. */
export const commandLine = (h: H, key: string, b: CommandBlock, width: number) => {
  const hint = `   ${b.copy.key} ${b.copy.label}`
  return h.text.key(key).style({ fg: ink("plain") }).children(
    h.span.style({ fg: ink("dim") }).children(` ${b.prompt} `),
    cell(b.command, Math.max(1, width - 3 - Array.from(b.prompt).length - Array.from(hint).length)),
    h.span.style({ fg: ink("dim") }).children(hint))
}

/** Tabs: the selected one bracketed and in the focus role, the others plain. */
export const tabsLine = (h: H, key: string, ts: ReadonlyArray<Tab>) =>
  h.text.key(key).style({ fg: ink("plain") }).children(" ", ...ts.flatMap((t, i) => [
    i === 0 ? "" : "  ",
    t.selected ? h.span.style({ fg: ink("focus"), attributes: TextAttributes.BOLD }).children(`[${t.label}]`) : ` ${t.label} `
  ]))

/** A toast line: its chip, what happened, and its next step. */
export const toastLine = (h: H, key: string, t: Toast, width: number) => {
  const next = `   ${t.next.key} ${t.next.label}`
  return h.text.key(key).style({ fg: ink("plain") }).children(" ", chipSpan(h, t.chip), " ",
    terminalText(cell(t.text, Math.max(1, width - 3 - Array.from(chipLabel(t.chip)).length - Array.from(next).length))),
    h.span.style({ fg: ink("dim") }).children(next))
}

/** A state (loading, error, unsupported, empty): its chip, what it says, and its next step if it has one. */
export const stateLine = (h: H, key: string, s: StateView, width: number) => {
  const next = s.next === null ? "" : `   ${s.next.key} ${s.next.label}`
  const label = chipLabel(s.chip)
  return h.text.key(key).style({ fg: ink("plain") }).children(" ", chipSpan(h, s.chip, Math.max(...Object.values(statuses).map((x) => x.word.length)) + 3),
    terminalText(cell(s.text, Math.max(1, width - 4 - Math.max(label.length, 14) - next.length))),
    h.span.style({ fg: ink("dim") }).children(next))
}

/** The dialog shell: a bordered box, its title on the border, its rows, its body, then its actions. */
export const dialogBox = (h: H, key: string, d: DialogShell, width: number, body: ReadonlyArray<any>) => {
  const w = width - 4
  const label = Math.max(...d.rows.map((r) => r.label.length)) + 2
  return h.box.key(key).style({ flexDirection: "column", border: true, borderColor: ink("plain"), width, paddingLeft: 1 }).prop("title", cell(` ${d.title} `, w)).children(
    ...d.rows.map((r, i) => h.text.key(`${key}-row${i}`).style({ fg: ink("plain") }).children(
      h.span.style({ fg: ink("dim") }).children(cell(r.label, label, true)), cell(r.value, Math.max(1, w - label)))),
    ...body,
    capsLine(h, `${key}-actions`, d.actions, w)
  )
}

// (the table's and the tree's keys reach them only while they have focus: `active`)

/**
 * The table, virtualised: it mounts the header and the rows `tableWindow` gives (the window around the cursor the
 * layout model sizes), never the others. The cursor's row is in the focus role (reverse video without 256 colours);
 * a marked row is underlined and carries `•`, so a mark never rests on colour alone.
 */
export const TuiTable = OpenTui.component(TableLogic).make({
  subscriptions: ({ props }) => [props.active && OpenTuiSubscription.shortcuts(keyTable(tableKeys, tuiKeys))],
  view: (h, model) => {
    const p = h.props
    const w = tableWindow(model, p.ids, p.rows)
    const widths = columns(p.wants, Math.max(4, p.width - 4))
    return h.box.style({ flexDirection: "column" }).children(
      h.text.key("head").style({ fg: ink("dim") }).children(cell(`   ${cellLine(p.header, widths)}`, p.width)),
      ...w.rows.map((r) => {
        const cells = p.cells[r.index] ?? []
        const status = p.statuses[r.index] ?? null
        const c = cursor()
        return h.text.key(`row:${r.id}`).style({
          fg: r.selected ? c.fg : status === null ? ink("plain") : statusInk(status as keyof typeof statuses),
          attributes: (r.selected ? c.attributes : TextAttributes.NONE) | (r.marked ? MARKED : TextAttributes.NONE)
        }).children(cell(`${r.selected ? "▸" : " "}${r.marked ? "•" : " "} ${terminalText(cellLine(cells, widths))}`, p.width))
      })
    )
  }
})

/** The tree: the window of its lines around the cursor; a branch shows `▸` closed or `▾` open, and its size. */
export const TuiTree = OpenTui.component(TreeLogic).make({
  subscriptions: ({ props }) => [props.active && OpenTuiSubscription.shortcuts(keyTable(treeKeys, tuiKeys))],
  view: (h, model) => {
    const p = h.props
    const lines = treeWindow(model, p.value, p.rows)
    const c = cursor()
    return h.box.style({ flexDirection: "column" }).children(...lines.map((l) =>
      h.text.key(`node:${l.id}`).style({ fg: l.selected ? c.fg : ink("plain"), attributes: l.selected ? c.attributes : TextAttributes.NONE }).children(
        cell(`${l.selected ? "▸" : " "} ${"  ".repeat(l.depth)}${l.open === null ? "  " : l.open ? "▾ " : "▸ "}${l.label}  ${l.value ?? ""}`, p.width))))
  }
})

/** The typed confirmation: what to type, the field, and, after a wrong Enter, that it does not match. */
export const TuiConfirm = OpenTui.component(ConfirmLogic).make({
  view: (h, model) => {
    const p = h.props
    const c = confirmation(p.expected, model.typed, model.refused)
    return h.box.style({ flexDirection: "column" }).children(
      textLine(h, "prompt", c.prompt, p.width, "caution"),
      h.box.style({ flexDirection: "row", height: 1 }).children(
        h.text.style({ fg: ink("dim") }).children(copy.palette.prompt),
        h.input.style({ width: Math.max(4, p.width - 2), textColor: ink("plain"), focusedTextColor: ink("plain"), cursorColor: ink("plain") })
          .value(model.typed).focused(p.active)
          .on("input", ({ value }) => ConfirmMessage.Typed({ text: value }))
          .on("enter", ConfirmMessage.Submitted())),
      textLine(h, "matches", c.note, p.width, c.matches ? "ok" : "defect")
    )
  }
})
