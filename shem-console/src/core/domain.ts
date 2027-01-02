/**
 * The console's domain: what Shem's inspection routes answer, as Schemas (decision 496). The core decodes every
 * answer through these, so a host never sees an undecoded body.
 *
 * - `GET /<actor>?limit&after` is an `ActorPage`;
 * - `GET /<actor>/<key>` is an `ActorDetail`;
 * - `GET /?events` is NDJSON, one `ShemEvent` a line;
 * - `GET /?calls&actor&key&state` is a `CallPage` (ticket 206).
 *
 * No DOM or terminal import here, nor in any file of `src/core/` (test/unit/package-boundary.test.ts).
 */
import { Schema } from "effect"

/** One live actor of a type, as a page of `GET /<actor>` lists it, with its type added. */
export const ActorRow = Schema.Struct({
  type: Schema.String,
  key: Schema.String,
  created: Schema.optional(Schema.String),
  active: Schema.optional(Schema.String),
  turn: Schema.optional(Schema.Number)
})
export type ActorRow = typeof ActorRow.Type

/** A page of `GET /<actor>`: its rows (each given its type) and the cursor of the next page, `null` on the last. */
export const ActorPage = Schema.Struct({
  actor: Schema.String,
  actors: Schema.Array(Schema.Struct({
    key: Schema.String,
    created: Schema.optional(Schema.String),
    active: Schema.optional(Schema.String),
    turn: Schema.optional(Schema.Number)
  })),
  next: Schema.NullOr(Schema.String)
})
export type ActorPage = typeof ActorPage.Type

/** The mode an actor is in: its name, its state (`null` for a mode that is a call) and a nested mode. */
export interface ActorMode {
  readonly name: string
  readonly state: Schema.Json
  readonly mode?: ActorMode | null | undefined
}
export const ActorMode: Schema.Codec<ActorMode> = Schema.Struct({
  name: Schema.String,
  state: Schema.Json,
  mode: Schema.optional(Schema.NullOr(Schema.suspend((): Schema.Codec<ActorMode> => ActorMode)))
})

/** `GET /<actor>/<key>`: one actor as its provider keeps it. The first slice shows its header and its state, raw. */
/** One method as Shem serves it (`GET /<actor>?methods`, ticket 459): its name and each part's JSON Schema; `argument`
 *  left out for a method taking none, and `emits`, `receives` and `error` only where declared. */
export const ServedMethod = Schema.Struct({
  name: Schema.String,
  argument: Schema.optional(Schema.Json),
  result: Schema.Json,
  emits: Schema.optional(Schema.Json),
  receives: Schema.optional(Schema.Json),
  error: Schema.optional(Schema.Json)
})
export type ServedMethod = typeof ServedMethod.Type
/** An actor type's methods, in its definition's order (ticket 459). */
export const MethodList = Schema.Struct({ actor: Schema.String, methods: Schema.Array(ServedMethod) })
export type MethodList = typeof MethodList.Type

/** An actor type's static graph (`GET /<actor>?permissions`, Shem's ticket 512): what its implementation declares it
 *  may reach, as `Actor.permissions` says it, each a sorted list of names. It is the graph at the level of types, not
 *  keys or methods, read from the definition alone, so no actor is woken. */
export const Permissions = Schema.Struct({
  actor: Schema.String,
  /** The functions it calls. */
  functions: Schema.Array(Schema.String),
  /** The actor types it calls. */
  calls: Schema.Array(Schema.String),
  /** The actor types it creates. */
  creates: Schema.Array(Schema.String),
  /** Shem's own services it uses (a timer's sleep, a function's clock). */
  core: Schema.Array(Schema.String)
})
export type Permissions = typeof Permissions.Type
/** The kinds of a static graph's edges, in the order the Graph tab draws them. */
export const PERMISSION_KINDS = ["functions", "calls", "creates", "core"] as const
export type PermissionKind = typeof PERMISSION_KINDS[number]

/** A loop harness's spend, as its inspect carries it (Shem's ticket 513, decision 1182): its model steps against
 *  `limit`, its `maxSteps`, one entry per running prompt under its serving handle, and `prompts: []` while none runs.
 *  Other actors have no `spend` key. */
export const Spend = Schema.Struct({
  unit: Schema.Literal("steps"),
  limit: Schema.Number,
  prompts: Schema.Array(Schema.Struct({ handle: Schema.String, steps: Schema.Number }))
})
export type Spend = typeof Spend.Type

