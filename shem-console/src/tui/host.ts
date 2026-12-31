/**
 * The terminal host's run (ticket 336): a root component on OpenTUI's renderer (`OpenTuiHost.run`, with the colour
 * options of src/tui/colour.ts) until it quits, through `OpenTuiCommand.quit` (`q`), Ctrl-C or a signal, each of which
 * OpenTUI ends by restoring the terminal. A crash (an uncaught exception, a rejected promise, a defect) ends it too:
 * the terminal is put back as OpenTUI leaves it (the alternate screen left, the cursor shown, mouse and paste
 * reporting off, raw mode off) before the one line saying what failed, and the exit code is 1.
 */
import * as OpenTuiHost from "@effect/ui-opentui/OpenTuiHost"
import { Effect, Layer } from "effect"
import { copy } from "../core/copy.ts"
import { terminalOptions } from "./colour.ts"

/** What a crash writes to put the terminal back: reset attributes, mouse, focus and paste reporting off, the kitty
 *  keyboard's flags popped, the alternate screen left, the cursor shown. */
export const RESTORE = "\x1b[0m\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[<u\x1b[?1049l\x1b[?25h"

let restored = false
/** The terminal put back, once. */
export const restore = (): void => {
  if (restored) return
  restored = true
  try { process.stdout.write(RESTORE) } catch { /* (stdout gone: nothing to restore) */ }
  try { if (process.stdin.isTTY) process.stdin.setRawMode(false) } catch { /* (not a terminal) */ }
}

const crash = (e: unknown): never => {
  restore()
  // (straight to stderr: OpenTUI captures `console` while it runs)
  try { process.stderr.write(`${copy.process.failed(e instanceof Error ? e.message : String(e))}\n`) } catch { /* (stderr gone) */ }
  process.exit(1)
}

/** `root` with `props` on the terminal, its services from `layer`; the process exits when it ends. */
export const runHost = (root: any, props: unknown, layer: Layer.Layer<any, any, any> = Layer.empty as unknown as Layer.Layer<any, any, any>): void => {
  process.on("uncaughtException", crash)
  process.on("unhandledRejection", crash)
  const program = (OpenTuiHost.run as any)(root, props, { renderer: terminalOptions(process.env) }) as Effect.Effect<void, unknown, any>
  Effect.runPromise(program.pipe(Effect.provide(layer)) as Effect.Effect<void, unknown>).then(() => process.exit(0), crash)
}
