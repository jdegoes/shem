/**
 * `shem console`'s process, on Bun (OpenTUI's FFI needs Bun 1.3.14+ or Node 26.4+; decision 915): reads the options
 * (src/core/options.ts), connects its `ShemClient` straight to Shem with the credentials held in this process, and
 * runs the console until `q`, Ctrl-C or a signal, when OpenTUI restores the terminal. Exit 2 for a usage mistake.
 */
import * as OpenTuiHost from "@effect/ui-opentui/OpenTuiHost"
import { Effect } from "effect"
import { conn } from "../core/connections.ts"
import { copy } from "../core/copy.ts"
import { parseOptions, UsageError } from "../core/options.ts"
import { land } from "../core/routes.ts"
import { clientLayer } from "./client.ts"
import { setColourMode, terminalOptions } from "./colour.ts"
import { TuiConsole } from "./views.ts"

export { clientLayer } from "./client.ts"

if (import.meta.main) {
  let options
  try { options = parseOptions(process.argv.slice(2), process.env) } catch (e) {
    if (e instanceof UsageError) { console.error(copy.process.usage(e.message)); process.exit(2) }
    throw e
  }
  setColourMode(options.colour)
  const landing = land(options.path, [conn(options)])
  const program = OpenTuiHost.run(TuiConsole, {
    start: landing.start,
    connection: landing.connection,
    note: landing.note,
    width: process.stdout.columns ?? 80,
    height: process.stdout.rows ?? 24
  }, { renderer: terminalOptions(process.env) }).pipe(Effect.provide(clientLayer(options)))
  Effect.runPromise(program).then(() => process.exit(0), (e) => {
    console.error(copy.process.failed(String(e)))
    process.exit(1)
  })
}