export const ActorDetail = Schema.Struct({
  actor: Schema.String,
  key: Schema.String,
  turn: Schema.Number,
  readable: Schema.Boolean,
  reason: Schema.optional(Schema.String),
  state: Schema.Json,
  mode: Schema.NullOr(ActorMode),
  calls: Schema.Array(Schema.Json),
  serving: Schema.Array(Schema.Json),
  timers: Schema.Array(Schema.Json),
  outbox: Schema.Array(Schema.Json),
  /** A loop harness's spend (ticket 551); absent for every other actor. */
  spend: Schema.optional(Spend)
})
export type ActorDetail = typeof ActorDetail.Type

/** The wires `GET /?events` reports. */
export const Wire = Schema.Literals(["init", "invoke", "call", "element", "end"])
export type Wire = typeof Wire.Type

/** One line of `GET /?events`: a wire delivered. Values stay out (Shem's guide, Events and HTTP). */
export const ShemEvent = Schema.Struct({
  at: Schema.String,
  actor: Schema.String,
  key: Schema.String,
  wire: Wire,
  method: Schema.optional(Schema.String),
  handle: Schema.optional(Schema.String),
  end: Schema.optional(Schema.String),
  toCaller: Schema.optional(Schema.Boolean)
})
export type ShemEvent = typeof ShemEvent.Type

/** What the events stream is scoped to: everything, an actor type, or one actor. */
export const EventScope = Schema.Struct({
  actor: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String)
})
export type EventScope = typeof EventScope.Type

/**
 * A write refused because what it expected no longer holds (decisions 758, 762): the actor is at another turn than
 * the one the write was previewed at. Shem serves no such guard yet; it comes with the operator writes, from ticket
 * 242, whose input carries the turn it expects. This is the body the console reads then, `409 {"refused": {...}}`,
 * provisional until 242 fixes it (decision 1151).
 */
export const Refusal = Schema.TaggedUnion({
  ExpectedTurn: {
    actor: Schema.Struct({ actor: Schema.String, key: Schema.String }),
    expected: Schema.Int,
    turn: Schema.Int,
    /** The turn that moved it, where Shem names it: its method and when it was stored. */
    by: Schema.optional(Schema.Struct({ method: Schema.String, at: Schema.String }))
  }
})
export type Refusal = typeof Refusal.Type

/** A failure of the Shem client, as a view shows it: its kind and one line; a refusal's reason where Shem gave one,
 *  and a 501's `instead` (what to use where the provider serves no such write). */
export class ShemError extends Schema.TaggedError<ShemError>()("ShemError", {
  kind: Schema.Literals(["unreachable", "refused", "unsupported", "not-found", "bad-answer"]),
  status: Schema.NullOr(Schema.Number),
  message: Schema.String,
  refusal: Schema.optional(Refusal),
  instead: Schema.optional(Schema.String),
  /** A method's typed error, as Shem answers a call that failed with one (422 `{"error": ...}`, ticket 461). */
  failure: Schema.optional(Schema.Json)
}) {}

/** An actor's identity, as a screen names it. */
export const ActorId = Schema.Struct({ type: Schema.String, key: Schema.String })
export type ActorId = typeof ActorId.Type

/** An actor's turn: how many turns it has stored, `0` before its first. */
export const Turn = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
export type Turn = typeof Turn.Type

/** An actor on a connection, by the connection's name: what a deep link and a job name (C7). */
export const ActorRef = Schema.Struct({ connection: Schema.String, type: Schema.String, key: Schema.String })
export type ActorRef = typeof ActorRef.Type

/** How a call ended, as Shem prints its end: exactly one of `result`, `error`, `defect` or `interrupted`. */
export const End = Schema.Union([
  Schema.Struct({ result: Schema.Json }),
  Schema.Struct({ error: Schema.Json }),
  Schema.Struct({ defect: Schema.Json }),
  Schema.Struct({ interrupted: Schema.Literal(true) })
])
export type End = typeof End.Type

/** The end's tag: a call's status once it has ended. */
export const EndTag = Schema.Literals(["result", "error", "defect", "interrupted"])
export type EndTag = typeof EndTag.Type

export const endTagOf = (end: End): EndTag =>
  "result" in end ? "result" : "error" in end ? "error" : "defect" in end ? "defect" : "interrupted"

/** An actor as Shem's receipts and timers name it. */
export const Target = Schema.Struct({ actor: Schema.String, key: Schema.String })
export type Target = typeof Target.Type

