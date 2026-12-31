/**
 * The query language (C6, guide §3): one grammar for the console's lists, parsed, printed, completed and evaluated
 * here, host-free, so both hosts (and the saved views, job ids and the agent, which keep its canonical text) read a
 * query alike.
 *
 * ```
 * query  := term (" " term)*            a space is and, between terms
 * term   := ["-"] field op value ("," value)*   - negates the whole term; a comma is or, within it
 * field  := type | key | status | ... | state.<path>
 * op     := ":" | "=" | ">" | "<" | ">=" | "<=" | "~"
 * value  := word | "quoted text"        a quote escapes \" and \\
 * ```
 *
 * Each field says which operators it takes and what its values are (a word, a number, a duration, one of a set).
 * `parse` answers a query, a query still being typed (the last term without its value, which completion fills), or
 * an error that points at its token. `print` writes a query back as typed; `canonical` writes the one text every
 * query with the same meaning shares (terms and values sorted, duplicates dropped).
 *
 * Evaluation: a provider that serves the filter (S10, ticket 251) runs it; until then a list runs it here, over the
 * page it loaded, and says so (`evaluate`, `needs`). Fields whose data Shem does not serve yet (status, versions,
 * attempts, checks, jobs, runners) parse, complete and print, and are reported as not served when evaluated.
 */
import { Schema } from "effect"
import { copy } from "./copy.ts"

// ---------------------------------------------------------------- the AST

export const Op = Schema.Literals([":", "=", ">", "<", ">=", "<=", "~"])
export type Op = typeof Op.Type

export const Unit = Schema.Literals(["s", "m", "h", "d"])
export type Unit = typeof Unit.Type

export const Value = Schema.Union([
  Schema.TaggedStruct("Text", { text: Schema.String }),
  Schema.TaggedStruct("Number", { value: Schema.Finite }),
  Schema.TaggedStruct("Duration", { amount: Schema.Int, unit: Unit })
])
export type Value = typeof Value.Type

export const Term = Schema.Struct({
  field: Schema.String,
  op: Op,
  values: Schema.NonEmptyArray(Value),
  negated: Schema.Boolean
})
export type Term = typeof Term.Type

export const Query = Schema.Struct({ terms: Schema.Array(Term) })
export type Query = typeof Query.Type

export const text = (s: string): Value => ({ _tag: "Text", text: s })
export const num = (n: number): Value => ({ _tag: "Number", value: n })
export const duration = (amount: number, unit: Unit): Value => ({ _tag: "Duration", amount, unit })

// ---------------------------------------------------------------- the fields

/** What a field's values are. */
export type Values =
  | { readonly kind: "word" }
  | { readonly kind: "text" }
  | { readonly kind: "number" }
  | { readonly kind: "duration" }
  | { readonly kind: "one-of"; readonly values: ReadonlyArray<string> }
  /** A state path's: a number, or text (a word, or quoted). */
  | { readonly kind: "json" }

/** Where a field's data comes from, when a list evaluates a query itself: a listed row, the actor's own inspect, or
 *  nothing Shem serves yet (with what would serve it). */
export type Source = { readonly from: "row" } | { readonly from: "detail" } | { readonly from: "unserved"; readonly needs: string }

export interface Field {
  readonly name: string
  readonly ops: ReadonlyArray<Op>
  readonly values: Values
  readonly source: Source
}

const COMPARE: ReadonlyArray<Op> = [":", ">", "<", ">=", "<="]
const field = (name: string, ops: ReadonlyArray<Op>, values: Values, source: Source): Field => ({ name, ops, values, source })
const word: Values = { kind: "word" }
const oneOf = (...values: Array<string>): Values => ({ kind: "one-of", values })
const unserved = (needs: string): Source => ({ from: "unserved", needs })

