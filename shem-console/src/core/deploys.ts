/**
 * Deploys (C20, ticket 225): the versions the actors ran on, newest first, what each changed, and what began failing
 * after it; a version's detail; and the rollback note, never a rollback (that is ticket 428's, decision 1140).
 * Host-free, shared by the web's view and the terminal's (#369).
 *
 * What a connection can say about its deployments is where it runs (decision 1141), as `shem deployments` has it
 * (code/shem/src/shem/cli/deployments.ts): "no deployments" only where there is no deployment history at all.
 * - SQLite, memory and Cluster keep no code versions, and neither does a local Worker (Miniflare, `cloudflare-local`):
 *   **no deployments**, inherent, said as such and asked of no one; the screen sends no request for it.
 * - A deployed Worker (Cloudflare) and any Golem server, a local one included (`shem deployments golem -L`), keep
 *   them; Shem lists them only from the command line today and serves no route for them over a connection (#429),
 *   so they are **not served yet**, naming the command.
 * - When Shem serves them (#429), the `Deployments` Query answers `Listed`, and the list shows them newest first.
 *
 * The revision each actor last ran on and the handlers a version changed are Shem's to serve (#250, #258, S17): until
 * then they are marked unknown, never guessed. The screen's keys move, open, read again and go back: none writes.
 */
import { Effect, Schema } from "effect"
import { Component, Query, UiSchema } from "effect/ui"
import { ShemClient } from "./client.ts"
import { copy } from "./copy.ts"
import { TRAITS, type Traits } from "./cost.ts"
import { type Keeping, onLoopback } from "./keeping.ts"
import { measured } from "./actor-list.ts"
import { Shown } from "./hints.ts"
import type { Provider } from "./live.ts"
import type { Head } from "./screens.ts"

// ---------------------------------------------------------------- the answer

/** A version a provider keeps, as `shem deployments --json` lists it, with what the console adds where Shem serves
 *  it (`null` where it does not yet). */
export const Version = Schema.Struct({
  id: Schema.String,
  /** When it was deployed (RFC 3339), where the provider says. */
  created: Schema.NullOr(Schema.String),
  /** Who deployed it, where the provider says. */
  by: Schema.NullOr(Schema.String),
  current: Schema.Boolean,
  /** Its message, or label. */
  message: Schema.NullOr(Schema.String),
  /** The commit it was built from, where the provider says. */
  commit: Schema.NullOr(Schema.String),
  /** The handlers it changed (S17), `null` while not served. */
  handlers: Schema.NullOr(Schema.Array(Schema.String)),
  /** The actors that last ran on it (#250, #258), `null` while not served. */
  actorsLast: Schema.NullOr(Schema.Number),
  /** The defects that began after it, `null` while not served. */
  defectsSince: Schema.NullOr(Schema.Number),
  /** The actors whose state it cannot read, `null` while not served. */
  cannotRead: Schema.NullOr(Schema.Array(Schema.Struct({ type: Schema.String, key: Schema.String })))
})
export type Version = typeof Version.Type

/** What a connection says of its deployments. */
export const DeploysAnswer = UiSchema.TaggedEnum({
  /** The provider keeps no code versions (inherent): no deployments. */
  None: {},
  /** The provider keeps them, but Shem serves no route for them yet; `instead` is the command that lists them. */
  NotServed: { instead: Schema.String },
  /** The connection names no provider, so whether it keeps any is not known. */
  Unknown: {},
  Listed: { versions: Schema.Array(Version) }
})
export type DeploysAnswer = typeof DeploysAnswer.Type

// ---------------------------------------------------------------- what each provider keeps

/** What the connection at `url` on `provider` keeps (unnamed: not known), from decision 984's traits (`traits`, for a
 *  check's planted table): what the provider keeps on loopback, where its local form runs, else deployed. */
export const keepingOf = (provider: Provider | undefined, url: string, traits: Readonly<Record<Provider, Traits>> = TRAITS): Keeping => {
  const t = traits[provider ?? "unknown"].deploys
  return onLoopback(url) ? t.loopback : t.deployed
}
export type { Keeping }

