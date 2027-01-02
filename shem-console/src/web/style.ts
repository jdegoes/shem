/**
 * The web host's stylesheet, written from the design tokens (`src/core/tokens.ts`): the colours of both themes,
 * following the system's colour scheme, the type scale, spacing, radii and the focus ring as custom properties, the
 * bundled faces (`/fonts/...`, served by the backend from `src/web/fonts/`; no request leaves loopback), a class per
 * status, and the first slice's frame, list, detail and tail. Served as `/console.css` and linked from the page:
 * effect/ui/html leaves static CSS to a stylesheet link (`HtmlHead.style` is for CSS a render computes), and the
 * views add only class names (`Element.class`).
 */
import { EVENT_WANT_MAX } from "../core/events.ts"
import { WANT_MOST } from "../core/invocations.ts"
import { COL_MOST } from "../core/screens.ts"
import { type Colour, colours, dialogWidth, faceOf, focus, fonts, frame, keyCap, palette, radius, space, statuses, type Theme, typeScale } from "../core/tokens.ts"

/** The bundled font files, each beside its licence in `src/web/fonts/`. */
export const fontFiles = [
  { file: "instrument-serif-latin-400-normal.woff2", face: "serif", style: "normal", weight: "400" },
  { file: "instrument-serif-latin-400-italic.woff2", face: "serif", style: "italic", weight: "400" },
  { file: "inter-latin-wght-normal.woff2", face: "sans", style: "normal", weight: "100 900" },
  { file: "jetbrains-mono-latin-wght-normal.woff2", face: "mono", style: "normal", weight: "100 800" }
] as const

/** The licence shipped with each face. */
export const fontLicences = ["LICENSE-instrument-serif", "LICENSE-inter", "LICENSE-jetbrains-mono"] as const

const kebab = (name: string) => name.replace(/([a-z])([A-Z0-9])/g, "$1-$2").toLowerCase()
const vars = (theme: Theme) => colours.map((c) => `--${kebab(c)}: ${palette[theme][c]};`).join(" ")
const v = (c: Colour) => `var(--${kebab(c)})`

const faces = fontFiles.map((f) =>
  `@font-face { font-family: "${fonts[f.face].family}"; src: url("/fonts/${f.file}") format("woff2"); font-style: ${f.style}; font-weight: ${f.weight}; font-display: swap; }`
).join("\n")

// (until #194's glyph subset: ✗ ⑂ ⏸ from a text face the system has, never an emoji; local() fetches nothing)
const glyphs = `@font-face { font-family: "Shem Glyphs"; src: local("Menlo"), local("Menlo-Regular"), local("DejaVu Sans Mono"), local("Consolas"); unicode-range: U+2717; }
@font-face { font-family: "Shem Glyphs"; src: local("Apple Symbols"), local("Arial Unicode MS"), local("DejaVu Sans"), local("Segoe UI Symbol"); unicode-range: U+2442; }
@font-face { font-family: "Shem Glyphs"; src: local("STIX Two Math"), local("STIXTwoMath-Regular"), local("DejaVu Sans"), local("Segoe UI Symbol"); unicode-range: U+23F8-23F9; }`

const scale = Object.entries(typeScale).map(([name, t]) =>
  `--type-${name}: ${t.weight} ${t.size}px/${t.line} var(--${t.face}); --track-${name}: ${t.tracking};`).join(" ")
const steps = Object.entries(space).map(([k, px]) => `--space-${k}: ${px}px;`).join(" ")
const radii = Object.entries(radius).map(([k, px]) => `--radius-${k}: ${px}px;`).join(" ")
const family = (f: keyof typeof fonts) => `"Shem Glyphs", "${fonts[f].family}", ${fonts[f].fallback}`
const type = (name: keyof typeof typeScale) => `font: var(--type-${name}); letter-spacing: var(--track-${name});`

const statusClasses = Object.entries(statuses).map(([s, t]) => `.s-${s} { color: ${v(t.tone)}; }`).join("\n")

