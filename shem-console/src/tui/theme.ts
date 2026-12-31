/**
 * The terminal's theme (ticket 338; guide, The frame, TUI: "palette indices, so the user's theme applies: clay for
 * focus and live, sage ok, rose defect, gold caution, dim muted"). A view names a role, never a colour: the theme
 * maps each role to a palette index in each colour depth (src/tui/colour.ts holds the depth), and a status to its
 * role through the status table's tone. This file and colour.ts are the only ones in src/tui that name a colour
 * (test/unit/tui/theme.test.ts scans the rest).
 */
import { type RGBA, TextAttributes } from "@opentui/core"
import type { ColourMode } from "../core/options.ts"
import { type Status, statuses, terminalIndex, type Tone } from "../core/tokens.ts"
import { colourMode, focus, plain, tone } from "./colour.ts"

/** What a piece of text is for; its colour follows from the theme (`dim` is the guide's "dim muted"). */
export const roles = ["plain", "focus", "live", "ok", "defect", "caution", "dim"] as const
export type Role = typeof roles[number]

/** Each role's tone (`plain` has none: the terminal's own foreground). */
export const roleTone: { readonly [R in Role]: Tone | null } = {
  plain: null, focus: "clay", live: "clay", ok: "sage", defect: "rose", caution: "gold", dim: "muted"
}

/** A tone's role: the role a status of that tone is drawn in. */
const toneRole: { readonly [T in Tone]: Role } = { clay: "live", sage: "ok", rose: "defect", gold: "caution", muted: "dim" }

/** The role a core screen's tone is drawn in (a card's note, ticket 344), as a status of that tone is. */
export const roleOfTone = (t: Tone): Role => toneRole[t]

/**
 * Each role's palette index in a depth, or `"default"` for the terminal's own foreground: in 256 colours every tone's
 * index (clay 173); in 16 the ANSI ones, clay having none (focus is reverse video there); with no colour, none.
 */
export const paletteOf = (depth: ColourMode): { readonly [R in Role]: number | "default" } => {
  const index = (r: Role): number | "default" => {
    const t = roleTone[r]
    if (t === null || depth === "none") return "default"
    const i = terminalIndex[t]
    return depth === "16" && i > 15 ? "default" : i
  }
  return Object.fromEntries(roles.map((r) => [r, index(r)])) as { readonly [R in Role]: number | "default" }
}

/** A role's colour in the current depth. */
export const ink = (role: Role): RGBA => {
  const t = roleTone[role]
  return t === null ? plain() : tone(t)
}

/** A status's role (its tone's), and its colour. */
export const statusRole = (s: Status): Role => toneRole[statuses[s].tone]
export const statusInk = (s: Status): RGBA => ink(statusRole(s))

/** The cursor's colour and attributes: the focus role, bold in 256 colours, reverse video in 16 and none. */
export const cursor = (): { readonly fg: RGBA; readonly attributes: number } => focus()

/** A mark's attribute (a marked row is underlined, in every depth, so it never rests on colour alone). */
export const MARKED = TextAttributes.UNDERLINE

/** The depth the theme draws in now. */
export const depth = (): ColourMode => colourMode()