/** What the connection says of its deployments without asking anyone: what it keeps. */
export const answerOf = (k: Keeping): DeploysAnswer => {
  switch (k.keeps) {
    case "none": return DeploysAnswer.None()
    case "unknown": return DeploysAnswer.Unknown()
    case "versions": return DeploysAnswer.NotServed({ instead: k.command ?? ["shem", "deployments"].join(" ") })
  }
}

/** The connection's deployments. Shem serves none over a connection yet (decision 1141), so this sends no request:
 *  it answers from what the provider keeps. A Shem that serves them answers `Listed` here. */
export class Deployments extends Query.Service<Deployments>()("shem-console/Deployments", {
  args: { generation: Schema.Number },
  success: DeploysAnswer,
  error: Schema.String,
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return () => Effect.succeed(answerOf(keepingOf(client.connection.provider, client.connection.url)))
  }))
}

// ---------------------------------------------------------------- the Logic

export const DeploysMessage = UiSchema.TaggedEnum({
  MovedCursor: { by: Schema.Number },
  /** Open the version under the cursor: its detail. */
  RequestedOpen: {},
  /** Read the deployments again. */
  RequestedRefresh: {},
  /** The deployments answered (the query's `onChange`): the frame is told how many versions are listed. */
  Answered: {},
  /** The props named another connection: its cursor starts again. */
  ChangedConnection: { connection: Schema.String },
  /** The web's card, as the browser measured it (ticket 441): its width, the cells' `ch`, or the headers' (ticket
   *  439), in CSS pixels. */
  MeasuredCard: { width: Schema.optional(Schema.Number), ch: Schema.optional(Schema.Number), head: Schema.optional(Schema.Number) }
})
export type DeploysMessage = typeof DeploysMessage.Type

export const DeploysEvents = UiSchema.TaggedEnum({
  /** A version opened: the frame shows its detail. */
  OpenedVersion: { version: Schema.String },
  /** What the list shows, for the frame's key hints (ticket 475): told only where the host asks (`tells`). */
  Shown: Shown.fields
})

export const DeploysModel = Schema.Struct({
  connection: Schema.String, generation: Schema.Number, cursor: Schema.Number,
  /** The web's card as measured (ticket 441), what `fitCard` fits the columns to; absent in the terminal. */
  card: Schema.optional(Schema.Struct({ width: Schema.optional(Schema.Number), ch: Schema.optional(Schema.Number), head: Schema.optional(Schema.Number) }))
})
export type DeploysModel = typeof DeploysModel.Type

export const deploysInit = (connection: string): DeploysModel => ({ connection, generation: 0, cursor: 0 })

/** The versions newest first: by when each was deployed, the undated last, else as the provider listed them. */
export const newestFirst = (versions: ReadonlyArray<Version>): ReadonlyArray<Version> =>
  versions.map((v, i) => ({ v, i })).sort((a, b) => {
    if (a.v.created === null || b.v.created === null) return a.v.created === b.v.created ? a.i - b.i : a.v.created === null ? 1 : -1
    const d = Date.parse(b.v.created) - Date.parse(a.v.created)
    return d !== 0 && !Number.isNaN(d) ? d : a.i - b.i
  }).map(({ v }) => v)

const listedOf = (answer: DeploysAnswer | undefined): ReadonlyArray<Version> =>
  answer !== undefined && answer._tag === "Listed" ? newestFirst(answer.versions) : []

export const reduce = (model: DeploysModel, message: DeploysMessage, versions: number): DeploysModel => {
  switch (message._tag) {
    case "MovedCursor":
      return versions === 0 ? model : { ...model, cursor: Math.min(versions - 1, Math.max(0, model.cursor + message.by)) }
    case "RequestedRefresh":
      return { ...model, generation: model.generation + 1 }
    case "ChangedConnection":
      return message.connection === model.connection ? model : { ...deploysInit(message.connection), ...(model.card === undefined ? {} : { card: model.card }) }
    case "MeasuredCard":
      return { ...model, card: measured(model.card, message) }
    case "RequestedOpen":
    case "Answered":
      return model
  }
}

