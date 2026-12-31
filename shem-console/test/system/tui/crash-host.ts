// A planted crash of the real terminal host (ticket 336; host.frames.ts runs it under a pty): src/tui/host.ts's
// `runHost`, as main.ts runs the console, on a root that draws one line, then an uncaught exception a moment later,
// as a bug in the console would throw. The host must leave the terminal restored, say what failed and exit 1.
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { Schema } from "effect"
import { Component } from "effect/ui"
import { plain } from "../../../src/tui/colour.ts"
import { runHost } from "../../../src/tui/host.ts"

const Planted = OpenTui.component(Component.define({ name: "Planted", props: Schema.Struct({}), model: Schema.Struct({}), message: Schema.Never as never }).logic({
  init: () => ({}),
  update: ($) => $.model
}) as any).make({ view: (h: any) => h.text.style({ fg: plain() }).children("planted") } as any)

runHost(Planted, {})
setTimeout(() => { throw new Error("planted crash") }, 600)
