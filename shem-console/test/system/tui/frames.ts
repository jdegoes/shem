// The TUI frames helper (ticket 333): starts #331's fixture, mounts the real TUI (`TuiConsole`) under OpenTUI's test
// renderer at a given size and colour mode, through the TUI's own client Layer, sends keys, and captures each frame
// as text, checked by the fit rule (facts.ts) as it is captured. A key that changes nothing and is not in the frame's
// key bar is reported (`unhandled`).
//
// Two halves: `startTuiFixture` and `withTuiFixture` load no FFI, so the integration tier runs them on Node
// (test/integration/tui/frames-start.test.ts); `mountFrames` loads OpenTUI's native test renderer, so it runs on Bun
// only (the *.frames.ts files), and imports it when called.
import { Effect, type Layer, type Scope } from "effect"
import type { Screen } from "../../../src/core/console.ts"
import type { ConnectionInfo } from "../../../src/core/domain.ts"
import type { ColourMode } from "../../../src/core/options.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { colourMode, rendererOptions, setColourMode } from "../../../src/tui/colour.ts"
import { type Dev, type StartOptions, startDev } from "../../fixture/shem-dev.ts"
import { ansiOf, type Facts, factsOf, misfits, type SpanLike } from "./facts.ts"

export type TuiLayer = ReturnType<typeof clientLayer>
type Services = TuiLayer extends Layer.Layer<infer A, any, any> ? A : never

export interface TuiFixture { readonly dev: Dev; readonly layer: TuiLayer; readonly stop: () => Promise<void> }

/** The terminal's client Layer over `dev`, as `shem console` builds it from its options. */
export const layerOf = (dev: Pick<Dev, "url" | "types" | "headers">): TuiLayer => clientLayer({ url: dev.url, types: dev.types, headers: dev.headers })

/** The fixture (gated by default) and the TUI's client Layer over it; `stop` ends the fixture's process tree. */
export const startTuiFixture = async (options: StartOptions = { gated: true }): Promise<TuiFixture> => {
  const dev = await startDev(options)
  return { dev, layer: layerOf(dev), stop: () => dev.stop() }
}

/** `fn` over a fresh fixture, stopped however `fn` ends. */
export const withTuiFixture = async <A>(options: StartOptions, fn: (f: TuiFixture) => Promise<A>): Promise<A> => {
  const f = await startTuiFixture(options)
  try { return await fn(f) } finally { await f.stop() }
}

export interface FramesOptions {
  readonly width: number
  readonly height: number
  readonly colour?: ColourMode
  readonly start?: ReadonlyArray<Screen>
  /** What to mount: the console (the default) or the component gallery (ticket 338), on the connection named
   *  `connection.name` (else `local`). */
  readonly root?: "console" | "gallery"
  /** The connection the console shows (its name in the breadcrumb, its lock): the host's start's, ticket 336. */
  readonly connection?: ConnectionInfo
}

export interface Frames {
  readonly width: number
  readonly height: number
  /** The frame as text, settled; fails when it breaks the fit rule. */
  readonly frame: Effect.Effect<string>
  /** The frame as a terminal shows it: ANSI colour and attributes. */
  readonly ansi: () => string
  /** The frame's facts. */
  readonly facts: Effect.Effect<Facts>
  /** Waits up to `ms` for a frame that passes `test`; fails naming `what` and showing the last frame. */
  readonly until: (test: (frame: string) => boolean, what: string, ms?: number) => Effect.Effect<string>
  /** Presses a key (OpenTUI's name: `j`, `return`, `escape`, `:`) and settles; a key that changed nothing and is
   *  not in the frame's key bar is added to `unhandled`. */
  readonly press: (key: string, modifiers?: { readonly shift?: boolean }) => Effect.Effect<void>
  readonly type: (text: string) => Effect.Effect<void>
  readonly resize: (width: number, height: number) => Effect.Effect<void>
  readonly unhandled: ReadonlyArray<string>
  /** The OpenTUI test app itself, for what the helper does not cover. */
  readonly app: any
}

