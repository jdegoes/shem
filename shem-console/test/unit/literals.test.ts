// Ticket 330, unit: the mocks' literal lint (console/mocks/lint-literals.mjs, decisions 746 and 750) ported to the
// real hosts. No user-visible copy or data is written in a host (src/web/, src/tui/): everything a page or a frame
// shows comes from the core's copy catalogue (src/core/copy.ts) or the data. A literal is visible when it is
//
// - in a text slot: a child of an element (`h.p("...")`, `.children("...")`, `h.text("...")`), or a part of a
//   breadcrumb (`crumbOf(model, "...")`);
// - the value of a text attribute: `aria-label`, `title`, `placeholder`, `alt`;
// - or prose anywhere: two plain words or more (`"GET only"`, `` `${url} did not answer` ``);
// - or data: a time of day (`10:47`), an actor key (`create:k7q2m9`), a number of three digits or more in text.
//
// Code passes: identifiers and key names (`"ArrowDown"`, `"no-store"`), routes and URLs, MIME types, CSS, class names,
// attribute names, markup without text, and glyphs. Other tickets extend this file with a named `describe` block.
import { assert, describe, it } from "@effect/vitest"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

const PACKAGE = join(import.meta.dirname, "..", "..")
// (src/shared: what both hosts' Node processes share, the files on disk; ticket 197)
const HOSTS = ["src/web", "src/tui", "src/shared"]

export interface Literal {
  readonly line: number
  readonly text: string
  /** The code on the literal's line before it (other literals blanked), the start of the file's code if it runs over. */
  readonly before: string
  /** The source on the literal's line before it, other literals kept (an attribute's name is read from it). */
  readonly raw: string
  readonly template: boolean
}

/** Every string literal and template text of a TypeScript source, comments skipped. */
export const literalsOf = (src: string): ReadonlyArray<Literal> => {
  const out: Array<Literal> = []
  let code = "", line = 1, i = 0, prev = ""
  const stack: Array<number> = []
  let depth = 0
  const lineStart = () => code.lastIndexOf("\n") + 1
  const rawBefore = () => src.slice(src.lastIndexOf("\n", i - 1) + 1, i)
  const readString = (q: string) => {
    const startLine = line, before = code.slice(lineStart()), raw = rawBefore()
    let text = ""
    i++
    while (i < src.length && src[i] !== q) {
      if (src[i] === "\\") { text += src[i + 1] ?? ""; i += 2; continue }
      if (src[i] === "\n") break
      text += src[i]; i++
    }
    i++
    code += q + " ".repeat(text.length) + q
    out.push({ line: startLine, text, before, raw, template: false })
  }
  const readTemplate = () => {
    // (from just after a backtick or a closing brace of `${`, to the next backtick or `${`)
    const startLine = line, before = code.slice(lineStart()), raw = rawBefore()
    let text = ""
    while (i < src.length) {
      const c = src[i]!
      if (c === "\\") { text += src[i + 1] ?? ""; i += 2; continue }
      if (c === "`") { i++; code += " ".repeat(text.length) + "`"; out.push({ line: startLine, text, before, raw, template: true }); return "end" as const }
      if (c === "$" && src[i + 1] === "{") { i += 2; code += " ".repeat(text.length) + "${"; out.push({ line: startLine, text, before, raw, template: true }); return "code" as const }
      if (c === "\n") { line++; code += " ".repeat(text.length) + "\n"; text = ""; i++; continue }
      text += c; i++
    }
    return "end" as const
  }
  while (i < src.length) {
    const c = src[i]!, d = src[i + 1]
    if (c === "\n") { line++; code += c; i++; continue }
    if (c === "/" && d === "/") { while (i < src.length && src[i] !== "\n") i++; continue }
    if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2)
      const body = src.slice(i, end < 0 ? src.length : end + 2)
      for (const ch of body) if (ch === "\n") { line++; code += "\n" }
      i += body.length; continue
    }
    if (c === "'" || c === '"') { readString(c); prev = c; continue }
    if (c === "`") { i++; code += "`"; if (readTemplate() === "code") { stack.push(depth); depth = 0 } prev = "`"; continue }
    if (c === "{") { depth++; code += c; i++; prev = c; continue }
    if (c === "}") {
      if (depth === 0 && stack.length > 0) {
        depth = stack.pop()!; code += "}"; i++
        if (readTemplate() === "code") { stack.push(depth); depth = 0 }
        prev = "`"; continue
      }
      depth--; code += c; i++; prev = c; continue
    }
    if (c === "/" && (prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev))) {
      // (a regex literal: blanked as code)
      let j = i + 1, cls = false
      while (j < src.length && src[j] !== "\n") {
        if (src[j] === "\\") { j += 2; continue }
        if (src[j] === "[") cls = true
        else if (src[j] === "]") cls = false
        else if (src[j] === "/" && !cls) break
        j++
      }
      if (src[j] === "/") { j++; while (/[a-z]/i.test(src[j] ?? "")) j++; code += " ".repeat(j - i); i = j; prev = "/"; continue }
    }
    code += c
    if (!/\s/.test(c)) prev = c
    i++
  }
  return out
}

