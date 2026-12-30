/**
 * The terminal's colour mode (guide, The frame, TUI: "In 16 colours focus is reverse video; with `NO_COLOR` or
 * `--no-color`, glyphs and words carry every status"). Read once when the process starts (src/core/options.ts reads
 * it from the environment) and set here before the console mounts; the views read it as they draw.
 *
 * - `256`: each tone by its palette index (src/core/tokens.ts), clay as 173; focus in clay, bold.
 * - `16`: the ANSI indices for sage, rose, gold and muted; clay has no ANSI colour, so clay text is drawn in the
 *   terminal's own colour and focus is reverse video.
 * - `none`: no colour at all; focus is reverse video, and the glyphs and words carry each status, as they always do.
 */
import { RGBA, TextAttributes } from "@opentui/core"
import type { ColourMode } from "../core/options.ts"
import { terminalIndex, type Tone } from "../core/tokens.ts"

let mode: ColourMode = "256"

/** Sets the mode the views draw in (before a mount). */
export const setColourMode = (m: ColourMode): void => { mode = m }
export const colourMode = (): ColourMode => mode

const indexed = Object.fromEntries(Object.entries(terminalIndex).map(([t, i]) => [t, RGBA.fromIndex(i)])) as { readonly [T in Tone]: RGBA }

/** A tone's colour in the current mode, or `undefined` for the terminal's own. */
export const tone = (t: Tone): RGBA | undefined =>
  mode === "none" ? undefined : mode === "16" && terminalIndex[t] > 15 ? undefined : indexed[t]

/** The focused row's colour and attributes: clay and bold in 256 colours, reverse video otherwise. */
export const focus = (): { readonly fg: RGBA | undefined; readonly attributes: number } =>
  mode === "256" ? { fg: indexed.clay, attributes: TextAttributes.BOLD } : { fg: undefined, attributes: TextAttributes.BOLD | TextAttributes.INVERSE }
