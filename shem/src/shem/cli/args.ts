/** The command line's words: keys, an argument's sources (JSON, `@file`, `@-`, pairs) and targets, and the
 *  arguments and flags more than one command takes. */
import { Effect, FileSystem, Path, Stdio, Stream } from "effect"
import { Argument, Flag } from "effect/cli"
import { keySegment } from "../internal/path.js"
import { firstLine, mistake, readError } from "./errors.js"

/** A key word as a path's key: JSON is the constructor's argument (`null` a singleton), and a key as Shem prints
 *  it (`arg:...`, `create:...`, told apart because it is not JSON) passes as it is. */
export const keyOf = (word: string): string | undefined => {
  try { return `arg:${JSON.stringify(JSON.parse(word))}` } catch { /* not JSON */ }
  return word.startsWith("arg:") || word.startsWith("create:") ? word : undefined
}
export const KEY_FORMS = `the constructor's argument as JSON ('{"start":0}', '"alice"'), null for a singleton, or a key as Shem prints it (arg:..., create:...)`

/** Where an argument comes from: none, a JSON text, a file or stdin (`@file`, `@-`), or httpie's pairs. */
export type Source = { readonly _tag: "None" } | { readonly _tag: "Json"; readonly text: string } | { readonly _tag: "File"; readonly path: string } | { readonly _tag: "Stdin" }
  | { readonly _tag: "Pairs"; readonly object: Record<string, unknown> }
export const isJson = (w: string): boolean => { try { JSON.parse(w); return true } catch { return false } }
/**
 * The argument's words read as one source: one JSON word, `@file` or `@-`, or pairs (`name=text`, a string;
 * `name:=json`, raw JSON; flat). A word is a pair when it is not JSON and does not start with `@`; it splits at its
 * first `=` (`:=` when a `:` precedes it). Two sources, a repeated or empty name, or a word of no form is a
 * mistake, said as a string.
 */
export const sourceOf = (words: ReadonlyArray<string>): Source | string => {
  if (words.length === 0) return { _tag: "None" }
  const pairs = words.filter((w) => !isJson(w) && !w.startsWith("@"))
  if (words.length === 1 && pairs.length === 0) {
    const w = words[0]!
    return w === "@-" ? { _tag: "Stdin" } : w.startsWith("@") ? { _tag: "File", path: w.slice(1) } : { _tag: "Json", text: w }
  }
  if (pairs.length !== words.length) return `an argument is one JSON word, @file, @- or name=value pairs, not several of them: ${words.map((w) => JSON.stringify(w)).join(" ")}`
  const object: Record<string, unknown> = {}
  for (const w of words) {
    const at = w.indexOf("=")
    if (at < 0) return `${JSON.stringify(w)} is not an argument: JSON ('{"by":2}'), @file, @-, or name=text and name:=json pairs`
    const raw = at > 0 && w[at - 1] === ":"
    const name = w.slice(0, raw ? at - 1 : at), value = w.slice(at + 1)
    if (name === "") return `${JSON.stringify(w)} has no name before its ${raw ? ":=" : "="}`
    if (Object.hasOwn(object, name)) return `${JSON.stringify(name)} is given twice`
    let v: unknown = value
    if (raw) { try { v = JSON.parse(value) } catch { return `${JSON.stringify(w)}: ${JSON.stringify(value)} after := is not JSON (name=text takes a string)` } }
    Object.defineProperty(object, name, { value: v, enumerable: true, writable: true, configurable: true })
  }
  return { _tag: "Pairs", object }
}
/** A source's JSON text (`undefined`: none), read from its file or stdin. */
export const textOf = (source: Source, what: string) => Effect.gen(function* () {
  switch (source._tag) {
    case "None": return undefined
    case "Json": return source.text
    case "Pairs": return JSON.stringify(source.object)
    case "File": {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const text = yield* Effect.catch(fs.readFileString(path.resolve(source.path)), (e) => mistake(`cannot read ${source.path}: ${readError(e)}`))
      if (!isJson(text)) return yield* mistake(`${what} read from ${source.path} is not JSON`)
      return text
    }
    case "Stdin": {
      const stdio = yield* Stdio.Stdio
      const text = yield* Effect.catch(Stream.mkString(Stream.decodeText(stdio.stdin)), (e) => mistake(`cannot read stdin: ${firstLine(e)}`))
      if (!isJson(text)) return yield* mistake(`${what} read from stdin is not JSON`)
      return text
    }
  }
})

/** What a command calls: an actor's method, or a function (`fn/<name>`). */
export type Target = { readonly _tag: "Method"; readonly actor: string; readonly key: string; readonly method: string } | { readonly _tag: "Function"; readonly name: string }
/** A target and its argument's words, from a call's or trigger's words. */
export const targetOf = (verb: string, target: string, rest: ReadonlyArray<string>) => Effect.gen(function* () {
  if (target.startsWith("fn/")) {
    const name = target.slice(3)
    if (name === "") return yield* mistake(`${verb} fn/<name>: the function's name is missing`)
    return { target: { _tag: "Function", name } as Target, words: rest }
  }
  const [key, method, ...words] = rest
  if (key === undefined || method === undefined) return yield* mistake(`${verb} ${target}: an actor's method is <actor> <key> <method>, a function fn/<name>`)
  return { target: { _tag: "Method", actor: target, key: yield* keyWord(key), method } as Target, words }
})
export const keyWord = (word: string) => {
  const key = keyOf(word)
  if (key !== undefined) return Effect.succeed(key)
  const quoted = /^[^'"{}[\]\s]+$/.test(word) ? `; a string key is quoted as JSON: '${JSON.stringify(word)}'` : ""
  return mistake(`the key ${JSON.stringify(word)} is none of: ${KEY_FORMS}${quoted}`)
}
export const pathOf = (t: Target) =>
  t._tag === "Function" ? `/fn/${encodeURIComponent(t.name)}` : `/${encodeURIComponent(t.actor)}/${keySegment(t.key)}/${encodeURIComponent(t.method)}`
export const shownTarget = (t: Target) => t._tag === "Function" ? `fn/${t.name}` : `${t.actor} ${t.method}`

// ---------------------------------------------------------------- arguments and flags of more than one command

export const keyFlag = Flag.String("idempotency-key").pipe(Flag.withMetavar("key"),
  Flag.withDescription("the call's idempotency key (default: a fresh one), given to its implementation; an actor's method called again with it within the receipt retention is the same call: it hears the first call's end, and runs once"), Flag.optional)
export const targetArg = Argument.String("target").pipe(Argument.withDescription("an actor's name, then its key and method; or fn/<name>, a function"))
export const restArg = Argument.String("key method argument").pipe(Argument.withDescription(
  "for an actor: its key ('{\"start\":0}', '\"alice\"', null, arg:..., create:...), its method, and the argument; for a function: the argument"), Argument.variadic())
export const argumentArg = (what: string) => Argument.String("argument").pipe(Argument.withDescription(
  `${what}: JSON ('{"by":2}'), @file, @- (stdin), or pairs (text=hi by:=2); leave it out for none`), Argument.variadic())

