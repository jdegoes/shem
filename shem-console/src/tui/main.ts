/**
 * `shem console`'s process, on Bun (OpenTUI's FFI needs Bun 1.3.14+ or Node 26.4+; decision 915): reads the options
 * (src/core/options.ts), the headers `shem console` hands over on a pipe (`--headers-fd`), and the saved connections
 * (src/shared/store.ts); works out what to open (src/tui/start.ts); remembers the connection it opens as the last one;
 * and runs the console, its `ShemClient` straight to Shem with the credentials held in this process, until `q`,
 * Ctrl-C or a signal (src/tui/host.ts restores the terminal, also on a crash). With nothing to open it runs the
 * first-run screen. With `$SHEM_CONSOLE_GALLERY=1` (a developer's flag, ticket 338) it runs the component gallery on
 * the connection in place of the console. Exit 2 for a usage mistake.
 */
import { readFileSync } from "node:fs"
import { copy } from "../core/copy.ts"
import { parseTerminalOptions, UsageError } from "../core/options.ts"
import { remember } from "../core/saved.ts"
import { clientLayer } from "./client.ts"
import { setColourMode } from "./colour.ts"
import { TuiFirstRun } from "./first-run.ts"
import { TuiGallery } from "./gallery.ts"
import { runHost } from "./host.ts"
import { type Start, startOf } from "./start.ts"
import { Layer } from "effect"
import { ViewStore } from "../core/saved-views.ts"
import { readSaved, viewStoreOf, writeUser } from "../shared/store.ts"
import { TuiConsole } from "./views.ts"

export { clientLayer } from "./client.ts"

/** The process's argv and environment as the options and the start read them: the headers from `--headers-fd`'s
 *  pipe handed over as `$SHEM_CONSOLE_HEADERS` is (in this copy of the environment only, never `process.env`). */
export const startFrom = (argv: ReadonlyArray<string>, env: Readonly<Record<string, string | undefined>>, cwd: string): { readonly start: Start; readonly colour: ReturnType<typeof parseTerminalOptions>["colour"] } => {
  const first = parseTerminalOptions(argv, env)
  const options = first.headersFd === undefined ? first
    : parseTerminalOptions(argv, { ...env, SHEM_CONSOLE_HEADERS: readFileSync(first.headersFd, "utf8") })
  const saved = readSaved(env, cwd)
  const start = startOf(options, saved, env)
  if (start._tag === "Open") writeUser(env, remember(saved.user, start.record, new Date()))
  return { start, colour: options.colour }
}

if (import.meta.main) {
  let started
  try { started = startFrom(process.argv.slice(2), process.env, process.cwd()) } catch (e) {
    if (e instanceof UsageError) { console.error(copy.process.usage(e.message)); process.exit(2) }
    throw e
  }
  setColourMode(started.colour)
  const { start } = started
  const size = { width: process.stdout.columns ?? 80, height: process.stdout.rows ?? 24 }
  if (start._tag === "FirstRun") runHost(TuiFirstRun, { ...size, note: start.note, saved: start.saved })
  else if (process.env.SHEM_CONSOLE_GALLERY === "1") runHost(TuiGallery, { ...size, connection: start.opened.name }, clientLayer(start.opened))
  // (the saved views in the user's file, beside the connections: ticket 345)
  else runHost(TuiConsole, { ...size, start: start.landing.start, connection: start.landing.connection, note: start.landing.note },
    Layer.merge(clientLayer(start.opened), Layer.succeed(ViewStore, viewStoreOf(process.env))))
}
