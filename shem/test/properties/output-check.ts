// Every line a `shem` command wrote, checked against its entry in `shem output-schema` (ticket 79): stdout's lines (when
// the entry says they are JSON) and stderr's (each a JSON line its schema describes, or `shem: <text>` without
// --json, or another program's line where the entry names a passthrough). The core's CLI tests run every capture
// through it; the providers' suites (shem-cloudflare's cli-local) do too, with the document `shem output-schema`
// prints. ajv (draft 2020-12) validates.
import { Ajv2020 } from "ajv/dist/2020.js"

type J = Record<string, unknown>
export interface Lines { readonly code: number; readonly out: ReadonlyArray<string>; readonly err: ReadonlyArray<string> }
export interface Entry { readonly stdoutJson: "always" | "--json" | "never"; readonly stdout: J; readonly stderr: J; readonly passthrough?: string; readonly prompt?: string; readonly textWith?: string }

/** The shared flags that take a value (shared.ts), so the command's word is found after them. */
const VALUED = new Set(["--app", "--provider", "--golem-server", "--url", "--header", "-H", "--target"])
/** What a command line runs: a command's name (its words, `deploy cloudflare`), `--version`, or help (text). */
export const commandOf = (document: J, args: ReadonlyArray<string>): { readonly _tag: "Command"; readonly name: string } | { readonly _tag: "Version" } | { readonly _tag: "Text" } | { readonly _tag: "Unknown" } => {
  const end = args.indexOf("--")
  const words = end === -1 ? args : args.slice(0, end)
  if (words[0] === "help" || words[0] === "__complete" || words.includes("--help") || words.includes("-h")) return { _tag: "Text" }
  const commands = document.commands as J
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    if (VALUED.has(w)) { i++; continue }
    if (w.startsWith("-")) continue
    const two = `${w} ${words[i + 1] ?? ""}`
    if (two in commands) return { _tag: "Command", name: two }
    return w in commands ? { _tag: "Command", name: w } : { _tag: "Unknown" }
  }
  return words.includes("--version") ? { _tag: "Version" } : { _tag: "Text" }
}
/** Whether a command line asks for JSON (errors.ts's `asksJson`). */
const asksJson = (args: ReadonlyArray<string>) => { const end = args.indexOf("--"); return (end === -1 ? args : args.slice(0, end)).includes("--json") }

const compiled = new WeakMap<J, Map<string, (v: unknown) => boolean>>()
const validator = (document: J, key: string, schema: J) => {
  let cache = compiled.get(document)
  if (cache === undefined) { cache = new Map(); compiled.set(document, cache) }
  let v = cache.get(key)
  if (v === undefined) {
    const ajv = new Ajv2020({ strict: false, allErrors: false })
    const f = ajv.compile({ ...schema, $defs: document.$defs })
    v = (x: unknown) => f(x) as boolean
    cache.set(key, v)
  }
  return v
}
const parsed = (line: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } => {
  try { return { ok: true, value: JSON.parse(line) } } catch { return { ok: false } }
}

/**
 * What in `lines` (a run of `args`) its entry does not describe: one string per line that matches no shape, none when
 * every line does. `tty`: stdout was a terminal (a single document indented over several lines).
 */
export const outputProblems = (document: J, args: ReadonlyArray<string>, lines: Lines, options: { readonly tty?: boolean } = {}): ReadonlyArray<string> => {
  const c = commandOf(document, args)
  if (c._tag === "Text") return []
  const entry: Entry = c._tag === "Version" ? document.version as Entry
    : c._tag === "Unknown" ? { stdoutJson: "never", stdout: {}, stderr: { $ref: "#/$defs/Message" } }
    : (document.commands as J)[c.name] as Entry
  const name = c._tag === "Command" ? c.name : c._tag === "Version" ? "--version" : "(unknown)"
  const json = asksJson(args)
  const problems: Array<string> = []
  // (a command without an entry: anything on stdout is undocumented)
  if (c._tag === "Unknown" && lines.out.length > 0) problems.push(`a command without an entry in shem output-schema wrote on stdout: ${lines.out[0]!.slice(0, 200)}`)
  const before = args.indexOf("--") === -1 ? args : args.slice(0, args.indexOf("--"))
  const text = entry.textWith !== undefined && before.includes(entry.textWith) && !json
  const stdoutJson = !text && (entry.stdoutJson === "always" || (entry.stdoutJson === "--json" && json))
  if (stdoutJson && lines.out.length > 0) {
    const ok = validator(document, `${name} stdout`, entry.stdout)
    const whole = parsed(lines.out.join("\n"))
    const values = options.tty === true && whole.ok ? [{ line: lines.out.join("\n"), p: whole }] : lines.out.map((l) => ({ line: l, p: parsed(l) }))
    for (const { line, p } of values) {
      if (!p.ok) problems.push(`${name}: stdout is not JSON: ${line.slice(0, 200)}`)
      else if (!ok(p.value)) problems.push(`${name}: stdout matches no shape of its entry: ${line.slice(0, 200)}`)
    }
  }
  const ok = validator(document, `${name} stderr`, entry.stderr)
  for (const line of lines.err) {
    if (line === "") continue
    if (entry.prompt !== undefined && line.endsWith(" [y/N]")) continue
    if (line.startsWith("shem: ")) { if (json) problems.push(`${name}: a shem: line with --json (not JSON): ${line.slice(0, 200)}`); continue }
    const p = parsed(line)
    if (p.ok && typeof p.value === "object" && p.value !== null && ok(p.value)) continue
    if (entry.passthrough !== undefined && !(p.ok && typeof p.value === "object" && p.value !== null && "shem" in p.value)) continue
    problems.push(`${name}: a stderr line matches no shape of its entry: ${line.slice(0, 200)}`)
  }
  return problems
}
/** The same, thrown: an Error listing every line that matches no shape. */
export const assertOutput = (document: J, args: ReadonlyArray<string>, lines: Lines, options: { readonly tty?: boolean } = {}): void => {
  const problems = outputProblems(document, args, lines, options)
  if (problems.length > 0) throw new Error(`shem ${args.join(" ")}: its output does not match shem output-schema:\n  ${problems.join("\n  ")}`)
}
