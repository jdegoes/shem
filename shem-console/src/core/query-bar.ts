/**
 * The query bar (guide §3, C6): a query typed, completed as it is typed, its error pointing at its token, and the
 * actors it matches. Host-free: Actors (#200) and every list that filters mount it; the harness app opens it alone.
 *
 * Where it runs: a provider that serves the filter (S10, #251) would run it; none does yet, so the bar reads one
 * page of actors (`ONE_PAGE` across the types the query allows, each actor's inspect too when the query reads its
 * state or mode) and filters that page here, and its note says so (`whereNote`): "filtered on this page only" when
 * the page is not every actor.
 */
import { Effect, Schema } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { ShemClient } from "./client.ts"
import { copy } from "./copy.ts"
import type { ShemError } from "./domain.ts"
import { accept, complete, type Completion, evaluate, needs, parse, type Parsed, runnable, typesOf, type Where, whereNote } from "./query.ts"

/** An actor as the bar filters it: its listed row, and its state and mode where the query reads them. */
export const Subject = Schema.Struct({
  type: Schema.String,
  key: Schema.String,
  turn: Schema.optional(Schema.Number),
  active: Schema.optional(Schema.String),
  created: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.Struct({ state: Schema.Json, mode: Schema.NullOr(Schema.String) }))
})
export type Subject = typeof Subject.Type

/** What a page read covers: the types read, whether each actor's inspect was read too, and the most rows read. */
export const PageArgs = Schema.Struct({ types: Schema.Array(Schema.String), detail: Schema.Boolean, limit: Schema.Number })
export type PageArgs = typeof PageArgs.Type

export const QueryBarMessage = UiSchema.TaggedEnum({
  ChangedText: { text: Schema.String },
  MovedCompletion: { by: Schema.Number },
  AcceptedCompletion: {},
  LoadedPage: { args: PageArgs, rows: Schema.Array(Subject), more: Schema.Boolean },
  FailedPage: { args: PageArgs, message: Schema.String }
})
export type QueryBarMessage = typeof QueryBarMessage.Type

export const QueryBarModel = Schema.Struct({
  text: Schema.String,
  /** The completion option the cursor is on. */
  selected: Schema.Number,
  /** The page read, and what it covers; `null` before the first answer. */
  page: Schema.NullOr(Schema.Struct({ args: PageArgs, rows: Schema.Array(Subject), more: Schema.Boolean })),
  /** The read in flight, `null` when none. */
  loading: Schema.NullOr(PageArgs),
  error: Schema.NullOr(Schema.String)
})
export type QueryBarModel = typeof QueryBarModel.Type

/** The most actors the bar reads (one page, across the types the query allows). */
export const ONE_PAGE = 200

/** One page read over `client`: the first `limit` actors of the types, in order (each type's in key order, as Shem
 *  lists them), each with its inspect when `detail`; `more` when the types hold more than were read. */
export const readPage = (args: PageArgs): Effect.Effect<QueryBarMessage, never, ShemClient> =>
  Effect.gen(function*() {
    const client = yield* ShemClient
    const rows: Array<Subject> = []
    let more = false
    for (const type of args.types) {
      if (rows.length >= args.limit) { more = true; break }
      const page = yield* client.actors(type, { limit: args.limit - rows.length, after: null })
      for (const a of page.actors) rows.push({ type, ...a })
      if (page.next !== null) more = true
    }
    const read = args.detail
      ? yield* Effect.forEach(rows, (r) =>
        client.inspect(r.type, r.key).pipe(
          Effect.map((d): Subject => ({ ...r, detail: { state: d.state, mode: d.mode?.name ?? null } })),
          // (an actor that cannot be read matches no term on its state)
          Effect.catch(() => Effect.succeed(r))), { concurrency: 8 })
      : rows
    return QueryBarMessage.LoadedPage({ args: { ...args, types: [...args.types] }, rows: read, more })
  }).pipe(Effect.catch((e: ShemError) => Effect.succeed(QueryBarMessage.FailedPage({ args: { ...args, types: [...args.types] }, message: e.message }))))

export class LoadQueryPage extends Command.Service<LoadQueryPage>()("shem-console/LoadQueryPage", {
  args: PageArgs.fields,
  success: QueryBarMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return (args) => readPage(args).pipe(Effect.provideService(ShemClient, client))
  }))
}

export const QueryBarProps = Schema.Struct({
  /** The query it opens with. */
  text: Schema.optional(Schema.String),
  /** The connection's actor types: completion offers them, and a `type:` naming none is an error. */
  types: Schema.Array(Schema.String),
  /** The most actors it reads (`ONE_PAGE` when not given). */
  limit: Schema.optional(Schema.Number),
  active: Schema.Boolean,
  rows: Schema.Number,
  width: Schema.Number
})
export type QueryBarProps = typeof QueryBarProps.Type

const sameArgs = (a: PageArgs, b: PageArgs) => a.detail === b.detail && a.limit === b.limit && a.types.length === b.types.length && a.types.every((t, i) => t === b.types[i])
const covers = (have: PageArgs, want: PageArgs) => (have.detail || !want.detail) && have.limit === want.limit && want.types.every((t) => have.types.includes(t))

/** What `text` needs read: the types its `type:` terms allow, and whether it reads each actor's inspect. */
export const pageArgsOf = (text: string, types: ReadonlyArray<string>, limit = ONE_PAGE): PageArgs => {
  const q = runnable(parse(text, { types }))
  return { types: [...typesOf(q, types)], detail: needs(q).detail, limit }
}