export const stylesheet = `${faces}
${glyphs}
:root { color-scheme: dark light; ${vars("dark")}
  --serif: "${fonts.serif.family}", ${fonts.serif.fallback}; --sans: ${family("sans")}; --mono: ${family("mono")};
  ${scale} ${steps} ${radii} --top-h: ${frame.top}px; --status-h: ${frame.status}px; --row-h: ${frame.row}px;
  --focus: 0 0 0 ${focus.gap}px ${v("bg")}, 0 0 0 ${focus.gap + focus.width}px color-mix(in srgb, ${v(focus.colour)} ${focus.opacity * 100}%, transparent); }
@media (prefers-color-scheme: light) { :root { color-scheme: light; ${vars("light")} } }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; scroll-behavior: auto !important; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; height: 100%; background: ${v("bg")}; color: ${v("text")}; ${type("body")} -webkit-font-smoothing: antialiased; }
:focus-visible { outline: none; box-shadow: var(--focus); }
::selection { background: color-mix(in srgb, ${v("clay")} 35%, transparent); }
kbd { font: 500 ${keyCap.web.size}px/1.5 var(--${keyCap.web.face}); border: 1px solid ${v(keyCap.web.edge)}; border-bottom-width: 2px; border-radius: var(--radius-${keyCap.web.radius}); padding: 0 var(--space-2); color: ${v(keyCap.web.ink)}; background: ${v(keyCap.web.ground)}; white-space: nowrap; }
.keys { display: flex; gap: var(--space-8); align-items: center; margin: 0; padding: 0; list-style: none; }
.kh { display: inline-flex; gap: var(--space-3); align-items: center; color: ${v(keyCap.web.label)}; white-space: nowrap; }
.id { ${type("identifier")} font-family: var(--${faceOf.identifier}); }
${statusClasses}
.frame { display: grid; grid-template-rows: var(--top-h) minmax(0, 1fr) var(--status-h); height: 100vh; }
.topbar { display: flex; align-items: center; gap: var(--space-6); padding: 0 var(--space-7) 0 var(--space-8); background: ${v("band")}; border-bottom: 1px solid ${v("line2")}; min-width: 0; white-space: nowrap; position: relative; }
.brand { ${type("brand")} }
.grow { flex: 1; }
.switcher { display: flex; align-items: center; gap: var(--space-3); }
.conn { display: inline-flex; align-items: center; gap: var(--space-3); ${type("chip")} padding: var(--space-2) var(--space-4); border: 1px solid ${v("line2")}; border-radius: var(--radius-pill); background: ${v("surface")}; }
.conn .name { color: ${v("text")}; }
.conn .band { width: 4px; height: 14px; border-radius: 2px; background: ${v("clay")}; }
.conn.production .band { background: ${v("rose")}; }
.conn .prod { color: ${v("rose")}; } .conn .lock { color: ${v("gold")}; }
.switcher a.other { ${type("chip")} color: ${v("muted")}; }
.connection { ${type("chip")} padding: var(--space-2) var(--space-4); border: 1px solid ${v("line2")}; border-radius: var(--radius-pill); background: ${v("surface")}; display: inline-flex; min-width: 0; flex: 0 1 auto; overflow: hidden; }
.connection .word { flex: none; }
.connection .why { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.crumbs { font: 500 12.5px/1 var(--mono); color: ${v("muted")}; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.crumbs ol { display: flex; gap: var(--space-3); margin: 0; padding: 0; list-style: none; }
.crumbs li + li::before { content: "›"; margin-right: var(--space-3); color: ${v("muted")}; }
.crumbs a { color: ${v("text2")}; text-decoration: none; } .crumbs a:hover { text-decoration: underline; }
.crumbs [aria-current] { color: ${v("text")}; }
button.search, button.agent-btn, button.avatar, button.more { font: 500 12px/1 var(--sans); color: ${v("text2")}; background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-key); padding: var(--space-3) var(--space-5); cursor: pointer; display: inline-flex; gap: var(--space-3); align-items: center; }
button.agent-btn[aria-pressed=true] { border-color: ${v("clay")}; color: ${v("text")}; }
button.avatar { border-radius: var(--radius-pill); width: 30px; height: 30px; justify-content: center; padding: 0; ${type("chip")} }
.live { ${type("chip")} margin: 0; }
.menuwrap { position: relative; }
.menu { position: absolute; right: 0; top: 36px; z-index: 20; min-width: 240px; display: flex; flex-direction: column; gap: var(--space-4); padding: var(--space-6); background: ${v("surface2")}; border: 1px solid ${v("line3")}; border-radius: var(--radius-sm); white-space: normal; }
.menu p { margin: 0; color: ${v("text2")}; } .menu p:first-child { color: ${v("text")}; font-weight: 600; }
.body { display: grid; grid-template-columns: ${frame.sidebar}px minmax(0, 1fr) auto; min-height: 0; position: relative; }
.nosidebar .body { grid-template-columns: 0 minmax(0, 1fr) auto; }
.sidebar { border-right: 1px solid ${v("line1")}; background: ${v("band")}; overflow: auto; padding: var(--space-6) var(--space-4); }
.sidebar ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-1); }
.sidebar .nav { display: flex; align-items: center; gap: var(--space-4); padding: var(--space-3) var(--space-5); border-radius: var(--radius-key); color: ${v("text2")}; text-decoration: none; font: 500 13px/1.3 var(--sans); }
.sidebar .sub .nav { padding-left: var(--space-9); font: 400 12.5px/1.3 var(--mono); }
.sidebar .nav.on { background: ${v("clayFill")}; color: ${v("text")}; }
.sidebar .nav.off { color: ${v("muted")}; }
.sidebar .label { flex: 1; }
.sidebar .count { ${type("chip")} color: ${v("muted")}; }
/* (decision 1136: the counts' age, beneath Actors, where no stream keeps them current) */
.sidebar .nav:has(.age) { flex-wrap: wrap; }
.sidebar .nav .age { flex-basis: 100%; ${type("chip")} color: ${v("muted")}; }
.t-clay { color: ${v("clay")}; } .t-sage { color: ${v("sage")}; } .t-rose { color: ${v("rose")}; } .t-gold { color: ${v("gold")}; } .t-muted { color: ${v("muted")}; }
.agentpanel { width: ${frame.agent}px; border-left: 1px solid ${v("line2")}; background: ${v("surface")}; padding: var(--space-8); overflow: auto; }
.agentpanel h2 { ${type("heading")} margin: 0 0 var(--space-6); }
.agentpanel.overlay { position: absolute; right: 0; top: 0; bottom: 0; z-index: 10; box-shadow: -8px 0 24px rgb(0 0 0 / 35%); }
main.split { display: grid; gap: 0; grid-template-rows: minmax(0, 1fr); }
${Array.from({ length: 10 }, (_, i) => 30 + i * 5).map((p) => `main.split.pane-${p} { grid-template-columns: minmax(0, ${100 - p}fr) 6px minmax(0, ${p}fr); }`).join("\n")}
.sep { cursor: col-resize; background: ${v("line1")}; margin: 0 var(--space-3); border-radius: 3px; }
.sep:hover, .sep:focus-visible { background: ${v("clay")}; }
.pane { min-width: 0; overflow: hidden; }
/* (beside the detail, the list shrinks to its column: a fixed table at the column's width, its narrow columns sized to
   their words and the key taking the rest, cut with …; nothing of it runs under the detail, ticket 195) */
main.split > section { min-width: 0; }
main.split table.grid { table-layout: fixed; }
main.split table.grid th, main.split table.grid td { overflow: hidden; text-overflow: ellipsis; max-width: none; }
.narrow .body { grid-template-columns: ${frame.sidebarNarrow}px minmax(0, 1fr) 0; }
.narrow.nosidebar .body { grid-template-columns: 0 minmax(0, 1fr) 0; }
.narrow .topbar { gap: var(--space-4); }
.narrow .menu .crumbs { white-space: normal; }
.agent-open .agentpanel { display: block; }
main { overflow: hidden; padding: var(--space-8) var(--space-8) 0; }
main > section { display: flex; flex-direction: column; gap: var(--space-5); min-height: 0; }
.bar { display: flex; align-items: center; gap: var(--space-6); ${type("chip")} color: ${v("muted")}; min-height: 22px; }
.banner { ${type("chip")} color: ${v("claySoft")}; background: ${v("clayFill")}; border: 1px solid color-mix(in srgb, ${v("clay")} 35%, transparent); border-radius: var(--radius-pill); padding: var(--space-2) var(--space-5); margin: 0; }
.stale { ${type("chip")} color: ${v("gold")}; margin: 0; }
.count, .caption { ${type("chip")} color: ${v("muted")}; margin: 0; }
.overview { overflow: auto; }
.overview .headline { ${type("title")} margin: 0; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: var(--space-6); }
.card { background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-lg); padding: var(--space-6) var(--space-7); display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; }
.card[data-card=defects] { grid-column: 1 / -1; }
.card h3 { margin: 0; font: 600 13px/1.2 var(--sans); color: ${v("text")}; }
.cardnote { margin: 0; color: ${v("text2")}; ${type("chip")} }
.card .num { text-align: right; font-family: var(--mono); }
.card .command { margin: 0; overflow-wrap: anywhere; }
.card .actions { display: flex; gap: var(--space-4); }
.card .actions button { font: 500 12px/1 var(--sans); color: ${v("text")}; background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-key); padding: var(--space-3) var(--space-5); cursor: pointer; }
.card .actions button.primary { border-color: ${v("clay")}; }
.card .actions button[disabled] { color: ${v("muted")}; cursor: default; }
.placeholder { color: ${v("text2")}; margin: 0; padding: var(--space-8); background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-lg); }
/* (ticket 441: the cells' face, measured: an unseen run of zeros, out of the flow, in the table's font) */
.cellprobe { position: absolute; visibility: hidden; pointer-events: none; white-space: pre; font: 400 12.5px/1 var(--mono); }
.cellprobe::before { content: attr(data-probe); }
/* (ticket 439: the headers' face, as table.grid th draws it, so the fit counts a header's characters in it) */
.headprobe { position: absolute; visibility: hidden; pointer-events: none; white-space: pre; ${type("label")} text-transform: uppercase; }
.headprobe::before { content: attr(data-probe); }
table.grid { width: 100%; border-collapse: separate; border-spacing: 0; background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); overflow: hidden; font: 400 12.5px/1 var(--mono); }
table.grid th { text-align: left; ${type("label")} text-transform: uppercase; color: ${v("muted")}; padding: 11px var(--space-6); border-bottom: 1px solid ${v("line2")}; white-space: nowrap; }
table.grid td { padding: 0 var(--space-6); height: var(--row-h); border-bottom: 1px solid ${v("line1")}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 40ch; color: ${v("text")}; }
table.grid tbody tr:last-child td { border-bottom: 0; }
table.grid tr.cursor td { background: ${v("clayFill")}; }
table.grid tr.cursor td:first-child { box-shadow: inset 2px 0 0 ${v("clay")}; }
table.grid tr.s-ok td:last-child { color: ${v("sage")}; } table.grid tr.s-defect td:last-child { color: ${v("rose")}; }
.detail-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--space-5); margin: 0; }
.title { ${type("title")} margin: 0 var(--space-4) 0 0; display: flex; align-items: baseline; gap: var(--space-5); flex-wrap: nowrap; min-width: 0; max-width: 100%; }
/* (a long key is cut with …, on one line; the heading's title and its text keep the whole key) */
.title .id { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.title .type { flex: none; }
.title .type { font-family: var(--${faceOf.display}); }
.fact { ${type("chip")} padding: var(--space-2) var(--space-4); border: 1px solid ${v("line2")}; border-radius: var(--radius-pill); color: ${v("text2")}; }
.fact.s-unreadable { color: ${v("rose")}; background: ${v("roseFill")}; }
/* (the tab strip wraps onto a second row where the pane is too narrow for it, so every tab stays wholly in the
   pane at every width: decision 1108, ticket 424) */
.tabs { display: flex; flex-wrap: wrap; gap: var(--space-3); border-bottom: 1px solid ${v("line2")}; }
.tabs [role=tab] { white-space: nowrap; background: none; border: 0; border-bottom: 2px solid transparent; padding: var(--space-4) var(--space-5); font: 500 13px/1 var(--sans); color: ${v("muted")}; cursor: pointer; }
.tabs [role=tab][aria-selected=true] { color: ${v("text")}; border-bottom-color: ${v("clay")}; }
.state { margin: 0; padding: var(--space-6) var(--space-8); font: 400 12.5px/1.6 var(--mono); background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); overflow: hidden; }
/* (Connect, ticket 197: the cards and the pane side by side, the pane below them under the narrow fold; the screen
   scrolls, and every card and cell wraps or is cut inside its own column, never under the other) */
.switcher a.to-connect { color: ${v("text2")}; }
main > section.connect { overflow: auto; padding-bottom: var(--space-8); }
.connect-head h1 { font: 500 26px/1.2 var(--${faceOf.display}); margin: var(--space-2) 0 var(--space-3); }
.connect .eyebrow { ${type("label")} text-transform: uppercase; color: ${v("muted")}; margin: 0; }
.connect .lede, .connect .hint { color: ${v("text2")}; margin: 0; overflow-wrap: anywhere; }
.connect .hint { ${type("chip")} color: ${v("muted")}; }
.connect-body { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: var(--space-8); align-items: start; }
.narrow .connect-body { grid-template-columns: minmax(0, 1fr); }
.connect-list, .connect-pane { display: flex; flex-direction: column; gap: var(--space-5); min-width: 0; }
.connect .card { background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-lg); padding: var(--space-6) var(--space-7); min-width: 0; overflow: hidden; }
.connect .found { display: flex; flex-wrap: wrap; gap: var(--space-5); align-items: center; justify-content: space-between; border-color: ${v("sage")}; }
.connect .found p { margin: 0; overflow-wrap: anywhere; min-width: 0; }
.pane-failed { border-color: ${v("rose")}; } .pane-older { border-color: ${v("gold")}; } .pane-map, .pane-form, .pane-wait { border-color: ${v("line2")}; }
.conns { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-4); }
/* (ticket 448: the swatch in a column of its own, every cell placed, so no text meets it; it is not the page's
   .band, the trouble band, whose padding drew it 26px wide over the name) */
.conn-card { display: grid; grid-template-columns: 4px minmax(0, 1fr) auto; column-gap: var(--space-5); row-gap: var(--space-2); align-items: baseline; }
.conn-card .swatch { grid-column: 1; grid-row: 1 / span 3; align-self: stretch; width: 4px; border-radius: 2px; background: ${v("clay")}; }
${["clay", "claySoft", "sage", "gold", "muted"].map((c) => `.swatch-${c} .swatch { background: ${v(c as never)}; }`).join(" ")}
.conn-card .name { grid-column: 2; grid-row: 1; font: 500 14px/1.3 var(--sans); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.conn-card .tags { grid-column: 3; grid-row: 1; display: flex; gap: var(--space-3); justify-content: flex-end; }
/* (the tags are chips: the top bar's connection's type and padding) */
.conn-card .badge { ${type("chip")} color: ${v("muted")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-pill); padding: var(--space-2) var(--space-4); white-space: nowrap; }
/* (the tags' flex row places it now; the chip for the connection in use reads in the text colour, edged in clay) */
.conn-card .badge.current { color: ${v("text")}; border-color: ${v("clay")}; }
.conn-card .detail { grid-row: 2; } .conn-card .meta { grid-row: 3; }
.conn-card .detail, .conn-card .meta { grid-column: 2 / span 2; font: 400 12px/1.4 var(--mono); color: ${v("text2")}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.conn-card .meta { color: ${v("muted")}; }
.conn-card.new { grid-template-columns: minmax(0, 1fr); border-style: dashed; }
.conn-card.new .name, .conn-card.new .detail { grid-column: 1; }
.conn-card.cursor { border-color: ${v("clay")}; background: ${v("clayFill")}; }
.connect .card h2 { ${type("heading")} margin: 0 0 var(--space-4); display: flex; gap: var(--space-5); align-items: baseline; flex-wrap: wrap; min-width: 0; }
.connect .card h2 .id { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; max-width: 100%; color: ${v("text2")}; }
.connect .card h3 { ${type("label")} text-transform: uppercase; color: ${v("muted")}; margin: var(--space-6) 0 var(--space-3); }
.connect .mark { color: ${v("gold")}; text-transform: none; }
.caps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-2); }
.cap { display: grid; grid-template-columns: 1.5ch minmax(8ch, 12ch) minmax(0, 1fr); gap: var(--space-4); align-items: baseline; font: 400 12.5px/1.5 var(--sans); min-width: 0; }
.writes .cap { grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; }
.cap.reader { color: ${v("gold")}; }
.cap .g { color: ${v("muted")}; } .cap.t-on .g { color: ${v("sage")}; }
.cap .val { min-width: 0; overflow-wrap: anywhere; color: ${v("text2")}; }
.cap .val .sub { display: block; color: ${v("muted")}; ${type("chip")} }
.connect .details { margin: var(--space-4) 0; padding: var(--space-5); font: 400 12px/1.5 var(--mono); background: ${v("band")}; border-radius: var(--radius-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
.connect .row-flex { display: flex; flex-wrap: wrap; gap: var(--space-5); align-items: center; margin-top: var(--space-6); }
.connect .btn { font: 500 13px/1 var(--sans); padding: var(--space-4) var(--space-6); border-radius: var(--radius-key); border: 1px solid ${v("line2")}; background: ${v("band")}; color: ${v("text")}; cursor: pointer; }
.connect .btn.primary { background: ${v("clay")}; border-color: ${v("clay")}; color: ${v("bg")}; }
.connect .field { display: flex; flex-direction: column; gap: var(--space-2); margin-top: var(--space-5); min-width: 0; }
.connect .field .label, .connect .choice .label { ${type("label")} text-transform: uppercase; color: ${v("muted")}; }
.connect .field input { font: 400 13px/1 var(--mono); color: ${v("text")}; background: ${v("band")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-key); padding: var(--space-4); min-width: 0; width: 100%; }
.connect .choice { display: flex; flex-wrap: wrap; gap: var(--space-3); align-items: center; margin-top: var(--space-5); }
.connect .choice .label { flex-basis: 100%; }
.connect .opt, .connect .switch { font: 500 12.5px/1 var(--sans); padding: var(--space-3) var(--space-5); border-radius: var(--radius-pill); border: 1px solid ${v("line2")}; background: none; color: ${v("text2")}; cursor: pointer; }
.connect .opt[aria-pressed=true], .connect .switch[aria-checked=true] { border-color: ${v("clay")}; color: ${v("text")}; background: ${v("clayFill")}; }
.connect .toggle { flex-direction: row; align-items: center; gap: var(--space-5); flex-wrap: wrap; }
.connect .error { color: ${v("rose")}; margin: var(--space-5) 0 0; overflow-wrap: anywhere; }
.connect .busy, .connect .tested { color: ${v("text2")}; margin: var(--space-5) 0 0; }
.note-pin { display: flex; flex-wrap: wrap; gap: var(--space-4); align-items: baseline; padding: var(--space-4) var(--space-6); border-left: 2px solid ${v("gold")}; background: ${v("band")}; border-radius: var(--radius-sm); min-width: 0; }
.note-pin .label { ${type("label")} text-transform: uppercase; color: ${v("gold")}; }
.note-pin .text { overflow-wrap: anywhere; min-width: 0; }
.note-pin .meta { ${type("chip")} color: ${v("muted")}; }
/* (the status bar drops what does not fit, whole and by priority, never cut: each part is one line of the bar's
   height, and a part that does not fit wraps to a second line the bar hides. Its facts come first, then "? keys",
   and the key hints, which go first, one at a time from the last) */
.statusbar { display: flex; align-items: center; height: 28px; padding: 0 var(--space-7); border-top: 1px solid ${v("line1")}; background: ${v("band")}; ${type("chip")} color: ${v("muted")}; white-space: nowrap; overflow: hidden; }
.statusbar .sb { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-content: flex-start; column-gap: var(--space-8); row-gap: 0; height: 28px; overflow: hidden; }
.statusbar .sb > * { height: 28px; display: flex; align-items: center; flex: none; margin: 0; }
.statusbar .kq { order: 3; }
.statusbar .sb > .note { flex: 0 1 auto; min-width: 0; display: block; line-height: 28px; }
.statusbar .hints { order: 2; flex: 1 1 0; min-width: 0; flex-wrap: wrap; align-content: flex-start; row-gap: 0; overflow: hidden; }
.statusbar .hints .kh { height: 28px; }
.statusbar .job, .statusbar .sb-conn, .statusbar .updated, .statusbar .kq { white-space: nowrap; }
.statusbar p { margin: 0; }
.note { overflow: hidden; text-overflow: ellipsis; }
/* (the Actors screen, ticket 200: the query bar, saved views and copy link, the columns, marks, the bulk bar and the
   cost notice; each part keeps to the list's column, beside the detail too) */
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.btn { font: 500 12.5px/1 var(--sans); color: ${v("text2")}; background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-key); height: 30px; padding: 0 var(--space-6); cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; gap: var(--space-3); flex: none; }
.btn:hover { border-color: ${v("line3")}; color: ${v("text")}; }
.btn.sm { height: 26px; padding: 0 var(--space-5); font-size: 12px; }
.btn.primary { background: ${v("clay")}; border-color: ${v("clay")}; color: ${v("bg")}; }
.btn.quiet { background: transparent; border-color: transparent; color: ${v("text2")}; }
.qbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-4); min-width: 0; }
.qbox { flex: 1 1 16ch; min-width: 0; display: flex; align-items: center; gap: var(--space-4); height: 36px; padding: 0 var(--space-4) 0 var(--space-5); background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); margin: 0; }
.qbox:focus-within { border-color: color-mix(in srgb, ${v("clay")} 55%, transparent); }
.qbox.err { border-color: color-mix(in srgb, ${v("rose")} 55%, transparent); }
.qbox .slash { display: inline-flex; color: ${v("clay")}; }
.qbox input { flex: 1; min-width: 0; background: transparent; border: 0; outline: none; color: ${v("text")}; font: 500 13px/1 var(--mono); text-overflow: ellipsis; }
.qbox input:focus-visible { box-shadow: none; }
.saveform, .colform { display: flex; align-items: center; gap: var(--space-3); min-width: 0; margin: 0; }
.saveform input, .colform input { min-width: 0; width: 18ch; height: 26px; font: 500 12px/1 var(--mono); color: ${v("text")}; background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-key); padding: 0 var(--space-4); }
.qerr { margin: 0; color: ${v("rose")}; ${type("chip")} }
.qerr .caret { margin: 0; font: 500 13px/1 var(--mono); color: ${v("rose")}; overflow: hidden; }
.qerr p, .where, .notserved, .listnote, .sortedby, .byhand, .hiddencols { margin: 0; ${type("chip")} color: ${v("muted")}; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.where.t-gold { color: ${v("gold")}; }
.listnote { color: ${v("text2")}; }
.bar { flex-wrap: wrap; min-width: 0; }
/* (ticket 458: the sort note follows the count it reads with, beside it or, wrapped, under its left edge) */
.barnote { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2) var(--space-5); min-width: 0; }
table.actgrid th .sorter { all: unset; cursor: pointer; }
table.actgrid th .sorter:focus-visible { box-shadow: var(--focus); }
table.actgrid th .statecol { display: inline-flex; gap: var(--space-2); align-items: center; text-transform: none; }
table.actgrid th .x { all: unset; cursor: pointer; color: ${v("muted")}; padding: 0 var(--space-1); }
table.grid tr.marked td { background: ${v("clayFill")}; }
table.grid tr.marked td.c-mark { color: ${v("clay")}; }
table.actgrid td.c-mark, table.actgrid th.c-mark { width: calc(2ch + 2 * var(--space-6)); }
.more { display: flex; align-items: center; gap: var(--space-5); }
.bulk { align-self: center; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-3) var(--space-3) var(--space-3) var(--space-6); border-radius: var(--radius-pill); background: ${v("surface2")}; border: 1px solid ${v("line3")}; max-width: 100%; }
.bulk .n { font: 600 12.5px/1 var(--mono); color: ${v("claySoft")}; margin-right: var(--space-4); }
.bulk .all { ${type("chip")} color: ${v("gold")}; margin: 0 var(--space-4); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bulk .btn { background: transparent; border-color: transparent; }
.costask { display: flex; flex-direction: column; gap: var(--space-5); padding: var(--space-8); background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-lg); max-width: 72ch; }
.costask .eyebrow { margin: 0; ${type("label")} text-transform: uppercase; }
.costask .sec { margin: 0; ${type("heading")} }
.costask .dim { margin: 0; color: ${v("text2")}; }
.costask .row { display: flex; gap: var(--space-4); }
.compare { display: flex; flex-direction: column; gap: var(--space-5); min-width: 0; }
table.cmpgrid { table-layout: fixed; }
table.cmpgrid th:first-child, table.cmpgrid td:first-child { width: calc(2ch + 2 * var(--space-6)); }
table.cmpgrid tr.differs td { color: ${v("gold")}; }
.sidebar .views { margin-top: var(--space-8); }
.sidebar .navlabel { margin: 0 0 var(--space-3); padding: 0 var(--space-5); ${type("label")} text-transform: uppercase; color: ${v("muted")}; }
/* (beside the detail, the Actors table keeps the mark, type, key, turn, the state columns and the sort column (the
   core's besideHeads, decisions 1014 and 1016): the columns no connection serves yet, the mode and last activity
   wait for full width; the key takes the rest, cut with …) */
table.actgrid th.sorted { color: ${v("text2")}; }
/* (ticket 422: full width, a fixed table of the columns the core's fitHeads kept for the card's room, each at the
   width it was counted at, the key taking the rest, cut with …; so no header runs past the card) */
table.actgrid { table-layout: fixed; }
table.actgrid th, table.actgrid td { overflow: hidden; text-overflow: ellipsis; max-width: none; }
/* (ticket 424: the widths are set on the table's columns, whose ch is the cells' monospace one, not the headers'
   label face, so a column of n cells holds n characters; and beside the detail the same widths hold, TYPE at its
   longest value, the key taking the rest: one rule, the core's; ticket 439: a state column as wide as its path's
   header, up to COL_MOST) */
${Array.from({ length: COL_MOST }, (_, i) => i + 1).map((n) => `table.actgrid col.w-${n} { width: calc(${n}ch + 2 * var(--space-6)); }`).join("\n")}
table.actgrid col.c-key { width: auto; }
/* (ticket 432: the Events table as the Actors list's, the columns the core's fitHeads kept for the card's room, each
   at the width it was counted at, set on its col by the view, the actor taking the rest, cut with …; and the rate
   apart from Pause) */
.evlive { display: flex; align-items: center; gap: var(--space-5); }
table.evgrid { table-layout: fixed; }
table.evgrid th, table.evgrid td { overflow: hidden; text-overflow: ellipsis; max-width: none; }
${Array.from({ length: Math.max(...Object.values(EVENT_WANT_MAX)) }, (_, i) => `table.evgrid col.w-${i + 1} { width: calc(${i + 1}ch + 2 * var(--space-6)); }`).join("\n")}
/* (ticket 415: the list's card takes the height main has, and its rows past the fold scroll inside it; main's own
   flex column gives it that height, and the split's one row the same beside the detail) */
main:not(.split) { display: flex; flex-direction: column; }
main > section.actors { overflow-y: auto; overflow-x: hidden; flex: 1 1 auto; }
/* (ticket 202: the actor detail's header, band, Golem ask and tab bodies) */
section.actor { display: flex; flex-direction: column; gap: var(--space-5); min-width: 0; }
.ad-title { display: flex; align-items: center; gap: var(--space-5); flex-wrap: wrap; width: 100%; min-width: 0; }
/* (ticket 458: the status, title and copy icon one line that never wraps; short of room, the key is cut with "…") */
.ad-name { display: flex; align-items: center; gap: var(--space-5); flex: 0 1 auto; min-width: 0; max-width: 100%; }
.ad-name > .title { margin-right: 0; }
.ad-name > .chip, .ad-name > .icon-btn { flex: none; }
.ad-acts { display: flex; gap: var(--space-3); margin-left: auto; flex-wrap: wrap; align-items: center; }
.chip.detail-status { ${type("chip")} padding: var(--space-2) var(--space-4); border: 1px solid ${v("line2")}; border-radius: var(--radius-pill); }
.chip .inspected { color: ${v("muted")}; }
.icon-btn { background: none; border: 0; color: ${v("muted")}; cursor: pointer; font: 400 14px/1 var(--sans); }
.btn.danger { color: ${v("rose")}; }
.morewrap { position: relative; }
.morewrap > summary { list-style: none; }
.morewrap:not([open]) > .menu { display: none; }
.morewrap > .menu { left: 0; right: auto; }
.morewrap .menu [aria-disabled=true] { color: ${v("muted")}; cursor: default; }
.ad-meta { display: flex; flex-wrap: wrap; gap: var(--space-8); margin: 0; width: 100%; }
.ad-meta .m { display: flex; flex-direction: column; gap: var(--space-2); }
.ad-meta dt { ${type("label")} text-transform: uppercase; color: ${v("muted")}; }
.ad-meta dd { margin: 0; font: 500 13px/1.4 var(--mono); color: ${v("text")}; }
.inspected-note { width: 100%; }
.band { width: 100%; padding: var(--space-5) var(--space-6); border-radius: var(--radius-sm); border: 1px solid ${v("line2")}; }
.band.t-rose { background: ${v("roseFill")}; } .band.t-gold { background: ${v("goldFill")}; }
.tabs .cnt { margin-left: var(--space-3); color: ${v("muted")}; font: 500 11px/1 var(--mono); }
.ask { display: flex; flex-direction: column; gap: var(--space-5); padding: var(--space-8); background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-lg); max-width: 72ch; }
.ask p { margin: 0; } .ask .eyebrow { ${type("label")} text-transform: uppercase; } .ask .muted { color: ${v("muted")}; }
.ask .acts { display: flex; gap: var(--space-4); }
.statusbar form { flex: 1; display: flex; }
.statusbar label { flex: 1; display: flex; gap: var(--space-4); align-items: center; color: ${v("text")}; }
/* (ticket 208: the dialog frame, a modal dialog on the tokens: the shell at two widths (the frame's dialog and its
   wide form), the rows, the guard's lines, the typed-confirmation field, the answer, the command and the actions) */
dialog.dlg { width: min(${dialogWidth.normal}px, calc(100vw - 2 * var(--space-9))); max-height: calc(100vh - 2 * var(--space-9)); overflow: auto; padding: 0; color: ${v("text")}; background: ${v("surface")}; border: 1px solid ${v("line3")}; border-radius: var(--radius-lg); box-shadow: 0 24px 64px rgb(0 0 0 / 45%); }
dialog.dlg.wide { width: min(${dialogWidth.wide}px, calc(100vw - 2 * var(--space-9))); }
dialog.dlg.production { border-top: 3px solid ${v("rose")}; }
dialog.dlg::backdrop { background: rgb(0 0 0 / 55%); }
.dlg-form { display: flex; flex-direction: column; gap: var(--space-5); padding: var(--space-8); margin: 0; }
.dlg-head { display: flex; flex-direction: column; gap: var(--space-2); }
/* (ticket 458: the frame's parts spaced as the form's own, so no label touches the part above it) */
.dlg-form > [data-part="frame"] { display: flex; flex-direction: column; gap: var(--space-5); }
.dlg-title { ${type("heading")} font-size: 16px; margin: 0; display: flex; flex-wrap: wrap; gap: var(--space-4); align-items: baseline; }
.dlg-title .chip { ${type("chip")} padding: var(--space-1) var(--space-4); border: 1px solid ${v("line2")}; border-radius: var(--radius-pill); }
.dlg-job, .dlg-hint, .dlg-expects { margin: 0; ${type("chip")} color: ${v("muted")}; }
.dlg-rows { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--space-2) var(--space-6); margin: 0; }
.dlg-row { display: contents; }
.dlg-rows dt { ${type("label")} text-transform: uppercase; color: ${v("muted")}; align-self: center; }
.dlg-rows dd { margin: 0; font: 500 12.5px/1.5 var(--mono); overflow-wrap: anywhere; }
.dlg-notes p { margin: 0; color: ${v("text2")}; }
.dlg-guard, .dlg-unguarded, .dlg-error, .dlg-disabled { margin: 0; }
.dlg-field { display: flex; flex-direction: column; gap: var(--space-2); }
.dlg-label { ${type("label")} text-transform: uppercase; color: ${v("muted")}; }
.dlg-field input { height: 32px; font: 500 13px/1 var(--mono); color: ${v("text")}; background: ${v("surface2")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-key); padding: 0 var(--space-5); }
.dlg-field input:disabled { background: transparent; border-style: dashed; cursor: default; }
.dlg-confirm input { border-color: color-mix(in srgb, ${v("clay")} 55%, transparent); }
.dlg-confirm input.mismatch { border-color: color-mix(in srgb, ${v("rose")} 55%, transparent); }
.dlg-answer { display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-5) var(--space-6); border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); }
.dlg-answer p { margin: 0; }
.dlg-answer.t-gold { background: ${v("goldFill")}; } .dlg-answer.t-rose { background: ${v("roseFill")}; } .dlg-answer.t-sage { background: ${v("sageFill")}; }
.dlg-next, .dlg-copy { display: flex; gap: var(--space-4); align-items: center; }
.dlg-command { display: flex; flex-direction: column; gap: var(--space-3); }
.dlg-command pre.code { margin: 0; padding: var(--space-5) var(--space-6); ${type("code")} background: ${v("band")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); white-space: pre-wrap; overflow-wrap: anywhere; color: ${v("text")}; }
.dlg-acts { display: flex; align-items: center; gap: var(--space-4); flex-wrap: wrap; }
.dlg-acts .keys { gap: var(--space-6); ${type("chip")} }
.btn[disabled] { color: ${v("muted")}; cursor: default; opacity: 0.7; }
/* (ticket 521, the shared toggle style: a selected toggle, pressed and so often disabled, reads as chosen, filled and
   in the text's own colour, wherever it is; ticket 458 did this for Invocations' alone) */
button[aria-pressed=true], button[aria-pressed=true][disabled], .btn[aria-pressed=true][disabled] { border-color: ${v("clay")}; background: ${v("clayFill")}; color: ${v("text")}; opacity: 1; }
.btn.primary.danger { background: ${v("rose")}; border-color: ${v("rose")}; color: ${v("bg")}; }
/* the Invocations tab (ticket 206): its cards, the sequence's lanes, the times' bars (a class per 2 %, no inline style) */
.invocations { display: flex; flex-direction: column; gap: var(--space-6); }
.invocations .degraded { margin: 0; padding-left: var(--space-7); display: flex; flex-direction: column; gap: var(--space-2); }
/* (ticket 497: the cards stack, each as wide as the tab; its tables are fitted to it, so none is cut: an identifier's
   cells wrap whole, a column that cannot fit is dropped and named) */
.invocations .cards { display: flex; flex-direction: column; gap: var(--space-6); min-width: 0; }
.invocations .frame-card { min-width: 0; }
.invocations table.grid { table-layout: fixed; }
.invocations table.grid td { max-width: none; }
.invocations table.grid td.wrap { white-space: normal; overflow-wrap: anywhere; text-overflow: clip; padding-top: var(--space-3); padding-bottom: var(--space-3); height: auto; }
.invocations table.grid td.right .btn { white-space: nowrap; }
.invocations tr[tabindex]:focus-visible { outline: 2px solid ${v("clay")}; outline-offset: -2px; }
${Array.from({ length: WANT_MOST }, (_, i) => i + 1).map((n) => `.invocations col.w-${n} { width: calc(${n}ch + 2 * var(--space-6)); }`).join("\n")}
/* (ticket 207: the Modes, Timers, Outbox, Graph and Agent tabs, laid out as Invocations is: stacked cards, fitted tables) */
.detailtab { display: flex; flex-direction: column; gap: var(--space-6); }
.detailtab .degraded { margin: 0; padding-left: var(--space-7); display: flex; flex-direction: column; gap: var(--space-2); }
.detailtab .cards { display: flex; flex-direction: column; gap: var(--space-6); min-width: 0; }
.detailtab .frame-card { border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); padding: var(--space-5) var(--space-6); background: ${v("surface")}; display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; }
.detailtab .frame-head { display: flex; align-items: center; gap: var(--space-5); flex-wrap: wrap; }
.detailtab .statics { display: grid; grid-template-columns: minmax(0, max-content) minmax(0, 1fr); gap: var(--space-3) var(--space-6); margin: 0; }
.detailtab .statics dt, .detailtab .statics dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.detailtab .statics .names { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-5); }
.detailtab .placeholder.t-gold { color: ${v("gold")}; } .detailtab .placeholder.t-rose { color: ${v("rose")}; }
.detailtab .frame-head .grow { flex: 1; }
.detailtab .seg { display: inline-flex; gap: var(--space-2); }
.detailtab table.grid { table-layout: fixed; }
.detailtab table.grid td { max-width: none; }
.detailtab table.grid td.wrap { white-space: normal; overflow-wrap: anywhere; text-overflow: clip; padding-top: var(--space-3); padding-bottom: var(--space-3); height: auto; }
.detailtab table.grid td.right .btn { white-space: nowrap; }
.detailtab tr.rowlink { cursor: pointer; }
${Array.from({ length: WANT_MOST }, (_, i) => i + 1).map((n) => `.detailtab col.w-${n} { width: calc(${n}ch + 2 * var(--space-6)); }`).join("\n")}
.detailtab .modechart, .detailtab .modepath { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-3); }
.detailtab .modechart .mode { ${type("chip")} padding: var(--space-3) var(--space-5); border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); align-self: flex-start; overflow-wrap: anywhere; max-width: 100%; }
.detailtab .modechart .mode.on { border-color: ${v("clay")}; background: ${v("clayFill")}; }
${[1, 2, 3, 4].map((d) => `.detailtab .modechart .d-${d} { margin-left: calc(${d} * var(--space-8)); }`).join("\n")}
.detailtab .transcript { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-4); }
.detailtab .msg { border-left: 2px solid ${v("line2")}; padding: var(--space-2) var(--space-5); cursor: pointer; min-width: 0; }
.detailtab .msg.cursor { border-left-color: ${v("clay")}; background: ${v("clayFill")}; }
.detailtab .msg .who { ${type("label")} text-transform: uppercase; color: ${v("muted")}; }
.detailtab .msg .body { margin: var(--space-2) 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.detailtab .toolcalls { list-style: none; margin: var(--space-2) 0 0; padding: 0; }
.detailtab .targ { margin: var(--space-2) 0 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 400 12px/1.4 var(--mono); }
.detailtab ul.plain { list-style: none; margin: 0; padding: 0; overflow-wrap: anywhere; }
/* (ticket 551: a loop harness's budget, a bar per running prompt. Ticket 557: one grid across the rows, the handle and
   the value each their column, so every track starts and ends at the same x) */
.detailtab ul.spend { display: grid; grid-template-columns: minmax(0, max-content) minmax(80px, 1fr) max-content; align-items: center; gap: var(--space-3) var(--space-5); }
.detailtab .spendrow { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; min-width: 0; }
.detailtab .spendhandle { min-width: 0; overflow-wrap: anywhere; }
.detailtab .spendtrack { position: relative; min-width: 0; height: 10px; background: ${v("line2")}; border-radius: 3px; overflow: hidden; }
.detailtab .spendbar { position: absolute; left: 0; top: 0; height: 100%; border-radius: 3px; background: ${v("clay")}; }
${Array.from({ length: 51 }, (_, i) => i * 2).map((p) => `.detailtab .sp-${p} { width: ${p === 0 ? "2px" : `${p}%`}; }`).join("\n")}
.detailtab .spendtext { ${type("chip")} color: ${v("text2")}; white-space: nowrap; }
.detailtab .spendrow.full .spendtext { color: ${v("text")}; }
.invocations .frame-card { border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); padding: var(--space-5) var(--space-6); background: ${v("surface")}; display: flex; flex-direction: column; gap: var(--space-4); }
/* (ticket 458: a head wraps whole, so a title too long for its line takes the line, and its caption goes under it) */
.invocations .frame-head { display: flex; align-items: center; gap: var(--space-2) var(--space-5); flex-wrap: wrap; }
.invocations .frame-head .grow { flex: 1; }
.invocations .seg { display: inline-flex; gap: var(--space-2); }
.invocations tr.rowlink { cursor: pointer; }
.invocations tr.picked td { color: ${v("text")}; }
.invocations tr.dashed td { border-top: 1px dashed ${v("line2")}; }
.invocations .lanes { display: flex; gap: var(--space-5); list-style: none; margin: 0; padding: 0; }
.invocations .lane { ${type("chip")} padding: var(--space-2) var(--space-5); border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); }
.invocations .bartrack { position: relative; height: 10px; background: ${v("line2")}; border-radius: 3px; min-width: 160px; }
.invocations .bar { position: absolute; top: 0; height: 100%; border-radius: 3px; background: ${v("clay")}; }
${Array.from({ length: 51 }, (_, i) => i * 2).map((p) => `.invocations .bl-${p} { left: ${p}%; } .invocations .bw-${p} { width: ${p === 0 ? "2px" : `${p}%`}; }`).join("\n")}
.statusbar .hints .kh.off { color: ${v("muted")}; }
.statusbar .hints .kh.off .why { ${type("chip")} }
.statusbar input { flex: 1; height: 20px; font: 500 12px/1 var(--mono); color: ${v("text")}; background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-key); padding: 0 var(--space-4); }
`