/** Every field but `state.<path>`, in the order completion offers them. */
export const FIELDS: ReadonlyArray<Field> = [
  field("type", [":"], word, { from: "row" }),
  field("status", [":"], oneOf("ok", "defect", "unreadable", "held"), unserved("S9")),
  field("key", [":", "~"], word, { from: "row" }),
  field("mode", [":"], word, { from: "detail" }),
  field("turn", COMPARE, { kind: "number" }, { from: "row" }),
  field("since", [":"], { kind: "duration" }, { from: "row" }),
  field("activity", [":"], oneOf("active", "idle"), unserved("S9")),
  field("version", [":"], word, unserved("S9")),
  field("attempt.version", [":"], word, unserved("S1")),
  field("attempt", [":"], oneOf("unanswered"), unserved("S1")),
  field("error", ["~"], { kind: "text" }, unserved("S1")),
  field("handler", [":"], word, unserved("S1")),
  field("check", [":"], word, unserved("C21")),
  field("kind", [":"], oneOf("submitted", "triggered", "timed", "open"), unserved("C8")),
  field("job", [":"], word, unserved("C29")),
  field("result", [":"], oneOf("ok", "failed"), unserved("C29")),
  field("forked", [":"], oneOf("yes", "no"), unserved("C27")),
  field("runner", [":"], word, unserved("C47"))
]

/** A state path's field: `state.total`, `state.lines.0.sku`. `:` on a path is `=`. */
export const STATE_OPS: ReadonlyArray<Op> = ["=", ">", "<", ">=", "<=", "~"]
const statePath = (name: string): Field => field(name, STATE_OPS, { kind: "json" }, { from: "detail" })

const PATH = /^state(\.[A-Za-z0-9_-]+)+$/
export const isStatePath = (name: string) => PATH.test(name)

/** The field a name names, `undefined` when none. */
export const fieldOf = (name: string): Field | undefined => FIELDS.find((f) => f.name === name) ?? (isStatePath(name) ? statePath(name) : undefined)

/** The field a name names among `context.fields` (a list of its own, the Events tail's: no state paths there), or
 *  among the actor lists' FIELDS and state paths when the context names none. */
const fieldIn = (name: string, context: Context): Field | undefined =>
  context.fields === undefined ? fieldOf(name) : context.fields.find((f) => f.name === name)

/** What completion offers for a field: the field and its first operator (`turn>`, `state.`). */
const starter = (f: Field) => (f.values.kind === "number" ? `${f.name}>` : f.values.kind === "text" ? `${f.name}~` : `${f.name}:`)

// ---------------------------------------------------------------- printing