/** The completion at the end of the text, with the counts the page knows. */
export const completionOf = (model: QueryBarModel, types: ReadonlyArray<string>): Completion => {
  const counts: Record<string, number> = {}
  for (const r of model.page?.rows ?? []) counts[r.type] = (counts[r.type] ?? 0) + 1
  return complete(model.text, { types, counts: { type: counts } })
}

export const init = (props: QueryBarProps): QueryBarModel => ({ text: props.text ?? "", selected: 0, page: null, loading: null, error: null })

/** The bar's rules, host-free; `load` is the read to start, when the text needs one the page does not cover. */
export const reduce = (model: QueryBarModel, message: QueryBarMessage, types: ReadonlyArray<string>, limit = ONE_PAGE): { readonly model: QueryBarModel; readonly load: PageArgs | null } => {
  const next = (m: QueryBarModel) => {
    const want = pageArgsOf(m.text, types, limit)
    if (m.page !== null && covers(m.page.args, want)) return { model: m, load: null }
    if (m.loading !== null && sameArgs(m.loading, want)) return { model: m, load: null }
    return { model: { ...m, loading: want }, load: want }
  }
  switch (message._tag) {
    case "ChangedText":
      return message.text === model.text ? { model, load: null } : next({ ...model, text: message.text, selected: 0 })
    case "MovedCompletion": {
      const n = completionOf(model, types).options.length
      return { model: n === 0 ? model : { ...model, selected: (model.selected + message.by + n * 8) % n }, load: null }
    }
    case "AcceptedCompletion": {
      const c = completionOf(model, types)
      const option = c.options[Math.min(model.selected, c.options.length - 1)]
      return option === undefined ? { model, load: null } : next({ ...model, text: accept(model.text, c, option), selected: 0 })
    }
    case "LoadedPage":
      // (an answer to a read the text no longer wants is dropped: the newer one is in flight)
      return model.loading === null || !sameArgs(model.loading, message.args)
        ? { model, load: null }
        : { model: { ...model, loading: null, error: null, page: { args: message.args, rows: message.rows, more: message.more } }, load: null }
    case "FailedPage":
      return model.loading === null || !sameArgs(model.loading, message.args)
        ? { model, load: null }
        : { model: { ...model, loading: null, error: message.message }, load: null }
  }
}

export const QueryBarDef = { name: "QueryBar", props: QueryBarProps, model: QueryBarModel, message: QueryBarMessage } as const

export const QueryBarLogic = Component.define(QueryBarDef).logic({
  init: ($) => {
    const model = init($.props)
    const want = pageArgsOf(model.text, $.props.types, $.props.limit)
    return $.set({ ...model, loading: want }).run(LoadQueryPage.make(want))
  },
  update: ($, message) => {
    const { model, load } = reduce($.model, message, $.props.types, $.props.limit)
    return load === null ? model : $.set(model).run(LoadQueryPage.make(load))
  }
})

// ---------------------------------------------------------------- the view model both hosts draw

export interface QueryBarScreen {
  readonly text: string
  /** The error under the text, in rose: its line, and the caret under its token (`^` under each character). */
  readonly error: { readonly line: string; readonly caret: string; readonly suggest: string | null } | null
  readonly completion: ReadonlyArray<{ readonly label: string; readonly detail: string; readonly count: string; readonly selected: boolean }>
  readonly count: string | null
  /** Where the query ran (gold while it ran on the page only), and what it could not filter on. */
  readonly where: string | null
  readonly gold: boolean
  readonly unserved: string | null
  readonly rows: ReadonlyArray<{ readonly type: string; readonly key: string; readonly turn: string }>
  /** Loading, a failure, or an empty result, in place of the rows. */
  readonly placeholder: string | null
}

export const whereOf = (model: QueryBarModel): Where | null =>
  model.page === null ? null : { _tag: "Page", loaded: model.page.rows.length, more: model.page.more }

export const queryBarScreen = (model: QueryBarModel, props: Pick<QueryBarProps, "types" | "rows">, now: number): QueryBarScreen => {
  const parsed: Parsed = parse(model.text, { types: props.types })
  const q = runnable(parsed)
  const result = model.page === null ? null : evaluate(q, model.page.rows, now)
  const options = completionOf(model, props.types).options
  const where = whereOf(model)
  return {
    text: model.text,
    error: parsed._tag !== "Invalid" ? null : {
      line: copy.query.error.at(parsed.error.at + 1, parsed.error.message),
      caret: `${" ".repeat(parsed.error.at)}${"^".repeat(parsed.error.length)}`,
      suggest: parsed.error.suggest.length === 0 ? null : copy.query.error.suggest(parsed.error.suggest)
    },
    completion: options.map((o, i) => ({ label: o.label, detail: o.detail, count: o.count === null ? "" : String(o.count), selected: i === Math.min(model.selected, options.length - 1) })),
    count: result === null ? null : parsed._tag === "Invalid" ? copy.query.lastValid : copy.query.count(result.rows.length),
    where: where === null ? null : whereNote(where),
    gold: where !== null && where._tag === "Page",
    unserved: result === null || result.unserved.length === 0 ? null : copy.query.unserved(result.unserved),
    rows: (result?.rows ?? []).slice(0, Math.max(0, props.rows)).map((r) => ({ type: r.type, key: r.key, turn: String(r.turn ?? 0) })),
    placeholder: model.error !== null ? copy.failed(model.error) : model.page === null ? copy.query.loading : result!.rows.length === 0 ? copy.query.empty : null
  }
}
