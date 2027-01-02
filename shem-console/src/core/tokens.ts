/**
 * The design tokens: the console's one look, as data both hosts read (ticket 194; the mocks' visual kit,
 * `console/mocks/kit/kit.css` and `console/mocks/web/app.css`, which map the Shem brand to an operator's tool). The
 * web host turns them into its stylesheet (`src/web/style.ts`); the terminal host maps the same semantic colours to
 * its palette indices and the same statuses to its glyphs, so both draw status from one table (the guide's "Status
 * and glyphs (both hosts, C41)").
 */

export const themes = ["dark", "light"] as const
export type Theme = typeof themes[number]

/** The semantic colours. The status hues (sage, rose, gold) are for status only, as the brand reserves them. */
export const colours = [
  "bg", "band", "surface", "surface2", "text", "text2", "muted",
  "clay", "claySoft", "clayFill", "sage", "sageFill", "rose", "roseFill", "gold", "goldFill",
  "line1", "line2", "line3"
] as const
export type Colour = typeof colours[number]

/** Each theme's colours: dark is the kit's warm ground, light its paper, with text at 4.5:1 or better. */
export const palette: { readonly [T in Theme]: { readonly [C in Colour]: string } } = {
  dark: {
    bg: "#0e0c0a", band: "#13110e", surface: "#171411", surface2: "#1d1915",
    text: "#f3ede4", text2: "#c9c0b4", muted: "#8f867a",
    clay: "#f08a5d", claySoft: "#ffb48f", clayFill: "#2a1a12",
    sage: "#9fc4a4", sageFill: "#16211a", rose: "#ef8f8f", roseFill: "#2a1515", gold: "#e9c27a", goldFill: "#262013",
    line1: "rgb(243 237 228 / 8%)", line2: "rgb(243 237 228 / 14%)", line3: "rgb(243 237 228 / 22%)"
  },
  light: {
    bg: "#f7f3ed", band: "#efe9e0", surface: "#fffdf9", surface2: "#f3ede4",
    text: "#1f1a15", text2: "#4a4038", muted: "#6b6156",
    clay: "#b4461d", claySoft: "#9c3a15", clayFill: "#f6e3d8",
    sage: "#285e33", sageFill: "#e3efe4", rose: "#b3261e", roseFill: "#f8e1df", gold: "#85570a", goldFill: "#f5ecd6",
    line1: "rgb(31 26 21 / 9%)", line2: "rgb(31 26 21 / 15%)", line3: "rgb(31 26 21 / 24%)"
  }
}

/** The kit's three faces, bundled in `src/web/fonts/` with their licences (SIL OFL 1.1). */
export const fonts = {
  serif: { family: "Instrument Serif", fallback: "ui-serif, Georgia, serif" },
  sans: { family: "Inter Variable", fallback: "ui-sans-serif, system-ui, sans-serif" },
  mono: { family: "JetBrains Mono Variable", fallback: "ui-monospace, monospace" }
} as const
export type Face = keyof typeof fonts

/** The type scale, in pixels: each step a face, a size, a weight and a line height. */
export const typeScale = {
  label: { face: "mono", size: 10.5, weight: 500, line: 1, tracking: "0.12em" },
  chip: { face: "mono", size: 11, weight: 500, line: 1, tracking: "0" },
  code: { face: "mono", size: 12.5, weight: 400, line: 1.5, tracking: "0" },
  body: { face: "sans", size: 13.5, weight: 400, line: 1.5, tracking: "0" },
  heading: { face: "sans", size: 14, weight: 600, line: 1.2, tracking: "-0.005em" },
  brand: { face: "serif", size: 21, weight: 400, line: 1, tracking: "-0.01em" },
  title: { face: "serif", size: 30, weight: 400, line: 1.05, tracking: "-0.02em" },
  /** An identifier set large (an actor's key in its detail's headline): mono, as the kit sets every identifier. */
  identifier: { face: "mono", size: 22, weight: 600, line: 1, tracking: "-0.02em" }
} as const satisfies Record<string, { readonly face: Face; readonly size: number; readonly weight: number; readonly line: number; readonly tracking: string }>

/**
 * Which face each kind of text takes: the serif only for display words (the brand, a type's name in a headline),
 * mono for every identifier (keys, handles, crumbs, table cells, key caps), sans for prose.
 */
export const faceOf = { display: "serif", identifier: "mono", key: "mono", prose: "sans" } as const satisfies Record<string, Face>

/**
 * A key hint (`enter open`) as each host draws it, the kit's key cap: on the web a `kbd` chip (mono, the raised
 * surface, a heavier bottom edge, the key radius) and the label in muted; in the terminal, which has no chip, the
 * mocks' form, the key bold in the default colour and the label in muted.
 */
export const keyCap = {
  web: { face: faceOf.key, size: typeScale.chip.size, ground: "surface2", ink: "text2", edge: "line3", radius: "key", label: "muted" },
  terminal: { bold: true, label: "muted" }
} as const satisfies {
  readonly web: { readonly face: Face; readonly size: number; readonly ground: Colour; readonly ink: Colour; readonly edge: Colour; readonly radius: string; readonly label: Colour }
  readonly terminal: { readonly bold: boolean; readonly label: Tone }
}

/** The spacing steps, in pixels. */
export const space = { 0: 0, 1: 2, 2: 4, 3: 6, 4: 8, 5: 10, 6: 12, 7: 14, 8: 16, 9: 24 } as const