const NUMBER = /^-?\d+(\.\d+)?$/
const DURATION = /^(\d+)(s|m|h|d)$/
/** A word that parses back as the same text: no space, comma or quote, and not a number or a duration. */
const bare = (s: string) => s !== "" && /^[^\s,"\\]+$/.test(s) && !NUMBER.test(s) && !DURATION.test(s)

export const printValue = (v: Value): string => {
  switch (v._tag) {
    case "Number": return String(v.value)
    case "Duration": return `${v.amount}${v.unit}`
    case "Text": return bare(v.text) ? v.text : `"${v.text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
  }
}

export const printTerm = (t: Term): string => `${t.negated ? "-" : ""}${t.field}${t.op}${t.values.map(printValue).join(",")}`

/** The query as written, term by term in its own order. */
export const print = (q: Query): string => q.terms.map(printTerm).join(" ")

const rank = (name: string) => {
  const i = FIELDS.findIndex((f) => f.name === name)
  return i < 0 ? FIELDS.length : i
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The one text every query with this meaning has: values sorted and deduplicated within a term, then terms sorted
 *  (by field, in FIELDS' order, then state paths by name) and deduplicated. Saved views, job ids and the agent keep
 *  this. */
export const canonical = (q: Query): string => print(normalise(q))

/** `q` in canonical order: what `canonical` prints. */
export const normalise = (q: Query): Query => {
  const terms = q.terms.map((t) => {
    const seen = new Map<string, Value>()
    for (const v of t.values) seen.set(printValue(v), v)
    const values = [...seen.entries()].sort(([a], [b]) => cmp(a, b)).map(([, v]) => v)
    return { ...t, values: values as unknown as Term["values"] }
  })
  const unique = new Map<string, Term>()
  for (const t of terms) unique.set(printTerm(t), t)
  const sorted = [...unique.values()].sort((a, b) =>
    rank(a.field) - rank(b.field) || cmp(a.field, b.field) || Number(a.negated) - Number(b.negated) || cmp(a.op, b.op) || cmp(printTerm(a), printTerm(b)))
  return { terms: sorted }
}

// ---------------------------------------------------------------- parsing

/** An error, at its token: `at` and `length` in characters of the text, a message from the copy, and suggestions. */
export interface QueryError {
  readonly at: number
  readonly length: number
  readonly message: string
  readonly suggest: ReadonlyArray<string>
}

/** The last term, still being typed: a field's name not yet ended by its operator, or a field and operator without
 *  (the rest of) its value. Completion offers what fits there. */
export type Partial =
  | { readonly _tag: "Field"; readonly at: number; readonly prefix: string; readonly negated: boolean }
  | { readonly _tag: "Value"; readonly at: number; readonly field: string; readonly op: Op; readonly negated: boolean; readonly done: ReadonlyArray<Value> }

export type Parsed =
  | { readonly _tag: "Query"; readonly query: Query }
  | { readonly _tag: "Incomplete"; readonly query: Query; readonly partial: Partial }
  /** `before` is the query up to the token in error: what a list keeps showing. */
  | { readonly _tag: "Invalid"; readonly error: QueryError; readonly before: Query }

/** What `parse` may check against the connection: its actor types (a `type:` naming none of them is an error). */
export interface Context {
  readonly types?: ReadonlyArray<string> | undefined
  /** The fields this list takes, when not the actor lists' (FIELDS and state paths): the Events tail's
   *  (`EVENT_FIELDS`, ticket 221). */
  readonly fields?: ReadonlyArray<Field> | undefined
}

interface Token { readonly text: string; readonly at: number; readonly open: boolean }

/** The tokens of `s`: split at whitespace outside quotes. `open` when a quote runs to the end. */
const tokens = (s: string): ReadonlyArray<Token> => {
  const out: Array<Token> = []
  let i = 0
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i]!)) i++
    if (i >= s.length) break
    const at = i
    let quoted = false
    while (i < s.length && (quoted || !/\s/.test(s[i]!))) {
      if (quoted && s[i] === "\\" && i + 1 < s.length) { i += 2; continue }
      if (s[i] === '"') quoted = !quoted
      i++
    }
    out.push({ text: s.slice(at, i), at, open: quoted })
  }
  return out
}

const closest = (got: string, options: ReadonlyArray<string>): ReadonlyArray<string> => {
  const distance = (a: string, b: string) => {
    const d = Array.from({ length: b.length + 1 }, (_, j) => j)
    for (let i = 1; i <= a.length; i++) {
      let prev = d[0]!
      d[0] = i
      for (let j = 1; j <= b.length; j++) {
        const keep = d[j]!
        d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
        prev = keep
      }
    }
    return d[b.length]!
  }
  return options
    .map((o) => ({ o, d: o.startsWith(got) && got !== "" ? 0 : distance(got, o) }))
    .filter(({ d, o }) => d <= Math.max(1, Math.floor(o.length / 3)))
    .sort((a, b) => a.d - b.d || cmp(a.o, b.o))
    .slice(0, 3)
    .map(({ o }) => o)
}

const fail = (at: number, length: number, message: string, suggest: ReadonlyArray<string> = []): { readonly error: QueryError } =>
  ({ error: { at, length: Math.max(1, length), message, suggest } })

type TermResult = { readonly term: Term } | { readonly partial: Partial } | { readonly error: QueryError }

/** One raw value, `[at, end)` of the text: a word, or a quoted text. */
const readValue = (s: string, from: number, end: number): { readonly raw: string; readonly quoted: boolean; readonly next: number } | { readonly error: QueryError } => {
  if (s[from] === '"') {
    let i = from + 1, out = ""
    while (i < end && s[i] !== '"') {
      if (s[i] === "\\" && i + 1 < end) { out += s[i + 1]; i += 2; continue }
      out += s[i]; i++
    }
    if (i >= end) return fail(from, end - from, copy.query.error.unterminated)
    i++
    if (i < end && s[i] !== ",") return fail(i, end - i, copy.query.error.afterQuote)
    return { raw: out, quoted: true, next: i }
  }
  let i = from
  while (i < end && s[i] !== ",") {
    if (s[i] === '"') return fail(i, 1, copy.query.error.strayQuote)
    i++
  }
  return { raw: s.slice(from, i), quoted: false, next: i }
}

/** A raw value as the field takes it. */
const typed = (f: Field, op: Op, raw: string, quoted: boolean, at: number, context: Context): Value | { readonly error: QueryError } => {
  const len = quoted ? raw.length + 2 : raw.length
  const v = f.values
  switch (v.kind) {
    case "number":
      return !quoted && NUMBER.test(raw) ? num(Number(raw)) : fail(at, len, copy.query.error.number(f.name, quoted ? `"${raw}"` : raw))
    case "duration": {
      const m = quoted ? null : DURATION.exec(raw)
      return m === null ? fail(at, len, copy.query.error.duration(quoted ? `"${raw}"` : raw)) : duration(Number(m[1]), m[2] as Unit)
    }
    case "one-of":
      return v.values.includes(raw) ? text(raw) : fail(at, len, copy.query.error.unknownValue(f.name, raw), closest(raw, v.values))
    case "json":
      // (a comparison takes a number; `=` and `~` a number or text)
      if (op !== "=" && op !== "~") return !quoted && NUMBER.test(raw) ? num(Number(raw)) : fail(at, len, copy.query.error.number(f.name, quoted ? `"${raw}"` : raw))
      return !quoted && NUMBER.test(raw) && op === "=" ? num(Number(raw)) : text(raw)
    case "text":
    case "word":
      if (f.name === "type" && context.types !== undefined && context.types.length > 0 && !context.types.includes(raw))
        return fail(at, len, copy.query.error.unknownValue(f.name, raw), closest(raw, context.types))
      return text(raw)
  }
}

const OPS: ReadonlyArray<Op> = [">=", "<=", ":", "=", ">", "<", "~"]

/** One token as a term, or as the term still being typed (`last`: it ends the text). */
const parseTerm = (s: string, token: Token, last: boolean, context: Context): TermResult => {
  const end = token.at + token.text.length
  let i = token.at
  const negated = s[i] === "-"
  if (negated) i++
  if (i >= end) return last ? { partial: { _tag: "Field", at: i, prefix: "", negated } } : fail(token.at, 1, copy.query.error.negation)
  const name = /^[A-Za-z_][A-Za-z0-9_.-]*/.exec(s.slice(i, end))?.[0] ?? ""
  const afterName = i + name.length
  const op = OPS.find((o) => s.startsWith(o, afterName))
  const states = context.fields === undefined
  const known = context.fields ?? FIELDS
  if (op === undefined) {
    if (afterName === end && last && name !== "" && (known.some((f) => f.name.startsWith(name)) || (states && ("state.".startsWith(name) || name.startsWith("state.")))))
      return { partial: { _tag: "Field", at: i, prefix: name, negated } }
    return fail(token.at, token.text.length, copy.query.error.notATerm(token.text))
  }
  const f = fieldIn(name, context)
  if (f === undefined)
    return fail(i, name.length, copy.query.error.unknownField(name), closest(name, [...known.map((x) => x.name), ...(states ? ["state"] : [])]))
  const op2: Op = op === ":" && f.values.kind === "json" ? "=" : op
  if (!f.ops.includes(op2)) return fail(afterName, op.length, copy.query.error.operator(f.name, op, f.ops))
  const values: Array<Value> = []
  let j = afterName + op.length
  if (j >= end) return last ? { partial: { _tag: "Value", at: j, field: f.name, op: op2, negated, done: [] } } : fail(j - op.length, op.length, copy.query.error.emptyValue(f.name))
  for (;;) {
    if (j >= end || s[j] === ",") {
      // (an empty value: at the end of the text after a comma it is still being typed)
      if (j >= end && last && values.length > 0) return { partial: { _tag: "Value", at: j, field: f.name, op: op2, negated, done: values } }
      return fail(j >= end ? j - 1 : j, 1, copy.query.error.emptyValue(f.name))
    }
    const read = readValue(s, j, end)
    if ("error" in read) return read
    // (the last value of the text, still a prefix of one of the field's values: it is being typed, not wrong)
    if (last && read.next >= end && !read.quoted && f.values.kind === "one-of" && read.raw !== "" && !f.values.values.includes(read.raw) && f.values.values.some((x) => x.startsWith(read.raw)))
      return { partial: { _tag: "Value", at: end, field: f.name, op: op2, negated, done: values } }
    const v = typed(f, op2, read.raw, read.quoted, j, context)
    if ("error" in v) return v as { readonly error: QueryError }
    values.push(v)
    j = read.next
    if (j >= end) break
    j++ // (the comma)
  }
  if (values.length > 1 && op2 !== ":" && op2 !== "=" && op2 !== "~") return fail(afterName, op.length, copy.query.error.oneValue(op))
  return { term: { field: f.name, op: op2, values: values as unknown as Term["values"], negated } }
}

/** `s` as a query, a query being typed, or an error at its token. */
export const parse = (s: string, context: Context = {}): Parsed => {
  const ts = tokens(s)
  const terms: Array<Term> = []
  const endsInSpace = s.length > 0 && /\s$/.test(s)
  for (let n = 0; n < ts.length; n++) {
    const token = ts[n]!
    const last = n === ts.length - 1 && !endsInSpace
    if (token.open) return { _tag: "Invalid", error: fail(token.at + token.text.indexOf('"'), token.text.length - token.text.indexOf('"'), copy.query.error.unterminated).error, before: { terms } }
    const r = parseTerm(s, token, last, context)
    if ("error" in r) return { _tag: "Invalid", error: r.error, before: { terms } }
    if ("partial" in r) return { _tag: "Incomplete", query: { terms }, partial: r.partial }
    terms.push(r.term)
  }
  return { _tag: "Query", query: { terms } }
}

/** The query `parsed` runs: the query itself, the terms before the one being typed, or those before the error. */
export const runnable = (parsed: Parsed): Query =>
  parsed._tag === "Query" ? parsed.query : parsed._tag === "Incomplete" ? parsed.query : parsed.before

// ---------------------------------------------------------------- completion

export interface Option {
  /** What the option puts in place of the text from `from` to the end. */
  readonly insert: string
  /** The option as the list shows it. */
  readonly label: string
  readonly detail: string
  /** How many of the loaded rows it would match, when known. */
  readonly count: number | null
}

export interface Completion {
  readonly from: number
  readonly options: ReadonlyArray<Option>
}

export interface CompletionContext extends Context {
  /** How many loaded rows have each value of a field, where the list knows (`type` from its page). */
  readonly counts?: Readonly<Record<string, Readonly<Record<string, number>>>> | undefined
}

/** The fields' descriptions, by name (a state path is described as `state`). */
export const describe = (name: string): string =>
  copy.query.fields[(isStatePath(name) ? "state" : name) as keyof typeof copy.query.fields] ?? copy.query.fields.state

/** What fits at the end of `s`: fields where a term starts (or a field's name is being typed), a field's values
 *  after its operator (those that start with what is typed of the last one). */
export const complete = (s: string, context: CompletionContext = {}): Completion => {
  const ts = tokens(s)
  const lastToken = ts.length === 0 || /\s$/.test(s) ? undefined : ts[ts.length - 1]!
  if (lastToken?.open === true) return { from: s.length, options: [] }
  const from = lastToken?.at ?? s.length
  const typedText = lastToken?.text ?? ""
  const neg = typedText.startsWith("-") ? "-" : ""
  const body = typedText.slice(neg.length)
  const name = /^[A-Za-z_][A-Za-z0-9_.-]*/.exec(body)?.[0] ?? ""
  const op = OPS.find((o) => body.startsWith(o, name.length))
  if (op === undefined) {
    if (name.length !== body.length) return { from, options: [] }
    const fields = context.fields !== undefined ? context.fields.map((f) => ({ name: f.name, starter: starter(f) }))
      : [...FIELDS.map((f) => ({ name: f.name, starter: starter(f) })), { name: "state", starter: "state." }]
    return {
      from,
      options: fields.filter((f) => f.name.startsWith(name) && f.starter !== body)
        .map((f) => ({ insert: `${neg}${f.starter}`, label: f.starter, detail: describe(f.name), count: null }))
    }
  }
  const f = fieldIn(name, context)
  if (f === undefined) return { from, options: [] }
  const rest = body.slice(name.length + op.length)
  // (completion knows plain words only: a quoted value is typed whole)
  if (rest.includes('"')) return { from, options: [] }
  const parts = rest.split(",")
  const prefix = parts[parts.length - 1]!
  const done = parts.slice(0, -1)
  const known = f.values.kind === "one-of" ? f.values.values : f.name === "type" ? (context.types ?? []) : []
  const counts = context.counts?.[f.name] ?? {}
  const head = `${neg}${name}${op}${done.map((d) => `${d},`).join("")}`
  return {
    from,
    options: known.filter((v) => v.startsWith(prefix) && !done.includes(v)).map((v) => ({
      insert: `${head}${printValue(text(v))} `, label: `${f.name}${op}${v}`, detail: describe(f.name), count: counts[v] ?? null
    }))
  }
}

/** `s` with `option` accepted. */
export const accept = (s: string, completion: Completion, option: Option): string => `${s.slice(0, completion.from)}${option.insert}`

// ---------------------------------------------------------------- evaluation

/** An actor as a list evaluates a query over it: its listed row, and its inspect where the query needs it. */
export interface Subject {
  readonly type: string
  readonly key: string
  readonly turn?: number | undefined
  readonly active?: string | undefined
  readonly created?: string | undefined
  /** Its state and mode, from `inspect`, when the query reads them (`needs(q).detail`). */
  readonly detail?: { readonly state: Schema.Json; readonly mode: string | null } | undefined
}

/** What evaluating `q` needs: whether it reads each actor's inspect, and the fields nothing here serves. */
export const needs = (q: Query): { readonly detail: boolean; readonly unserved: ReadonlyArray<string> } => {
  const sources = q.terms.map((t) => ({ field: t.field, source: fieldOf(t.field)!.source }))
  return {
    detail: sources.some((s) => s.source.from === "detail"),
    unserved: [...new Set(sources.filter((s) => s.source.from === "unserved").map((s) => s.field))]
  }
}

/** The types `q` reads: those its `type:` terms allow, of `all`. */
export const typesOf = (q: Query, all: ReadonlyArray<string>): ReadonlyArray<string> =>
  all.filter((type) => q.terms.filter((t) => t.field === "type").every((t) => t.values.some((v) => v._tag === "Text" && v.text === type) !== t.negated))

const MS: Readonly<Record<Unit, number>> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }

const at = (json: Schema.Json, path: ReadonlyArray<string>): Schema.Json | undefined => {
  let here: unknown = json
  for (const p of path) {
    if (here === null || typeof here !== "object") return undefined
    here = (here as Record<string, unknown>)[p]
  }
  return here as Schema.Json | undefined
}

const compare = (op: Op, x: number, y: number) =>
  op === ">" ? x > y : op === "<" ? x < y : op === ">=" ? x >= y : op === "<=" ? x <= y : x === y

const one = (t: Term, v: Value, s: Subject, now: number): boolean => {
  const word = v._tag === "Text" ? v.text : printValue(v)
  switch (t.field) {
    case "type": return s.type === word
    case "key": return t.op === "~" ? s.key.includes(word) : s.key.startsWith(word)
    case "turn": return v._tag === "Number" && compare(t.op, s.turn ?? 0, v.value)
    case "since": {
      const last = s.active ?? s.created
      return v._tag === "Duration" && last !== undefined && now - Date.parse(last) <= v.amount * MS[v.unit]
    }
    case "mode": return s.detail !== undefined && s.detail.mode === word
  }
  if (isStatePath(t.field)) {
    if (s.detail === undefined) return false
    const got = at(s.detail.state, t.field.split(".").slice(1))
    if (t.op === "~") return got !== undefined && got !== null && (typeof got === "object" ? JSON.stringify(got) : String(got)).includes(word)
    if (t.op === "=") return v._tag === "Number" ? got === v.value : got === word
    const n = typeof got === "number" ? got : typeof got === "string" && got !== "" && NUMBER.test(got) ? Number(got) : undefined
    return n !== undefined && v._tag === "Number" && compare(t.op, n, v.value)
  }
  // (a field nothing here serves filters nothing: `needs` reports it, and the list says so)
  return true
}

/** Whether `s` matches `q`: every term (a space is and), each by any of its values (a comma is or), a `-` term by
 *  none of them. A field nothing here serves matches every actor; `needs` names it so a list says it did not filter. */
export const matches = (q: Query, s: Subject, now: number): boolean =>
  q.terms.every((t) => fieldOf(t.field)!.source.from === "unserved" || t.values.some((v) => one(t, v, s, now)) !== t.negated)

/** Where a query ran: on the provider (S10), or here over the page loaded (`more`: the page is not every actor). */
export type Where = { readonly _tag: "Provider" } | { readonly _tag: "Page"; readonly loaded: number; readonly more: boolean }

/** The note a list shows for where its query ran (gold when it ran on the page only). */
export const whereNote = (where: Where): string =>
  where._tag === "Provider" ? copy.query.provider : where.more ? copy.query.pageOnly(where.loaded) : copy.query.pageAll(where.loaded)

/** `q` over the page loaded: the rows that match, and the fields it could not filter on. */
export const evaluate = (q: Query, page: ReadonlyArray<Subject>, now: number) => ({
  rows: page.filter((s) => matches(q, s, now)),
  unserved: needs(q).unserved
})
