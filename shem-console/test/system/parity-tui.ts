// The parity test's terminal side (ticket 334), on Bun: mounts the real TUI over the given connection, opens the
// scenario's path (as `shem console [path]` does), waits for its frame, and prints that frame and its facts as one
// JSON line. Run by test/system/parity.test.ts as `bun test/system/parity-tui.ts '<json>'`.
import { writeFileSync } from "node:fs"
import { Effect } from "effect"
import { copy } from "../../src/core/copy.ts"
import { readLink } from "../../src/core/routes.ts"
import { Screen } from "../../src/core/console.ts"
import { factsOf } from "./tui/facts.ts"
import { layerOf, mountFrames } from "./tui/frames.ts"
import { clientLayer } from "../../src/tui/client.ts"
import { startFrom } from "../../src/tui/main.ts"

import * as OpenTuiTest from "@effect/ui-opentui/testing/OpenTuiTest"
import { HarnessTui } from "../harness/tui.ts"

interface Ask {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly types: ReadonlyArray<string>
  readonly path: string
  readonly until: string
  readonly width: number
  readonly height: number
  /** A harness view in place of the console: the Logic's name and its params (#330). */
  readonly harness?: { readonly name: string; readonly params: Readonly<Record<string, string>> }
  /** Written (empty) once a frame matches `ready.when`: the test then makes the calls the scenario waits for. */
  readonly ready?: { readonly file: string; readonly when: string }
  /** `shem console`'s words for the terminal's own start (src/tui/main.ts's `startFrom`, ticket 336), in place of
   *  `path` and the given connection: what the host opens is what is drawn. Its saved file goes in `home`. */
  readonly argv?: { readonly words: ReadonlyArray<string>; readonly env: Readonly<Record<string, string>>; readonly home: string }
  /** The component gallery (ticket 338) in place of the console, paged (`]`) to the page of this title. */
  readonly gallery?: { readonly page: string }
  /** Keys pressed once the frame matches `until` (ticket 461): each step a key, a text typed, or a frame waited for
   *  and kept; the frames kept, joined, are what is printed. */
  readonly steps?: ReadonlyArray<{ readonly press?: string; readonly type?: string; readonly until?: string }>
}

const ask = JSON.parse(process.argv[2]!) as Ask
const until = new RegExp(ask.until)
const harness = (h: NonNullable<Ask["harness"]>) => Effect.gen(function*() {
  const app: any = yield* (OpenTuiTest.mount as any)(HarnessTui, { open: h.name, params: h.params }, { width: ask.width, height: ask.height })
  for (const end = Date.now() + 20_000; Date.now() < end; yield* Effect.sleep("25 millis")) {
    yield* app.settle
    const frame: string = yield* app.render
    if (until.test(frame)) return frame
  }
  return yield* Effect.die(new Error(`never the harness frame for ${h.name}:\n${yield* app.render}`))
})
const host = (a: NonNullable<Ask["argv"]>) => {
  const { start } = startFrom(a.words, { ...a.env, SHEM_CONSOLE_HOME: a.home }, a.home)
  if (start._tag !== "Open") throw new Error(`the start opened no connection: ${JSON.stringify(start)}`)
  return Effect.gen(function*() {
    const f = yield* mountFrames({ width: ask.width, height: ask.height, start: start.landing.start, connection: start.landing.connection })
    return yield* f.until((s) => until.test(s), `the frame for ${a.words.join(" ")}`, 20_000)
  }).pipe(Effect.provide(clientLayer(start.opened)), Effect.scoped)
}
const gallery = (g: NonNullable<Ask["gallery"]>) => Effect.gen(function*() {
  const f = yield* mountFrames({ width: ask.width, height: ask.height, root: "gallery" })
  yield* f.until((s) => s.includes(copy.components.gallery.headings.chips), "the gallery's rows", 20_000)
  for (let n = 0; n < 8 && !(yield* f.frame).includes(g.page); n++) yield* f.press("]")
  return yield* f.until((s) => s.includes(g.page) && until.test(s), `the gallery's ${g.page}`, 20_000)
}).pipe(Effect.provide(layerOf(ask)), Effect.scoped)
const text = ask.gallery !== undefined ? await Effect.runPromise(gallery(ask.gallery) as Effect.Effect<string>)
  : ask.argv !== undefined ? await Effect.runPromise(host(ask.argv) as Effect.Effect<string>) : await Effect.runPromise((ask.harness !== undefined ? harness(ask.harness) : Effect.gen(function*() {
  const screen = readLink(ask.path).screen
  // (Overview reads the connection's URL and types, as the host's start gives them: ticket 344; so does a write's
  //  frame, which checks the type is the connection's: ticket 461)
  const connection = screen._tag === "Overview" || ask.steps !== undefined ? { connection: { name: "local", url: ask.url, types: [...ask.types], production: false } } : {}
  const f = yield* mountFrames({ width: ask.width, height: ask.height, start: screen._tag === "Actors" ? [screen] : [Screen.Actors({}), screen], ...connection })
  if (ask.ready !== undefined) {
    const when = new RegExp(ask.ready.when)
    yield* f.until((s) => when.test(s), `the ready frame for ${ask.path}`, 20_000)
    writeFileSync(ask.ready.file, "")
  }
  const first = yield* f.until((s) => until.test(s), `the frame for ${ask.path}`, 20_000)
  if (ask.steps === undefined) return first
  const kept: Array<string> = []
  for (const step of ask.steps) {
    if (step.press !== undefined) yield* f.press(step.press)
    if (step.type !== undefined) yield* f.type(step.type)
    if (step.until !== undefined) { const re = new RegExp(step.until); kept.push(yield* f.until((s) => re.test(s), `the frame showing ${step.until}`, 20_000)) }
  }
  return kept.join("\n")
})).pipe(Effect.provide(layerOf(ask)), Effect.scoped) as Effect.Effect<string>)
process.stdout.write(`${JSON.stringify({ text, facts: factsOf(text) })}\n`)
process.exit(0)