/** Corner radii, in pixels. */
export const radius = { key: 6, sm: 10, lg: 16, pill: 999 } as const

/** The frame's fixed sizes, in pixels (guide, The frame: a 48px top bar, a 28px status bar); the sidebar's width,
 *  and narrow, and the agent panel's, which the web's Actors list counts off its room (ticket 422). */
export const frame = { top: 48, status: 28, row: 36, sidebar: 220, sidebarNarrow: 180, agent: 400 } as const

/** The dialog shell's two widths, in pixels (ticket 208; ticket 194's "dialog shell (two widths)"): a write's dialog,
 *  and the wide form for one with a long preview. */
export const dialogWidth = { normal: 560, wide: 760 } as const

/** The focus ring: a gap of the ground, then the ring in clay (the kit's `--focus`). */
export const focus = { gap: 2, width: 2, colour: "clay", opacity: 0.7 } as const satisfies { readonly colour: Colour } & Record<string, unknown>

/** The colours a status may take (guide: clay for focus and live, sage ok, rose defect, gold caution, muted). */
export const tones = ["clay", "sage", "rose", "gold", "muted"] as const satisfies ReadonlyArray<Colour>
export type Tone = typeof tones[number]

/**
 * Every status the console shows, its word, its glyph on each host and its tone: the guide's table (Status and
 * glyphs), and the first slice's live indicator, connection and call ends. The copy writes the web's glyph; the
 * terminal's renderer maps it (`terminalText`).
 */
export const statuses = {
  ok: { word: "ok", web: "✓", terminal: "✓", tone: "sage" },
  defect: { word: "defect", web: "✗", terminal: "✘", tone: "rose" },
  error: { word: "error", web: "✗", terminal: "✘", tone: "rose" },
  unreadable: { word: "unreadable", web: "!", terminal: "!", tone: "rose" },
  caution: { word: "caution", web: "◆", terminal: "◆", tone: "gold" },
  active: { word: "active", web: "●", terminal: "●", tone: "clay" },
  // (the web's idle glyph is the hollow bullet, not the separator `·`, so a chip it leads never starts with what
  //  reads as a separator; the terminal keeps `·`: decision 1109, ticket 424)
  idle: { word: "idle", web: "◦", terminal: "·", tone: "muted" },
  fork: { word: "fork", web: "⑂", terminal: "↪", tone: "clay" },
  held: { word: "held", web: "⏸", terminal: "‖", tone: "gold" },
  paused: { word: "paused", web: "⏸", terminal: "‖", tone: "gold" },
  waiting: { word: "waiting", web: "◷", terminal: "◷", tone: "gold" },
  note: { word: "note", web: "⚠", terminal: "⚠", tone: "gold" },
  stopped: { word: "stopped", web: "■", terminal: "■", tone: "muted" },
  interrupted: { word: "interrupted", web: "■", terminal: "■", tone: "muted" },
  gone: { word: "gone", web: "○", terminal: "○", tone: "muted" },
  live: { word: "live", web: "●", terminal: "●", tone: "clay" },
  tailPaused: { word: "paused", web: "○", terminal: "○", tone: "muted" },
  stale: { word: "stale", web: "◐", terminal: "◐", tone: "gold" },
  connecting: { word: "connecting", web: "◌", terminal: "◌", tone: "muted" },
  connected: { word: "connected", web: "●", terminal: "●", tone: "sage" },
  /** An events stream that ended, asked again with backoff: `lost` only once the tries run out (ticket 559). */
  reconnecting: { word: "reconnecting", web: "◌", terminal: "◌", tone: "gold" },
  lost: { word: "lost", web: "✗", terminal: "✘", tone: "rose" },
  /** The states every screen handles (ticket 338; guide, States every screen handles): loading, unsupported, empty
   *  (an error is `error`). */
  loading: { word: "loading", web: "◌", terminal: "◌", tone: "muted" },
  unsupported: { word: "unsupported", web: "⊘", terminal: "⊘", tone: "gold" },
  empty: { word: "empty", web: "∅", terminal: "∅", tone: "muted" }
} as const satisfies Record<string, { readonly word: string; readonly web: string; readonly terminal: string; readonly tone: Tone }>
export type Status = keyof typeof statuses

/** A status as the copy writes it: the web's glyph and the word (`✓ ok`). */
export const mark = (s: Status): string => `${statuses[s].web} ${statuses[s].word}`

/**
 * The terminal's palette index for each tone (guide, The frame, TUI: palette indices, so the user's theme applies):
 * the ANSI green, red and yellow for sage, rose and gold, bright black for muted, and the 256-colour clay (173,
 * #d7875f) for clay, which the 16 ANSI colours lack.
 */
export const terminalIndex: { readonly [T in Tone]: number } = { clay: 173, sage: 2, rose: 1, gold: 3, muted: 8 }

const toTerminal = new Map<string, string>(
  Object.values(statuses).filter((s) => s.web !== s.terminal).map((s) => [s.web, s.terminal] as const)
)

/** Copy as the terminal draws it: each web glyph that common monospace fonts lack, or confuse, swapped for its own. */
export const terminalText = (text: string): string => {
  let out = ""
  for (const ch of text) out += toTerminal.get(ch) ?? ch
  return out
}