const answerIn = (result: { readonly _tag: string; readonly value?: unknown } | undefined): DeploysAnswer | undefined =>
  result !== undefined && result._tag === "Success" ? result.value as DeploysAnswer : undefined

export const DeploysLogic = Component.define({
  name: "Deploys",
  props: Schema.Struct({
    connection: Schema.String,
    /** The connection's URL, as the user gave it: whether it is on loopback, where a provider's local form runs. */
    url: Schema.String,
    provider: Schema.optional(Schema.Literals(["memory", "sqlite", "effect-cluster", "cloudflare", "golem", "unknown"])),
    /** The version whose detail is shown; absent on the list. */
    version: Schema.optional(Schema.String),
    active: Schema.Boolean,
    /** The host's estimate of the list's room, in cells, until the card is measured (ticket 441). */
    width: Schema.optional(Schema.Number),
    /** Whether the host draws key hints from what the list shows: it is told `Shown` (ticket 475). */
    tells: Schema.optional(Schema.Boolean)
  }),
  model: DeploysModel,
  message: DeploysMessage,
  events: DeploysEvents,
  queries: { deployments: { query: Deployments, args: ({ model }) => ({ generation: model.generation }), onChange: () => DeploysMessage.Answered() } }
}).logic({
  init: ($) => deploysInit($.props.connection),
  onPropsChange: (props, previous) => props.connection !== previous.connection ? DeploysMessage.ChangedConnection({ connection: props.connection }) : undefined,
  update: ($, message) => {
    const versions = listedOf(answerIn($.queries.deployments as never))
    const next = reduce($.model, message, versions.length)
    if (message._tag === "Answered") return $.props.tells === true ? $.set(next).emit(DeploysEvents.Shown({ rows: versions.length })) : next
    if (message._tag !== "RequestedOpen") return next
    const v = versions[$.model.cursor]
    return v === undefined ? next : $.set(next).emit(DeploysEvents.OpenedVersion({ version: v.id }))
  }
})

// ---------------------------------------------------------------- the screen, as data

export const deploysCopy = copy.deploys
/** Deploys' key hints, both hosts' (the web's status bar draws them). */
export const deploysHints = copy.keys.deploys

export interface VersionRow {
  readonly id: string
  readonly deployed: string
  readonly by: string
  readonly commit: string
  readonly change: string
  readonly actorsLast: string
  readonly defectsSince: string
  readonly current: boolean
  readonly selected: boolean
  /** The row's cells, one per head of `DEPLOY_HEADS`, in its order. */
  readonly cells: ReadonlyArray<string>
}

/** The list's columns as heads, for a host that fits them to its card (`fitCard`, ticket 441) and names those that
 *  went: the version and the current mark always shown; who, the commit, when, what changed, then the counts go
 *  first. */
export const DEPLOY_HEADS: ReadonlyArray<Head> = ([
  ["version", 12, null], ["deployed", 20, 3], ["by", 12, 0], ["commit", 9, 1], ["change", 18, 2], ["actorsLast", 8, 4], ["defectsSince", 8, 5], ["current", 7, null]
] as const).map(([id, want, drop], i): Head => ({ id, label: copy.deploys.columns[i]!, sort: null, order: "none", path: null, want, drop }))

export interface VersionDetail {
  readonly id: string
  readonly current: boolean
  /** Each fact; `why` says why one is unknown (Shem does not report it yet). */
  readonly facts: ReadonlyArray<{ readonly head: string; readonly value: string; readonly unknown: boolean; readonly why: string | null }>
}