/** What `shem submit` prints and `POST /<actor>/<key>/<method>/receipts` answers: the call's receipt. */
export const Receipt = Schema.Struct({ actor: Target, method: Schema.String, handle: Schema.String })
export type Receipt = typeof Receipt.Type

/** What `shem trigger --at` prints: a timed call's reference, for `shem timers cancel`. */
export const TimerRef = Schema.Struct({ actor: Target, method: Schema.String, timer: Schema.String })
export type TimerRef = typeof TimerRef.Type

/** What a kept call is to (`GET /?calls`, ticket 206): an actor's method, a function, or the platform's agent of a call
 *  its reader does not read. */
export const CallTarget = Schema.Union([
  Schema.Struct({ actor: Schema.String, key: Schema.String, method: Schema.String }),
  Schema.Struct({ fn: Schema.String }),
  Schema.Struct({ agent: Schema.String, actor: Schema.String, key: Schema.optional(Schema.String) })
])
export type CallTarget = typeof CallTarget.Type

/** One kept call, as `shem calls --json` lists it (code/shem's `ListedCall`): its kind, target and handle, its status,
 *  an ended one's end tag, and the times a provider keeps (`submitted`, `ended`, ISO 8601). */
export const ListedCall = Schema.Struct({
  kind: Schema.Literals(["submitted", "triggered", "timed", "open", "unread"]),
  target: CallTarget,
  handle: Schema.String,
  status: Schema.Literals(["running", "pending", "ended"]),
  end: Schema.optional(Schema.Literals(["result", "error", "interrupted", "defect"])),
  at: Schema.optional(Schema.String),
  receipt: Schema.optional(Receipt),
  idempotencyKey: Schema.optional(Schema.String),
  submitted: Schema.optional(Schema.String),
  ended: Schema.optional(Schema.String),
  timer: Schema.optional(TimerRef),
  unread: Schema.optional(Schema.String)
})
export type ListedCall = typeof ListedCall.Type

/** A page of `GET /?calls`: its calls and the cursor of the next, `null` on the last. */
export const CallPage = Schema.Struct({ calls: Schema.Array(ListedCall), next: Schema.NullOr(Schema.String), actorTimers: Schema.optional(Schema.String) })
export type CallPage = typeof CallPage.Type

/** `POST /<actor>` (`shem create`): the new actor's key. */
export const Created = Schema.Struct({ key: Schema.String })
export type Created = typeof Created.Type

/** `POST .../receipts/<handle>/cancel` (`shem cancel`): whether it was interrupted, and how the call ended. */
export const Cancelled = Schema.Struct({ cancelled: Schema.Boolean, end: Schema.optional(End) })
export type Cancelled = typeof Cancelled.Type

/** `POST .../timers/<id>/cancel` (`shem timers cancel`): whether the timer was dropped before it fired. */
export const TimerCancelled = Schema.Struct({ cancelled: Schema.Boolean })
export type TimerCancelled = typeof TimerCancelled.Type

/** `POST /.shem/restart` (`shem restart`, C31): the application behind `shem serve` or `dev` stopped and started
 *  again over what it kept, and how long that took. */
export const Restarted = Schema.Struct({ restarted: Schema.Boolean, ms: Schema.optional(Schema.Number) })
export type Restarted = typeof Restarted.Type
/** The header every answer of the restart route carries: an answer without it is not a `shem serve` or `dev`'s. */
export const RESTART_HEADER = "shem-restart"
export const RESTART_PATH = "/.shem/restart"

/**
 * A connection, as the console names it: its name (which a deep link carries, C7), the application's base URL, its
 * actor types, and whether it is production (where every write asks for a typed confirmation).
 */
export const ConnectionInfo = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  types: Schema.Array(Schema.String),
  production: Schema.Boolean,
  /** Who the console acts as here (frame.ts's `identityOf`), found where the credential is held; the user menu names
   *  it (ticket 195). */
  identity: Schema.optional(Schema.Struct({ kind: Schema.Literals(["subject", "token", "user"]), name: Schema.String })),
  /** Whether this console may write here: absent means it may (writes still ask, and on production, a typed word). */
  writes: Schema.optional(Schema.Boolean),
  /** Its provider, where given (ticket 200): the cost notice (C11). Unknown when absent, until Shem reports it (#253). */
  provider: Schema.optional(Schema.Literals(["memory", "sqlite", "effect-cluster", "cloudflare", "golem"]))
})
export type ConnectionInfo = typeof ConnectionInfo.Type
