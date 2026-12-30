/**
 * The web host's stylesheet, written from the design tokens (`src/core/tokens.ts`): the colours of both themes,
 * following the system's colour scheme, the type scale, spacing, radii and the focus ring as custom properties, the
 * bundled faces (`/fonts/...`, served by the backend from `src/web/fonts/`; no request leaves loopback), a class per
 * status, and the first slice's frame, list, detail and tail. Served as `/console.css` and linked from the page:
 * effect/ui/html leaves static CSS to a stylesheet link (`HtmlHead.style` is for CSS a render computes), and the
 * views add only class names (`Element.class`).
 */
import { type Colour, colours, faceOf, focus, fonts, frame, keyCap, palette, radius, space, statuses, type Theme, typeScale } from "../core/tokens.ts"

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
.topbar { display: flex; align-items: center; gap: var(--space-7); padding: 0 var(--space-7) 0 var(--space-8); background: ${v("band")}; border-bottom: 1px solid ${v("line2")}; min-width: 0; white-space: nowrap; }
.brand { ${type("brand")} }
.connection { ${type("chip")} padding: var(--space-2) var(--space-4); border: 1px solid ${v("line2")}; border-radius: var(--radius-pill); background: ${v("surface")}; }
.crumbs { font: 500 12.5px/1 var(--mono); color: ${v("muted")}; overflow: hidden; text-overflow: ellipsis; }
main { overflow: hidden; padding: var(--space-8) var(--space-8) 0; }
main > section { display: flex; flex-direction: column; gap: var(--space-5); min-height: 0; }
.bar { display: flex; align-items: center; gap: var(--space-6); ${type("chip")} color: ${v("muted")}; min-height: 22px; }
.banner { ${type("chip")} color: ${v("claySoft")}; background: ${v("clayFill")}; border: 1px solid color-mix(in srgb, ${v("clay")} 35%, transparent); border-radius: var(--radius-pill); padding: var(--space-2) var(--space-5); margin: 0; }
.live { ${type("chip")} margin: 0; }
.count, .caption { ${type("chip")} color: ${v("muted")}; margin: 0; }
.placeholder { color: ${v("text2")}; margin: 0; padding: var(--space-8); background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-lg); }
table.grid { width: 100%; border-collapse: separate; border-spacing: 0; background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); overflow: hidden; font: 400 12.5px/1 var(--mono); }
table.grid th { text-align: left; ${type("label")} text-transform: uppercase; color: ${v("muted")}; padding: 11px var(--space-6); border-bottom: 1px solid ${v("line2")}; white-space: nowrap; }
table.grid td { padding: 0 var(--space-6); height: var(--row-h); border-bottom: 1px solid ${v("line1")}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 40ch; color: ${v("text")}; }
table.grid tbody tr:last-child td { border-bottom: 0; }
table.grid tr.cursor td { background: ${v("clayFill")}; }
table.grid tr.cursor td:first-child { box-shadow: inset 2px 0 0 ${v("clay")}; }
table.grid tr.s-ok td:last-child { color: ${v("sage")}; } table.grid tr.s-defect td:last-child { color: ${v("rose")}; }
.detail-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--space-5); margin: 0; }
.title { ${type("title")} margin: 0 var(--space-4) 0 0; display: flex; align-items: baseline; gap: var(--space-5); flex-wrap: wrap; }
.title .type { font-family: var(--${faceOf.display}); }
.fact { ${type("chip")} padding: var(--space-2) var(--space-4); border: 1px solid ${v("line2")}; border-radius: var(--radius-pill); color: ${v("text2")}; }
.fact.s-unreadable { color: ${v("rose")}; background: ${v("roseFill")}; }
.tabs { display: flex; gap: var(--space-3); border-bottom: 1px solid ${v("line2")}; }
.tabs [role=tab] { background: none; border: 0; border-bottom: 2px solid transparent; padding: var(--space-4) var(--space-5); font: 500 13px/1 var(--sans); color: ${v("muted")}; cursor: pointer; }
.tabs [role=tab][aria-selected=true] { color: ${v("text")}; border-bottom-color: ${v("clay")}; }
.state { margin: 0; padding: var(--space-6) var(--space-8); font: 400 12.5px/1.6 var(--mono); background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-sm); overflow: hidden; }
.statusbar { display: flex; align-items: center; gap: var(--space-8); padding: 0 var(--space-7); border-top: 1px solid ${v("line1")}; background: ${v("band")}; ${type("chip")} color: ${v("muted")}; white-space: nowrap; overflow: hidden; }
.statusbar p { margin: 0; }
.note { overflow: hidden; text-overflow: ellipsis; }
.statusbar form { flex: 1; display: flex; }
.statusbar label { flex: 1; display: flex; gap: var(--space-4); align-items: center; color: ${v("text")}; }
.statusbar input { flex: 1; height: 20px; font: 500 12px/1 var(--mono); color: ${v("text")}; background: ${v("surface")}; border: 1px solid ${v("line2")}; border-radius: var(--radius-key); padding: 0 var(--space-4); }
`