const TEXT_SLOT = /(?:\.children\(|\bh\.[a-z][a-z0-9]*\(|\bcrumbOf\([^()]*,)(?:[^()]*,)?\s*$/
const TEXT_ATTR = /["']?(?:aria-label|title|placeholder|alt)["']?\s*(?::|,)\s*["'`]?$/
const CODE_ATTR = /\b(?:class|className|role|type|kind|tone|id|key|name)["']?\s*(?::|,|=)\s*(?:[^,;?]*\?\s*)?(?:[^,;?]*:\s*)?["'`[]?$/
const DATA = [/\b\d{1,2}:\d{2}(?::\d{2})?\b/, /\bcreate:[0-9a-z]{6,}\b/, /(?<![\w.#-])\d{3,}(?![\w.])/]
const WORD = /^[A-Za-z][a-z]+[,.:!?)]?$|^\([a-z]+$/
const isCss = (t: string) =>
  /[{}]/.test(t) || (t.match(/[\w-]+\s*:\s*[^;]+;/g) ?? []).length >= 2 || /;\s*[\w-]+\s*:|var\(--|\b\d+px\b|color-mix\(|\bsolid\b/.test(t)
const isCode = (t: string) =>
  !/[A-Za-z]{2}/.test(t) || /^[\w:.\/#@*+-]+$/.test(t.trim()) || /^[\w.+-]+\/[\w.+-]+(?:;\s*[\w-]+=[\w.-]+)*$/.test(t.trim()) ||
  /^(?:https?:)?\/\//.test(t.trim()) || isCss(t)

/** Why `literal` is visible copy written in a host, or `undefined` when it is code. */
export const visible = (l: Literal): string | undefined => {
  // (markup: its tags and attributes are code; only the text between tags is read)
  const text = l.template || /</.test(l.text) ? l.text.replace(/<[^>]*>?|[\w-]+="[^"]*"|^[^<]*>/g, " ") : l.text
  if (text.trim() === "") return undefined
  // (a number alone, a font weight or a size, is code: data is a number in words)
  for (const p of DATA) if (p.test(text) && /[A-Za-z]/.test(text) && !isCss(text) && !/^https?:|^\/\//.test(text.trim())) return "data"
  if (!/[A-Za-z]{2}/.test(text)) return undefined
  if (TEXT_ATTR.test(l.raw)) return "a text attribute"
  if (TEXT_SLOT.test(l.before)) return "a text slot"
  if (isCode(text) || CODE_ATTR.test(l.raw)) return undefined
  const words = text.trim().split(/\s+/).filter((w) => WORD.test(w))
  return words.length >= 2 ? "prose" : undefined
}

/** The visible literals of one host source: `file` is its path in the package (src/web/... or src/tui/...). */
export const lint = (file: string, src: string): ReadonlyArray<string> =>
  literalsOf(src).flatMap((l) => {
    const why = visible(l)
    return why === undefined ? [] : [`${file}:${l.line}: ${why}: ${JSON.stringify(l.text.slice(0, 80))}`]
  })

const hostFiles = (): ReadonlyArray<string> =>
  HOSTS.flatMap((dir) => readdirSync(join(PACKAGE, dir)).filter((f) => f.endsWith(".ts")).map((f) => join(PACKAGE, dir, f)))

describe("the literal lint: no copy or data written in a host", () => {
  it("reads the literals of a source: strings, template text, not comments, not code in ${...}", () => {
    const ls = literalsOf("// no \"comment\"\nconst a = 'one two'\nconst b = `three ${f(\"x\")} four`\n/* \"gone\" */ h.p(\"five\")")
    assert.deepStrictEqual(ls.map((l) => [l.line, l.text]), [[2, "one two"], [3, "three "], [3, "x"], [3, " four"], [4, "five"]])
    assert.match(ls[4]!.before, /h\.p\($/)
  })

  it("passes the package's hosts", () => {
    const hits = hostFiles().flatMap((f) => lint(relative(PACKAGE, f), readFileSync(f, "utf8")))
    assert.deepStrictEqual(hits, [])
    assert.isAbove(hostFiles().length, 5, "it read the hosts")
  })

  it("fails on a planted literal in each host", () => {
    const planted = [
      ["src/web/planted.ts", `export const v = (h: any) => h.p("No live actors here yet")`],
      ["src/web/planted.ts", `export const v = (h: any) => h.nav.attr("aria-label", "crumbs")`],
      ["src/web/planted.ts", `export const v = (h: any) => h.section.attrs({ title: "Actors" })`],
      ["src/web/planted.ts", "export const refuse = (url: string) => `${url} did not answer`"],
      ["src/tui/planted.ts", `export const v = (h: any) => h.text("Waiting for events")`],
      ["src/tui/planted.ts", `export const v = (h: any, m: any) => h.text(crumbOf(m, "shop"))`],
      ["src/tui/planted.ts", "export const v = (h: any) => h.text(`turn 41 at 10:47`)"],
      ["src/web/planted.ts", "export const v = (h: any) => h.td.children(`create:k7q2m9`)"]
    ] as const
    for (const [file, src] of planted) assert.isAbove(lint(file, src).length, 0, `${file}: ${src}`)
  })

  it("passes code: key names, routes, MIME types, CSS, class names and glyphs", () => {
    const code = [
      `const k = { down: { key: "ArrowDown" }, enter: { key: "return" } }`,
      `fetch("/console/connection", { credentials: "same-origin" })`,
      `send(res, 200, "text/javascript; charset=utf-8", script)`,
      "const STYLE = `body { margin: 0; font: 14px/22px ui-monospace, Menlo, monospace; }`",
      `h.tr.attrs({ class: "selected ok", role: "row" }).children(r.selected ? "▸ " : "  ")`,
      `const font = { weight: "100 900" }`,
      "const css = `; padding: 11px var(--space-6); border-bottom: 1px solid `",
      "const origin = `http://${host}`"
    ]
    for (const src of code) assert.deepStrictEqual(lint("src/web/code.ts", src), [], src)
  })
})

describe("core copy catalogue", () => {
  // (ticket 190: what a host draws from the core, its view models, dialogs and notes, and the messages of the
  // client's failures that a screen shows, comes from the catalogue too; only copy.ts and the token table, whose
  // status labels the catalogue reads, hold words)
  const OWN = new Set(["copy.ts", "tokens.ts"])
  const coreFiles = () => readdirSync(join(PACKAGE, "src/core")).filter((f) => f.endsWith(".ts") && !OWN.has(f)).map((f) => join(PACKAGE, "src/core", f))

  it("no core file writes copy of its own: every visible string comes from the catalogue", () => {
    const hits = coreFiles().flatMap((f) => lint(relative(PACKAGE, f), readFileSync(f, "utf8")))
    assert.deepStrictEqual(hits, [])
    assert.isAbove(coreFiles().length, 12, "it read the core")
  })

  it("fails on a planted literal in a core view model", () => {
    for (const src of [
      `export const placeholder = (m: any) => m.rows.length === 0 ? "Nothing to show yet" : null`,
      "export const title = (type: string) => `Create the ${type} actor`",
      `export const fail = () => new ShemError({ kind: "bad-answer", status: 200, message: "not an answer at all" })`
    ]) assert.isAbove(lint("src/core/planted.ts", src).length, 0, src)
  })
})