export interface DeploysScreen {
  readonly title: string
  readonly lede: string
  readonly state: "loading" | "failed" | "none" | "not-served" | "unknown" | "listed"
  /** What the screen says in place of (or above) its rows. */
  readonly note: string | null
  /** The command that lists them, where Shem does not serve them. */
  readonly instead: string | null
  readonly columns: ReadonlyArray<string>
  /** The columns as heads, which a host fits to its card (`fitCard`); a row's cells follow them. */
  readonly heads: ReadonlyArray<Head>
  readonly rows: ReadonlyArray<VersionRow>
  /** The provider's rollback, as a note: rollback itself is ticket 428's, so it is never an action here. */
  readonly rollback: { readonly title: string; readonly lead: string; readonly text: string; readonly offered: false }
  /** The version asked for, when the screen shows one. */
  readonly detail: VersionDetail | null
  /** Why a version asked for is not shown. */
  readonly missing: string | null
}

const C = copy.deploys
const orUnknown = (n: number | null) => n === null ? C.unknownMark : String(n)

export const deploysScreen = (input: {
  readonly model: DeploysModel
  readonly props: { readonly connection: string; readonly url: string; readonly provider?: Provider | undefined; readonly version?: string | undefined; readonly app?: string | undefined }
  readonly answer: DeploysAnswer | "loading" | "failed"
  readonly failure?: string | undefined
}): DeploysScreen => {
  const { model, props } = input
  const traits = keepingOf(props.provider, props.url)
  // (another connection's model shows nothing of its own)
  const answer = model.connection === props.connection ? input.answer : "loading"
  const versions = typeof answer === "object" ? listedOf(answer) : []
  const base = {
    title: C.title, lede: C.lede(props.app ?? props.connection), columns: C.columns, heads: DEPLOY_HEADS,
    rollback: { title: C.rollback, ...traits.rollback, offered: false as const }, detail: null, missing: null, instead: null, rows: []
  }
  if (answer === "loading") return { ...base, state: "loading", note: C.loading }
  if (answer === "failed") return { ...base, state: "failed", note: C.failed(input.failure ?? C.notGiven) }
  switch (answer._tag) {
    case "None": return { ...base, state: "none", note: C.none(traits.label) }
    case "Unknown": return { ...base, state: "unknown", note: C.unknown }
    case "NotServed": return { ...base, state: "not-served", note: C.notServed(traits.label), instead: answer.instead }
    case "Listed": break
  }
  const rows = versions.map((v, i): VersionRow => {
    const r = {
      id: v.id, deployed: v.created ?? C.notGiven, by: v.by ?? C.notGiven, commit: v.commit ?? C.notGiven,
      change: v.handlers === null ? C.unknownMark : v.handlers.join(", "),
      actorsLast: orUnknown(v.actorsLast), defectsSince: orUnknown(v.defectsSince), current: v.current, selected: i === model.cursor
    }
    return { ...r, cells: [r.id, r.deployed, r.by, r.commit, r.change, r.actorsLast, r.defectsSince, r.current ? C.current : ""] }
  })
  const asked = props.version === undefined ? undefined : versions.find((v) => v.id === props.version)
  return {
    ...base, state: "listed", rows, note: rows.length === 0 ? C.empty : null,
    detail: asked === undefined ? null : detailOf(asked),
    missing: props.version !== undefined && asked === undefined ? C.detail.missing(props.version) : null
  }
}

/** A version's detail: what it is, what it changed, the actors it cannot read and the defects that began after it,
 *  each marked unknown where Shem serves no answer yet. */
export const detailOf = (v: Version): VersionDetail => {
  const H = copy.deploys.detail.heads
  const fact = (head: string, value: string | null, unknown = false) =>
    ({ head, value: value ?? (unknown ? C.unknownMark : C.notGiven), unknown: value === null && unknown, why: value === null && unknown ? C.unknownWhy : null })
  return {
    id: v.id, current: v.current,
    facts: [
      fact(H.deployed, v.created), fact(H.by, v.by), fact(H.commit, v.commit), fact(H.message, v.message),
      fact(H.handlers, v.handlers === null ? null : v.handlers.join(", "), true),
      fact(H.cannotRead, v.cannotRead === null ? null : v.cannotRead.map((a) => `${a.type} ${a.key}`).join(", "), true),
      fact(H.defects, v.defectsSince === null ? null : String(v.defectsSince), true)
    ]
  }
}
