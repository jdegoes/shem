/**
 * The terminal's colour mode (guide, The frame, TUI: "In 16 colours focus is reverse video; with `NO_COLOR` or
 * `--no-color`, glyphs and words carry every status"). Read once when the process starts (src/core/options.ts reads
 * it from the environment) and set here before the console mounts; the views read it as they draw.
 *
 * - `256`: each tone by its palette index (src/core/tokens.ts), clay as 173; focus in clay, bold.
 * - `16`: the ANSI indices for sage, rose, gold and muted; clay has no ANSI colour, so clay text is drawn in the
 *   terminal's own colour and focus is reverse video.
 * - `none`: no colour at all; focus is reverse video, and the glyphs and words carry each status, as they always do.
 *
 * Text with no tone of its own is drawn in the terminal's default foreground (`plain`, `ESC[39m`), in every mode
 * (ticket 394). OpenTUI's own default is RGB white (`ESC[38;2;255;255;255m`: a text's `fg`, a box's border, an
 * input's text, and every cell a frame's clear leaves blank), and a colour left `undefined` falls back to it. So the
 * views give every text, border and input `plain` (or a tone, which is `plain` where the mode has no colour for it),
 * never `undefined`; and the renderer runs `plainCells` on each frame (`rendererOptions`), which puts the cells no
 * view draws, and anything else left in RGB, in the default foreground. The console never draws in RGB.
 */
import { type CliRendererConfig, RGBA, TextAttributes } from "@opentui/core"
import type { ColourMode } from "../core/options.ts"
import { terminalIndex, type Tone } from "../core/tokens.ts"

let mode: ColourMode = "256"

/** Sets the mode the views draw in (before a mount). */
export const setColourMode = (m: ColourMode): void => { mode = m }
export const colourMode = (): ColourMode => mode

const PLAIN = RGBA.defaultForeground()

/** The terminal's own foreground (OpenTUI's "default" intent, drawn as `ESC[39m`): what plain text is drawn in. */
export const plain = (): RGBA => PLAIN

const PAPER = RGBA.defaultBackground()
/** The terminal's own background (`ESC[49m`): what a box drawn over others (a dialog) fills, so nothing shows through. */
export const paper = (): RGBA => PAPER

const indexed = Object.fromEntries(Object.entries(terminalIndex).map(([t, i]) => [t, RGBA.fromIndex(i)])) as { readonly [T in Tone]: RGBA }

/** A tone's colour in the current mode: its palette index, or the terminal's own (`plain`) where the mode has none. */
export const tone = (t: Tone): RGBA =>
  mode === "none" ? PLAIN : mode === "16" && terminalIndex[t] > 15 ? PLAIN : indexed[t]

/** The focused row's colour and attributes: clay and bold in 256 colours, reverse video otherwise. */
export const focus = (): { readonly fg: RGBA; readonly attributes: number } =>
  mode === "256" ? { fg: indexed.clay, attributes: TextAttributes.BOLD } : { fg: PLAIN, attributes: TextAttributes.BOLD | TextAttributes.INVERSE }

// (a cell's colour is four u16s, the colour intent in the second's high byte: OpenTUI's `RGBA` layout, read off its
// own constructors rather than assumed)
const intentOf = (c: Uint16Array, i = 0) => c[i + 1]! >>> 8
const RGB_INTENT = intentOf(RGBA.fromInts(255, 255, 255).buffer)

/**
 * A frame's post-process: every cell whose foreground is RGB (OpenTUI's white, which the console never asks for) is
 * put in the terminal's default foreground. Palette indices and the default are left as they are.
 */
export const plainCells = (buffer: { readonly buffers: { readonly fg: Uint16Array } }): void => {
  const fg = buffer.buffers.fg
  for (let i = 0; i + 3 < fg.length; i += 4) {
    if (intentOf(fg, i) === RGB_INTENT) fg.set(PLAIN.buffer, i)
  }
}

/** The renderer's options: `plainCells` on each frame (src/tui/main.ts, and the frames helper). */
export const rendererOptions: Pick<CliRendererConfig, "postProcessFns"> = { postProcessFns: [plainCells] }

/**
 * The environment OpenTUI detects the terminal from. Where its detection finds no 256 colours (`TERM=xterm` with no
 * `$COLORTERM` or `$TERM_PROGRAM`, as on a bare Linux console or in a container), OpenTUI 0.9.19 writes every palette
 * index as an RGB approximation (`ESC[38;2;0;128;0m` for index 2), so the user's theme is lost again. The console's
 * own colour mode (src/core/options.ts) is what decides: in 256 and 16 colours it asks only for indices (none past 15
 * in 16), so OpenTUI is told the terminal takes them (`TERM=xterm-256color`), and they are written as indices. Under
 * `none` nothing is coloured, and the environment is left as it is.
 */
export const terminalEnvironment = (env: Readonly<Record<string, string | undefined>>, m: ColourMode = mode): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v
  if (m !== "none" && !/256col|direct|truecolor/i.test(out.TERM ?? "")) out.TERM = "xterm-256color"
  return out
}

/** The terminal renderer's options (src/tui/main.ts): `rendererOptions`, and the environment OpenTUI detects from. */
export const terminalOptions = (env: Readonly<Record<string, string | undefined>>): Pick<CliRendererConfig, "postProcessFns" | "environment"> =>
  ({ ...rendererOptions, environment: terminalEnvironment(env) })