/** OpenTUI's key names, as the key bar writes them. */
const BAR_NAME: Record<string, string> = { return: "enter", escape: "esc" }

/** The keys the frame's key bar shows (its bold words on the second line). */
const barKeys = (lines: ReadonlyArray<{ readonly spans: ReadonlyArray<SpanLike> }>): ReadonlyArray<string> =>
  (lines[1]?.spans ?? []).filter((s) => (s.attributes & 1) !== 0).flatMap((s) => s.text.trim().split(/\s+/)).filter((k) => k !== "")

/** Mounts the real TUI over the client Layer in context (Bun only: OpenTUI's native test renderer). */
export const mountFrames = (options: FramesOptions): Effect.Effect<Frames, never, Scope.Scope | Services> => (Effect.gen(function*() {
  const OpenTuiTest = yield* Effect.promise(() => import("@effect/ui-opentui/testing/OpenTuiTest"))
  const { TuiConsole } = yield* Effect.promise(() => import("../../../src/tui/views.ts"))
  const { TuiGallery } = yield* Effect.promise(() => import("../../../src/tui/gallery.ts"))
  const { Screen } = yield* Effect.promise(() => import("../../../src/core/console.ts"))
  const before = colourMode()
  setColourMode(options.colour ?? "256")
  yield* Effect.addFinalizer(() => Effect.sync(() => setColourMode(before)))
  let width = options.width, height = options.height
  const app: any = options.root === "gallery"
    ? yield* (OpenTuiTest.mount as any)(TuiGallery, { width, height, connection: options.connection?.name ?? "local" }, { width, height, ...rendererOptions })
    : yield* (OpenTuiTest.mount as any)(TuiConsole, { start: options.start ?? [Screen.Actors({})], width, height, ...(options.connection === undefined ? {} : { connection: options.connection }) }, { width, height, ...rendererOptions })
  const unhandled: Array<string> = []
  const checked = (text: string) => {
    // (ticket 340: the console's last row is the command line, never blank: its message, or the status bar's facts)
    const rows = text.split("\n")
    const last = rows.length >= height ? rows[height - 1] ?? "" : ""
    const blankLast = options.root !== "gallery" && width >= 80 && height >= 24 && last.trim() === "" && !text.includes("The terminal is smaller")
    const bad = [...misfits(text, width), ...(blankLast ? [`the last row (${height}) is blank`] : [])]
    if (bad.length > 0) throw new Error(`${width}×${height}: the frame breaks the fit rule:\n${bad.join("\n")}\n${text}`)
    return text
  }
  const frame = Effect.gen(function*() {
    yield* app.settle
    return checked(yield* app.render)
  }) as Effect.Effect<string>
  const until = (test: (f: string) => boolean, what: string, ms = 10_000) => Effect.gen(function*() {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const f = yield* frame
      if (test(f)) return f
      yield* Effect.sleep("25 millis")
    }
    return yield* Effect.die(new Error(`${width}×${height}: never ${what}:\n${yield* app.render}`))
  }) as Effect.Effect<string>
  const press = (key: string, modifiers?: { readonly shift?: boolean }) => Effect.gen(function*() {
    const shown = yield* frame
    const bar = barKeys(app.setup.captureSpans().lines)
    yield* app.pressKey(key, modifiers)
    yield* app.settle
    yield* Effect.sleep("60 millis")
    const after = yield* frame
    const name = BAR_NAME[key] ?? (modifiers?.shift === true ? key.toUpperCase() : key)
    if (after === shown && !bar.includes(name)) unhandled.push(name)
  }) as Effect.Effect<void>
  return {
    get width() { return width }, get height() { return height },
    frame, until, press, unhandled, app,
    ansi: () => ansiOf(app.setup.captureSpans().lines),
    facts: Effect.map(frame, factsOf),
    type: (text: string) => app.typeText(text) as Effect.Effect<void>,
    resize: (w: number, h: number) => Effect.gen(function*() { width = w; height = h; yield* app.resize(w, h); yield* app.settle }) as Effect.Effect<void>
  } satisfies Frames
}) as any)
