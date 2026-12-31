/**
 * The terminal's first run (ticket 336; src/core/first-run.ts): no connection to open, so the frame's header says
 * "not connected" and the body says how to make one and where saved connections live (the mock's
 * `32-first-run.txt`). `q` quits, as everywhere. FFI-free, as views.ts is.
 */
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiCommand from "@effect/ui-opentui/OpenTuiCommand"
import * as OpenTuiSubscription from "@effect/ui-opentui/OpenTuiSubscription"
import { TextAttributes } from "@opentui/core"
import { UiSchema } from "effect/ui"
import { copy } from "../core/copy.ts"
import { FirstRunLogic, FirstRunMessage } from "../core/first-run.ts"
import { cell } from "./layout.ts"
import { keyCap } from "../core/tokens.ts"
import { plain } from "./colour.ts"
import { tuiKeys } from "./keys.ts"
import { ink } from "./theme.ts"

const FirstRunTuiMessage = UiSchema.TaggedEnum({ PressedQuit: {} })

const F = copy.tui.firstRun

export const TuiFirstRun = OpenTui.component(FirstRunLogic, { message: FirstRunTuiMessage }).make({
  update: { PressedQuit: ($) => $.run(OpenTuiCommand.quit()) },
  subscriptions: () => [
    OpenTuiSubscription.shortcuts([{ key: tuiKeys.q!.key, shift: false, message: FirstRunTuiMessage.PressedQuit() }]),
    OpenTuiSubscription.onResize(({ width, height }) => FirstRunMessage.Resized({ width, height }))
  ],
  view: (h, model) => {
    const width = model.width
    const line = (text: string, key: string, fg = plain()) => h.text.key(key).style({ fg }).children(cell(text, width))
    if (width < 80 || model.height < 24) return h.box.children(line(copy.tui.tooSmall, "small"))
    const saved = h.props.saved === 0 ? F.none : F.several(h.props.saved)
    return h.box.style({ flexDirection: "column", width, height: model.height }).children(
      h.box.style({ flexDirection: "row", height: 1 }).children(
        h.text.style({ fg: plain(), attributes: TextAttributes.BOLD }).children(`  ${copy.product}   `),
        h.text.style({ fg: ink("dim") }).children(cell(F.notConnected, width - copy.product.length - 5))),
      h.text.style({ fg: plain() }).children(" ",
        h.span.style({ attributes: keyCap.terminal.bold ? TextAttributes.BOLD : TextAttributes.NONE }).children(copy.tui.quit[0]),
        h.span.style({ fg: ink("dim") }).children(` ${copy.tui.quit[1]}`)),
      line(` ${F.crumb}`, "crumb"),
      h.box.style({ flexDirection: "column", flexGrow: 1, border: true, borderColor: plain(), paddingLeft: 2, paddingTop: 1 }).children(
        line(F.heading, "heading"),
        ...(h.props.note === null ? [] : [line(h.props.note, "note", ink("caution"))]),
        line("", "gap1"),
        line(F.start, "start"),
        line(`  ${F.command}`, "command", ink("live")),
        line(`  ${F.web}`, "web"),
        line("", "gap2"),
        line(F.savedIn, "saved-in"),
        line(saved, "saved", ink("dim"))
      )
    )
  }
})
