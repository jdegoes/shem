// Ticket 194 (its first part), unit: the design tokens. The colour table is complete for both themes; every status
// has a word, a glyph and a colour on both hosts; the terminal's glyph map; text and status colours at WCAG AA
// contrast (4.5:1) on every ground they sit on, in both themes; and the web stylesheet written from the tokens,
// with every face bundled beside its licence and no URL off this server.
import { assert, describe, it } from "@effect/vitest"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { colours, faceOf, frame, keyCap, palette, statuses, terminalIndex, terminalText, themes, tones, typeScale } from "../../src/core/tokens.ts"
import { fontFiles, fontLicences, stylesheet } from "../../src/web/style.ts"
import { paletteOf, statusRole } from "../../src/tui/theme.ts"

const WEB = join(import.meta.dirname, "..", "..", "src", "web")

/** WCAG 2.1 relative luminance and contrast ratio of two `#rrggbb` colours. */
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x! + 0.05) / (y! + 0.05)
}

describe("design tokens", () => {
  it("every colour is defined in both themes, as a CSS colour", () => {
    assert.deepStrictEqual([...themes], ["dark", "light"])
    for (const theme of themes) {
      assert.deepStrictEqual(Object.keys(palette[theme]).sort(), [...colours].sort(), `${theme}: the colour table`)
      for (const c of colours) assert.match(palette[theme][c], /^#[0-9a-f]{6}$|^rgb\(\d+ \d+ \d+ \/ \d+%\)$/, `${theme}.${c}`)
    }
  })

  it("every status has a word, a glyph and a colour on both hosts", () => {
    assert.isAtLeast(Object.keys(statuses).length, 13)
    for (const [name, s] of Object.entries(statuses)) {
      assert.isAbove(s.word.length, 0, `${name}: a word`)
      for (const g of [s.web, s.terminal]) assert.strictEqual([...g].length, 1, `${name}: one glyph (${g})`)
      assert.include(tones, s.tone, `${name}: a tone`)
      for (const theme of themes) assert.match(palette[theme][s.tone], /^#/, `${name}: a web colour in ${theme}`)
      assert.isTrue(Number.isInteger(terminalIndex[s.tone]) && terminalIndex[s.tone] >= 0 && terminalIndex[s.tone] < 256, `${name}: a palette index`)
      assert.strictEqual(paletteOf("256")[statusRole(name as keyof typeof statuses)], terminalIndex[s.tone], `${name}: the terminal draws it by index`)
    }
  })

  it("the guide's table: ✗, ⑂ and ⏸ on the web, ✘, ↪ and ‖ in the terminal; the rest the same", () => {
    assert.strictEqual(terminalText("✗ defect · ⑂ fork · ⏸ held · ✓ ok · ● live"), "✘ defect · ↪ fork · ‖ held · ✓ ok · ● live")
    assert.deepStrictEqual([statuses.defect.web, statuses.fork.web, statuses.held.web], ["✗", "⑂", "⏸"])
    for (const s of Object.values(statuses)) assert.strictEqual(terminalText(s.web), s.terminal)
  })

  it("text and every status colour reach 4.5:1 on each ground they sit on, in both themes", () => {
    for (const theme of themes) {
      const p = palette[theme]
      for (const ground of ["bg", "band", "surface", "surface2"] as const)
        for (const fg of ["text", "text2", "muted", "claySoft", ...tones] as const)
          assert.isAtLeast(contrast(p[fg], p[ground]), 4.5, `${theme}: ${fg} on ${ground}`)
      // (the cursor's row and the banner sit on clay's fill: their text, and a status cell on the row, but never clay)
      for (const fg of ["text", "text2", "muted", "claySoft", "sage", "rose", "gold"] as const)
        assert.isAtLeast(contrast(p[fg], p.clayFill), 4.5, `${theme}: ${fg} on clayFill`)
      for (const [fg, fill] of [["sage", "sageFill"], ["rose", "roseFill"], ["gold", "goldFill"]] as const)
        assert.isAtLeast(contrast(p[fg], p[fill]), 4.5, `${theme}: ${fg} on ${fill}`)
      // (ticket 208: a primary button's ground on its fill, clay, and on production rose)
      for (const fill of ["clay", "rose"] as const)
        assert.isAtLeast(contrast(p.bg, p[fill]), 4.5, `${theme}: bg on ${fill}`)
    }
  })

  it("the stylesheet: both themes, the type scale, a class per status, the bundled faces and no URL off the server", () => {
    for (const theme of themes) for (const c of colours) assert.include(stylesheet, palette[theme][c], `${theme}.${c}`)
    assert.include(stylesheet, "@media (prefers-color-scheme: light)")
    assert.include(stylesheet, "@media (prefers-reduced-motion: reduce)")
    for (const name of Object.keys(typeScale)) assert.include(stylesheet, `--type-${name}:`)
    for (const name of Object.keys(statuses)) assert.include(stylesheet, `.s-${name} {`)
    assert.include(stylesheet, `--row-h: ${frame.row}px`)
    assert.include(stylesheet, "--focus:")
    const urls = [...stylesheet.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]!)
    assert.deepStrictEqual(urls, fontFiles.map((f) => `/fonts/${f.file}`))
    assert.notMatch(stylesheet, /https?:\/\//)
    for (const f of fontFiles) assert.isTrue(existsSync(join(WEB, "fonts", f.file)), f.file)
    for (const l of fontLicences) assert.include(readFileSync(join(WEB, "fonts", l), "utf8"), "SIL Open Font License, Version 1.1", l)
  })

  it("every class the web views add is one the stylesheet styles", () => {
    // (the frame's views and Connect's, ticket 197)
    const views = ["views.ts", "connect-view.ts"].map((f) => readFileSync(join(WEB, f), "utf8")).join("\n")
    const classes = [...views.matchAll(/\.class\(([^)]*)\)/g)].flatMap((m) => [...m[1]!.matchAll(/"([a-z-]+)"/g)].map((c) => c[1]!))
    assert.isAbove(classes.length, 10)
    for (const c of classes) assert.include(stylesheet, `.${c}`, `.${c}`)
  })

  it("identifiers take the mono token: the serif is for display words only", () => {
    assert.strictEqual(faceOf.identifier, "mono")
    assert.strictEqual(faceOf.display, "serif")
    assert.strictEqual(typeScale.identifier.face, "mono")
    assert.strictEqual(keyCap.web.face, "mono")
    assert.include(stylesheet, `--type-identifier: ${typeScale.identifier.weight} ${typeScale.identifier.size}px/${typeScale.identifier.line} var(--mono);`)
    assert.match(stylesheet, /\.id \{ font: var\(--type-identifier\);[^}]*font-family: var\(--mono\);/)
    assert.match(stylesheet, /\.title \.type \{ font-family: var\(--serif\); \}/)
    // the detail's headline: the type's name in the display face, the key in `.id`
    const views = readFileSync(join(WEB, "views.ts"), "utf8")
    assert.include(views, `h.span.class("type").children(h.props.type), " ", h.span.class("id").children(h.props.key)`)
  })

  it("a key hint is the kit's key cap on both hosts, drawn from the tokens", () => {
    const rule = stylesheet.split("\n").find((l) => l.startsWith("kbd {"))!
    for (const part of [`var(--mono)`, `${keyCap.web.size}px`, "border-bottom-width: 2px", "var(--radius-key)", "var(--surface-2)", "var(--text-2)", "var(--line-3)"])
      assert.include(rule, part)
    assert.include(stylesheet, ".kh { display: inline-flex;")
    assert.include(stylesheet, "color: var(--muted)")
    assert.deepStrictEqual(keyCap.terminal, { bold: true, label: "muted" })
    // muted labels and the cap's ink on its ground stay at AA in both themes
    for (const theme of themes) {
      assert.isAtLeast(contrast(palette[theme][keyCap.web.ink], palette[theme][keyCap.web.ground]), 4.5, `${theme}: a key cap`)
      assert.isAtLeast(contrast(palette[theme][keyCap.web.label], palette[theme].band), 4.5, `${theme}: a key's label on the status bar`)
    }
  })
})
