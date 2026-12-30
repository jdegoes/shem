/**
 * `shem console`'s process, on Bun (OpenTUI's FFI needs Bun 1.3.14+ or Node 26.4+; decision 915): reads the options
 * (src/core/options.ts), connects its `ShemClient` straight to Shem with the credentials held in this process, and
 * runs the console until `q`, Ctrl-C or a signal, when OpenTUI restores the terminal. Exit 2 for a usage mistake.
 */
import * as OpenTuiHost from "@effect/ui-opentui/OpenTuiHost"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { InspectActor } from "../core/actor-detail.ts"
import { LoadActors } from "../core/actor-list.ts"
import * as ShemClient from "../core/client.ts"
import { parse } from "../core/console.ts"
import { copy } from "../core/copy.ts"
import { parseOptions, UsageError } from "../core/options.ts"
import { TuiConsole } from "./views.ts"

/** The terminal's client: Shem itself, with this process's credentials. */
export const clientLayer = (options: { readonly url: string; readonly types: ReadonlyArray<string>; readonly headers: Readonly<Record<string, string>> }) =>
  Layer.mergeAll(LoadActors.layer, InspectActor.layer).pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection: { url: options.url, types: options.types }, base: options.url, headers: options.headers })),
    Layer.provideMerge(AtomRegistry.layer)
  )

if (import.meta.main) {
  let options
  try { options = parseOptions(process.argv.slice(2), process.env) } catch (e) {
    if (e instanceof UsageError) { console.error(copy.process.usage(e.message)); process.exit(2) }
    throw e
  }
  const [first, ...rest] = parse(options.path)
  const program = OpenTuiHost.run(TuiConsole, {
    start: [first!, ...rest],
    width: process.stdout.columns ?? 80,
    height: process.stdout.rows ?? 24
  }).pipe(Effect.provide(clientLayer(options)))
  Effect.runPromise(program).then(() => process.exit(0), (e) => {
    console.error(copy.process.failed(String(e)))
    process.exit(1)
  })
}
