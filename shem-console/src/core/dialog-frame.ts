/**
 * The dialog frame (ticket 208, C37, G-UI "Dialogs", "Refusals (Dialogs)" and "Confirmation"): the one frame every
 * write's dialog is drawn in, so its confirmation, its refusals and its stale guard cannot differ by dialog. Over a
 * write's dialog as data (`dialogFor`, dialogs.ts), it adds, as data both hosts draw:
 *
 * - **the confirmation** G-UI's table sets for the action on the connection: a button, the key's last five
 *   characters typed, the count typed, or the version typed (`confirmationOf`);
 * - **the guard** the write would send, the turn it expects (decision 758), and where Shem serves no such guard yet
 *   (every write today: it comes with the operator writes, from ticket 242), the plain sentence that it runs even if
 *   the actor has changed since the view, with the view's age (decision 1151);
 * - **the stale note**, `⚠ as of … · R refresh`, once the view is older than the stale-after; `R` reads again and
 *   keeps what was typed;
 * - **Reason**, "Reason (audit)" where the method's own argument has a `reason`, which the field then fills; elsewhere
 *   Shem records no reason, and the frame says so (decision 1154);
 * - **the job and the hold**: the job the target belongs to, and `⏸ held` in the title of a held actor;
 * - **the printed command** (dialogs.ts's `commandOf`), copied as is, and the MCP call, marked not served until #256
 *   and #267;
 * - **the answer**: done, a refusal with its next actions (Open turn N, Preview again; decision 762), never retried,
 *   or a 501, which is not a refusal: the provider's words and its `instead`, and the action disabled for the
 *   connection from then on (`unsupportedWritesAtom`).
 *
 * Host-free: the hosts draw `frameScreen`, and send the messages; the write goes through `FrameWrite`, the read
 * again through `FrameRead`.
 */
import { Clock, Effect, Schema, Stream } from "effect"
import { Atom, AtomRegistry, Reactivity } from "effect/reactivity"
import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { ShemClient } from "./client.ts"
import { copy } from "./copy.ts"
import { Dialog, dialogFor, type DialogContext, targetOf, Write } from "./dialogs.ts"
import { ActorDetail, ConnectionInfo, Refusal, type ShemError } from "./domain.ts"
import { keysOf, liveWrite } from "./live.ts"
import { CopyText } from "./saved-views.ts"
import type { Tone } from "./tokens.ts"

// ---------------------------------------------------------------- the confirmation (G-UI's table)

/** The actions of G-UI's Confirmation table. Today's writes are `invoke` (create, call, submit) and `cancel`. */
export const ACTIONS = ["cancel", "interrupt", "hold", "invoke", "retry", "fork", "edit", "rewind", "undo", "repair", "bulk", "rollback"] as const
export type Action = typeof ACTIONS[number]
export const Action = Schema.Literals(ACTIONS)

export const actionOf = (write: Write): Action =>
  Write.match(write, {
    Create: (): Action => "invoke", Call: (): Action => "invoke", Submit: (): Action => "invoke",
    Cancel: (): Action => "cancel", CancelTimer: (): Action => "cancel"
  })

export const Confirmation = UiSchema.TaggedEnum({
  Button: {},
  /** The key's last five characters (`48213`), or the type for a create, which has no key yet. */
  TypedKey: { word: Schema.String },
  /** The number of actors; on production the canary first. */
  TypedCount: { count: Schema.Int, canaryFirst: Schema.Boolean },
  /** A rollback's version. */
  TypedVersion: { word: Schema.String }
})
export type Confirmation = typeof Confirmation.Type

/** What G-UI's table reads for one write. */
export interface ConfirmContext {
  readonly production: boolean
  /** The word a typed key asks for (`confirmWordOf`). */
  readonly word: string
  /** The functions the write reaches (its reach), where known; unknown (`null`) counts as reaching one. */
  readonly reaches: ReadonlyArray<string> | null
  /** A retry of an attempt that was keyless. */
  readonly keyless?: boolean | undefined
  /** A bulk job's target count. */
  readonly count?: number | undefined
  /** A rollback's version. */
  readonly version?: string | undefined
}

/** A bulk job on a local connection is typed above this many targets. */
export const BULK_TYPED_ABOVE = 10

/**
 * G-UI's Confirmation table, one row per action. An invoke on production is typed when it reaches a function; while
 * Shem serves no reach (the preview), it is not known not to, so it is typed (decision 1152).
 */
export const confirmationOf = (action: Action, c: ConfirmContext): Confirmation => {
  const key = Confirmation.TypedKey({ word: c.word })
  const reachesFn = c.reaches === null || c.reaches.length > 0
  switch (action) {
    case "cancel": case "interrupt": case "hold": return Confirmation.Button()
    case "invoke": return c.production && reachesFn ? key : Confirmation.Button()
    case "retry": return c.production && (reachesFn || c.keyless === true) ? key : Confirmation.Button()
    case "fork": case "edit": case "rewind": case "undo": return c.production ? key : Confirmation.Button()
    case "repair": return key
    case "bulk": {
      const count = c.count ?? 0
      return c.production ? Confirmation.TypedCount({ count, canaryFirst: true })
        : count > BULK_TYPED_ABOVE ? Confirmation.TypedCount({ count, canaryFirst: false }) : Confirmation.Button()
    }
    case "rollback": return c.production ? Confirmation.TypedVersion({ word: c.version ?? "" }) : Confirmation.Button()
  }
}

/** Whether what was typed confirms: always for a button; else the word, or the count, exactly. */
export const confirmed = (c: Confirmation, typed: string): boolean =>
  Confirmation.match(c, {
    Button: () => true,
    TypedKey: ({ word }) => typed === word,
    TypedCount: ({ count }) => typed === String(count),
    TypedVersion: ({ word }) => typed === word
  })

/** The typed field's prompt and the word it wants, or `null` for a button (the typed-confirmation field). */
export const promptOf = (c: Confirmation): { readonly prompt: string; readonly word: string } | null => {
  const C = copy.dialogFrame.confirm
  return Confirmation.match(c, {
    Button: () => null,
    TypedKey: ({ word }) => ({ prompt: C.key(word), word }),
    TypedCount: ({ count, canaryFirst }) => ({ prompt: C.count(count, canaryFirst), word: String(count) }),
    TypedVersion: ({ word }) => ({ prompt: C.version(word), word })
  })
}

// ---------------------------------------------------------------- the guard, the view's age, the stale note

/** The actions whose expected-turn guard Shem serves. None yet: the guard comes with the operator writes, from
 *  ticket 242 (decision 1151); each joins here as it lands. */
export const GUARD_SERVED: ReadonlySet<Action> = new Set()

export const Expectation = UiSchema.TaggedEnum({
  /** The write carries the turn it expects, and Shem refuses it unless the actor is there. */
  Expects: { turn: Schema.Int },
  /** No guard is served for this write: it runs whatever turn the actor is at. `turn`, the turn the view read. */
  NotServed: { turn: Schema.NullOr(Schema.Int) }
})
export type Expectation = typeof Expectation.Type

/** The Settings' stale after (G-UI §10): a view read longer ago than this is stale. */
export const STALE_AFTER_MS = 30_000

/** What a frame is chosen from: the write's dialog's context, the view's read and what the connection says. */
export interface FrameInput extends DialogContext {
  readonly write: Write
  /** When the view the dialog opened from read the actor (ms since the epoch); `null` where nothing was read. */
  readonly readAt: number | null
  readonly now: number
  readonly staleAfterMs?: number | undefined
  /** The write's reach, where known (a preview); `null` until Shem serves one. */
  readonly reaches?: ReadonlyArray<string> | null | undefined
  /** The job the target belongs to (#266); `null` where none or not served. */
  readonly job?: string | null | undefined
  /** The actor is held (⏸). */
  readonly held?: boolean | undefined
  /** The actions this connection's provider answered 501 to. */
  readonly unsupported?: ReadonlyArray<Action> | undefined
  /** What the dialog names beyond its write (`Dialog.names`), drawn in place of its write's own. */
  readonly names?: Dialog["names"]
}

/** A write's dialog in the frame, as data. */
export interface Frame {
  readonly dialog: Dialog
  readonly action: Action
  readonly confirmation: Confirmation
  readonly expectation: Expectation
  /** Where the write runs unguarded on an actor: the actor, and how old the view is (decision 1151). */
  readonly unguarded: { readonly target: string; readonly ageMs: number | null } | null
  /** The stale note: when the view read, once it is older than the stale-after. */
  readonly stale: { readonly at: number; readonly ageMs: number } | null
  /** "Reason (audit)" where the method's own argument has a `reason`; else "Reason". */
  readonly reason: "audit" | "plain"
  readonly job: string | null
  readonly held: boolean
  /** The MCP call: not served until #256 and #267. */
  readonly mcp: "not-served"
  /** The provider answered 501 to this action on this connection: the dialog says so and cannot run. */
  readonly disabled: boolean
  /** The connection is production: the frame is marked so, and its run button is the danger one. */
  readonly production: boolean
}

const argumentOf = (write: Write): unknown =>
  Write.match(write, {
    Create: ({ argument }) => argument, Call: ({ argument }) => argument, Submit: ({ argument }) => argument,
    Cancel: () => null, CancelTimer: () => null
  })

const hasReason = (argument: unknown): boolean =>
  argument !== null && typeof argument === "object" && !Array.isArray(argument) && Object.hasOwn(argument, "reason")

/**
 * The write the frame sends: `write` as given, except where its argument has a `reason` (Reason (audit)) and one was
 * typed, which fills it (decision 1154). The printed command is this write's, so it prints what is sent.
 */
export const withReason = (write: Write, reason: string): Write => {
  if (reason === "" || !hasReason(argumentOf(write))) return write
  const fill = (argument: Schema.Json): Schema.Json => ({ ...(argument as Record<string, Schema.Json>), reason })
  return Write.match(write, {
    Create: (w) => Write.Create({ ...w, argument: fill(w.argument) }),
    Call: (w) => Write.Call({ ...w, argument: fill(w.argument) }),
    Submit: (w) => Write.Submit({ ...w, argument: fill(w.argument) }),
    Cancel: (w) => w,
    CancelTimer: (w) => w
  })
}

/** The frame of `input`'s write. */
export const frameOf = (input: FrameInput): Frame => {
  const own = dialogFor(input.write, input)
  const dialog = input.names === undefined ? own : { ...own, ...input.names, names: input.names }
  const action = actionOf(input.write)
  const { type, key } = targetOf(input.write)
  const actor: ActorDetail | undefined = input.actor !== undefined && input.actor.actor === type && input.actor.key === key ? input.actor : undefined
  const turn = actor?.turn ?? null
  const expectation = GUARD_SERVED.has(action) && turn !== null ? Expectation.Expects({ turn }) : Expectation.NotServed({ turn })
  const ageMs = input.readAt === null ? null : Math.max(0, input.now - input.readAt)
  return {
    dialog,
    action,
    confirmation: confirmationOf(action, { production: input.connection.production, word: dialog.confirm?.word ?? key?.slice(-5) ?? type, reaches: input.reaches ?? null }),
    expectation,
    unguarded: expectation._tag === "NotServed" && key !== undefined ? { target: `${type} ${key}`, ageMs } : null,
    stale: input.readAt !== null && ageMs !== null && ageMs > (input.staleAfterMs ?? STALE_AFTER_MS) ? { at: input.readAt, ageMs } : null,
    reason: hasReason(argumentOf(input.write)) ? "audit" : "plain",
    job: input.job ?? null,
    held: input.held === true,
    mcp: "not-served",
    disabled: (input.unsupported ?? []).includes(action),
    production: input.connection.production
  }
}

// ---------------------------------------------------------------- the answer, and the frame's state

/** What a refusal offers next (decision 762): Open the turn it is at, then Preview again. */
export const NextAction = UiSchema.TaggedEnum({ PreviewAgain: {}, OpenTurn: { turn: Schema.Int } })
export type NextAction = typeof NextAction.Type

/** A refusal's next actions: Open the turn it is at, then Preview again. */
export const nextActionsOf = (refusal: Refusal): ReadonlyArray<NextAction> =>
  refusal._tag === "ExpectedTurn" ? [NextAction.OpenTurn({ turn: refusal.turn }), NextAction.PreviewAgain()] : [NextAction.PreviewAgain()]

export const Phase = UiSchema.TaggedEnum({
  Editing: {},
  Running: {},
  Done: { answer: Schema.Json },
  Refused: { refusal: Refusal },
  /** A 501: the provider's words and its `instead`; not a refusal, since nothing moved. */
  Unsupported: { message: Schema.String, instead: Schema.NullOr(Schema.String) },
  /** The method failed with its typed error (ticket 461): the call ran, and answered this. */
  Errored: { error: Schema.Json },
  Failed: { message: Schema.String, maybe: Schema.Boolean }
})
export type Phase = typeof Phase.Type

export const FrameModel = Schema.Struct({
  typed: Schema.String,
  reason: Schema.String,
  phase: Phase,
  /** When the frame's view read (props' `readAt` at first; each read again moves it). */
  readAt: Schema.NullOr(Schema.Number),
  /** The actor as last read (props' `actor` at first). */
  actor: Schema.optional(ActorDetail),
  /** The actions the connection's provider answered 501 to (`unsupportedWritesAtom`). */
  unsupported: Schema.Array(Action),
  /** Why the last read again failed; the frame keeps its older read. */
  readError: Schema.NullOr(Schema.String),
  /** What Copy as command last said. */
  copied: Schema.NullOr(Schema.String)
})
export type FrameModel = typeof FrameModel.Type
export const frameInit = (start: { readonly readAt?: number | null | undefined; readonly actor?: ActorDetail | undefined } = {}): FrameModel => ({
  typed: "", reason: "", phase: Phase.Editing(), readAt: start.readAt ?? null, ...(start.actor === undefined ? {} : { actor: start.actor }),
  unsupported: [], readError: null, copied: null
})

export const FrameMessage = UiSchema.TaggedEnum({
  ChangedTyped: { text: Schema.String },
  ChangedReason: { text: Schema.String },
  RequestedRun: {},
  /** `R`: the view reads again; what was typed and the reason are kept. */
  RequestedRefresh: {},
  /** The read again answered: when, and the actor where the write has one. */
  Reread: { at: Schema.Number, actor: Schema.optional(ActorDetail) },
  ReadFailed: { message: Schema.String },
  Answered: { phase: Phase },
  /** The connections' 501'd actions, as the Atom holds them for this one. */
  HeardUnsupported: { actions: Schema.Array(Action) },
  /** `y` or the Copy as command button: the printed command to the clipboard. */
  RequestedCopy: {},
  Copied: { text: Schema.String },
  CopyFailed: { message: Schema.String },
  /** A refusal's next action chosen. */
  ChoseNext: { next: NextAction },
  RequestedClose: {}
})
export type FrameMessage = typeof FrameMessage.Type

/** Whether the frame may send now: not disabled, not already sent, and confirmed. */
export const canRun = (frame: Frame, model: Pick<FrameModel, "typed" | "phase">): boolean =>
  !frame.disabled && frame.dialog.guard === null && model.phase._tag === "Editing" && confirmed(frame.confirmation, model.typed)

export const reduce = (model: FrameModel, message: FrameMessage): FrameModel =>
  FrameMessage.match(message, {
    ChangedTyped: ({ text }) => ({ ...model, typed: text }),
    ChangedReason: ({ text }) => ({ ...model, reason: text }),
    RequestedRun: () => ({ ...model, phase: Phase.Running(), copied: null }),
    // (the typed word and the reason survive the read again; a refusal's state goes back to editing)
    RequestedRefresh: () => ({ ...model, phase: model.phase._tag === "Running" ? model.phase : Phase.Editing(), readError: null }),
    Reread: ({ at, actor }) => ({ ...model, readAt: at, ...(actor === undefined ? {} : { actor }), readError: null }),
    ReadFailed: ({ message }) => ({ ...model, readError: message }),
    Answered: ({ phase }) => ({ ...model, phase }),
    HeardUnsupported: ({ actions }) => ({ ...model, unsupported: actions }),
    RequestedCopy: () => model,
    Copied: () => ({ ...model, copied: copy.dialogFrame.copied }),
    CopyFailed: ({ message }) => ({ ...model, copied: copy.dialogFrame.copyFailed(message) }),
    // (Preview again is a read again; Open turn N is the host's, which opens the actor at that turn)
    ChoseNext: ({ next }) => next._tag === "PreviewAgain" ? reduce(model, FrameMessage.RequestedRefresh()) : model,
    RequestedClose: () => model
  })

/** The writes each connection's provider answered 501 to, by connection name: disabled there from then on. */
export const unsupportedWritesAtom = Atom.make<Readonly<Record<string, ReadonlyArray<Action>>>>({}).pipe(Atom.keepAlive)

/** The phase a write's failure is: a refusal with its reason, a 501, or a failure (maybe made, when the connection
 *  was lost before the answer). */
export const phaseOfError = (e: ShemError): Phase =>
  e.refusal !== undefined ? Phase.Refused({ refusal: e.refusal })
    : e.kind === "unsupported" ? Phase.Unsupported({ message: e.message, instead: e.instead ?? null })
    : e.failure !== undefined ? Phase.Errored({ error: e.failure })
    : Phase.Failed({ message: e.message, maybe: e.kind === "unreachable" })

/** `write` sent once (live.ts's `liveWrite`: its views read again as it lands), never again, whatever the answer:
 *  the phase it ends in. */
export const sendOnce = (write: Write): Effect.Effect<Phase, never, ShemClient | Reactivity.Reactivity> =>
  liveWrite(write).pipe(
    Effect.map((answer) => Phase.Done({ answer: (answer ?? null) as Schema.Json })),
    Effect.catch((e: ShemError) => Effect.succeed(phaseOfError(e))))

/** A write through the frame (`sendOnce`), as the frame's Command. A 501 joins the connection's unsupported writes
 *  (`unsupportedWritesAtom`), so the action stays off there. */
export class FrameWrite extends Command.Service<FrameWrite>()("shem-console/FrameWrite", {
  args: { write: Write, connection: Schema.String },
  success: FrameMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    const reactivity = yield* Reactivity.Reactivity
    const registry = yield* AtomRegistry.AtomRegistry
    return ({ write, connection }) => sendOnce(write).pipe(
      Effect.tap((phase) => Effect.sync(() => {
        if (phase._tag !== "Unsupported") return
        const all = registry.get(unsupportedWritesAtom), action = actionOf(write), had = all[connection] ?? []
        if (!had.includes(action)) registry.set(unsupportedWritesAtom, { ...all, [connection]: [...had, action] })
      })),
      Effect.map((phase): FrameMessage => FrameMessage.Answered({ phase })),
      Effect.provideService(ShemClient, client),
      Effect.provideService(Reactivity.Reactivity, reactivity)
    )
  }))
}

/** `R` in the frame: the write's actor inspected again (a create's type listed, one row), and the views behind it
 *  invalidated, so they read again too. Its time is when the read answered. */
export const readAgain = (write: Write): Effect.Effect<FrameMessage, never, ShemClient | Reactivity.Reactivity> => {
  const t = targetOf(write)
  return Effect.gen(function*() {
    const client = yield* ShemClient
    const actor = t.key === undefined ? undefined : yield* client.inspect(t.type, t.key)
    if (t.key === undefined) yield* client.actors(t.type, { limit: 1, after: null })
    yield* Reactivity.invalidate(keysOf({ type: t.type, key: t.key }))
    const at = yield* Clock.currentTimeMillis
    return FrameMessage.Reread(actor === undefined ? { at } : { at, actor })
  }).pipe(Effect.catch((e: ShemError) => Effect.succeed(FrameMessage.ReadFailed({ message: e.message }))))
}

export class FrameRead extends Command.Service<FrameRead>()("shem-console/FrameRead", {
  args: { write: Write },
  success: FrameMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    const reactivity = yield* Reactivity.Reactivity
    return ({ write }) => readAgain(write).pipe(
      Effect.provideService(ShemClient, client),
      Effect.provideService(Reactivity.Reactivity, reactivity))
  }))
}

/** The frame's props: the write, the connection, and the view it opened from. */
export const FrameProps = Schema.Struct({
  connection: ConnectionInfo,
  write: Write,
  /** The actor as the view read it, where it did. */
  actor: Schema.optional(ActorDetail),
  /** When the view read (ms since the epoch); `null` where nothing was read. */
  readAt: Schema.NullOr(Schema.Number),
  /** The clock (ms since the epoch), ticked by the host. */
  now: Schema.Number,
  job: Schema.optional(Schema.NullOr(Schema.String)),
  held: Schema.optional(Schema.Boolean),
  staleAfterMs: Schema.optional(Schema.Number),
  /** What the dialog names beyond its write (ticket 207's Interrupt), drawn in place of its write's own. */
  names: Schema.optional(Dialog.fields.names)
})
export type FrameProps = typeof FrameProps.Type

/** The frame input of a frame's props and model: the write with its reason, the latest read, the 501'd actions. */
export const inputOf = (props: FrameProps, model: FrameModel): FrameInput => ({
  connection: props.connection,
  write: withReason(props.write, model.reason),
  actor: model.actor ?? props.actor,
  readAt: model.readAt,
  now: props.now,
  staleAfterMs: props.staleAfterMs,
  job: props.job ?? null,
  held: props.held === true,
  unsupported: model.unsupported,
  names: props.names
})

/** The 501'd actions of `connection`, and each change of them. */
const unsupportedFeed = (connection: string) => Stream.unwrap(Effect.gen(function*() {
  return AtomRegistry.toStream(yield* AtomRegistry.AtomRegistry, unsupportedWritesAtom)
})).pipe(Stream.map((all) => FrameMessage.HeardUnsupported({ actions: all[connection] ?? [] })))

/** The frame's Logic: its typed word and reason, the write sent once through `FrameWrite`, `R` through `FrameRead`,
 *  and the command copied through `CopyText`. It emits `Closed`, and `OpenedTurn` for a refusal's Open turn N. */
export const DialogFrameLogic = Component.define({
  name: "DialogFrame",
  props: FrameProps,
  model: FrameModel,
  message: FrameMessage,
  events: UiSchema.TaggedEnum({ Closed: {}, OpenedTurn: { type: Schema.String, key: Schema.String, turn: Schema.Int } })
}).logic({
  init: ($) => frameInit({ readAt: $.props.readAt, actor: $.props.actor }),
  update: ($, message) => {
    const next = reduce($.model, message)
    const input = inputOf($.props, $.model)
    switch (message._tag) {
      case "RequestedRun":
        return canRun(frameOf(input), $.model) ? $.set(next).run(FrameWrite.make({ write: input.write, connection: $.props.connection.name })) : $.model
      case "RequestedRefresh":
        return $.model.phase._tag === "Running" ? next : $.set(next).run(FrameRead.make({ write: input.write }))
      case "RequestedCopy":
        return $.run(Command.map(CopyText.make({ text: frameOf(input).dialog.command }), (r) =>
          r._tag === "Copied" ? FrameMessage.Copied({ text: r.text }) : FrameMessage.CopyFailed({ message: r.message })))
      case "ChoseNext": {
        if (message.next._tag === "PreviewAgain") return $.model.phase._tag === "Running" ? next : $.set(next).run(FrameRead.make({ write: input.write }))
        const t = targetOf(input.write)
        return t.key === undefined ? next : $.emit({ _tag: "OpenedTurn", type: t.type, key: t.key, turn: message.next.turn })
      }
      case "RequestedClose": return $.emit({ _tag: "Closed" })
      default: return next
    }
  },
  subscriptions: ({ props }) => [Subscription.make("unsupported", props.connection.name, (name) => unsupportedFeed(name))]
})

// ---------------------------------------------------------------- the frame's screen, both hosts' text

/** A refusal's or another answer's line, with its tone and what it offers next. */
export interface FrameAnswer {
  readonly tone: Tone
  readonly text: string
  readonly instead: string | null
  readonly next: ReadonlyArray<{ readonly label: string; readonly next: NextAction }>
}

/** The frame as both hosts draw it: every line of text it shows. */
export interface FrameScreen {
  readonly title: string
  /** `⏸ held`, in the title of a held actor. */
  readonly held: string | null
  /** The job the target belongs to. */
  readonly job: string | null
  readonly rows: ReadonlyArray<{ readonly label: string; readonly value: string }>
  readonly notes: ReadonlyArray<string>
  /** Why the write cannot run here (the dialog's guard: no such type, an unreadable actor). */
  readonly guard: string | null
  /** The guard the write sends: the turn it expects, or that none is served. */
  readonly expects: string
  /** Decision 1151's sentence: the write runs even if the actor changed since the view, with its age. */
  readonly unguarded: string | null
  /** `⚠ as of … ago`, with `R refresh` beside it. */
  readonly stale: string | null
  readonly readError: string | null
  /** The Reason field's label, and what its text does. */
  readonly reason: { readonly label: string; readonly note: string | null }
  /** The typed-confirmation field, or `null` for a button. */
  readonly confirm: { readonly prompt: string; readonly word: string } | null
  /** The run button: its label and whether it sends now; `null` where nothing can run. */
  readonly run: { readonly label: string; readonly enabled: boolean } | null
  readonly command: string
  readonly mcp: string
  /** The preview and its reach: not served yet (decision 1152). */
  readonly preview: string
  readonly copied: string | null
  /** The 501's line, once the action is off for the connection. */
  readonly disabled: string | null
  readonly answer: FrameAnswer | null
  readonly close: string
  readonly production: boolean
  /** The frame's own labels: the stale note's refresh, the typed field's name, the command's, Copy as command. */
  readonly labels: { readonly refresh: string; readonly confirm: string; readonly command: string; readonly copy: string }
  /** Its key hints: Esc, R, y. */
  readonly keys: ReadonlyArray<readonly [string, string]>
}

const answerOf = (frame: Frame, phase: Phase): FrameAnswer | null => {
  const F = copy.dialogFrame
  const none = { instead: null, next: [] }
  switch (phase._tag) {
    case "Editing": return null
    case "Running": return { tone: "muted", text: F.running, ...none }
    case "Done": return { tone: "sage", text: F.done(JSON.stringify(phase.answer)), ...none }
    case "Refused": {
      const r = phase.refusal
      const next = nextActionsOf(r).map((n) => ({ label: n._tag === "OpenTurn" ? F.next.openTurn(n.turn) : F.next.previewAgain, next: n }))
      return { tone: "gold", text: F.refused(`${r.actor.actor} ${r.actor.key}`, r.expected, r.turn, r.by?.method ?? null), instead: null, next }
    }
    case "Unsupported": return { tone: "gold", text: F.unsupported(phase.message), instead: phase.instead === null ? null : F.instead(phase.instead), next: [] }
    case "Errored": return { tone: "rose", text: F.errored(JSON.stringify(phase.error)), ...none }
    case "Failed": return { tone: "rose", text: F.failed(phase.message, phase.maybe), ...none }
  }
}

/** What the frame shows for `frame` in `model`'s state. */
export const frameScreen = (frame: Frame, model: FrameModel): FrameScreen => {
  const F = copy.dialogFrame
  const d = frame.dialog
  const runButton = d.buttons.find((b) => b.action === "run")
  return {
    title: d.title,
    held: frame.held ? F.held : null,
    job: frame.job === null ? null : F.job(frame.job),
    rows: d.rows,
    notes: d.notes,
    guard: d.guard,
    expects: frame.expectation._tag === "Expects" ? F.expects(frame.expectation.turn) : F.notServed(frame.expectation.turn),
    unguarded: frame.unguarded === null || d.guard !== null ? null
      : F.unguarded(frame.unguarded.target, frame.unguarded.ageMs === null ? null : F.age(frame.unguarded.ageMs)),
    stale: frame.stale === null ? null : F.stale(F.age(frame.stale.ageMs)),
    readError: model.readError === null ? null : F.readFailed(model.readError),
    reason: { label: F.reason[frame.reason], note: frame.reason === "audit" ? null : F.reasonNotSent },
    confirm: d.guard === null && !frame.disabled ? promptOf(frame.confirmation) : null,
    run: runButton === undefined || frame.disabled ? null : { label: runButton.label, enabled: canRun(frame, model) },
    command: d.command,
    mcp: F.mcp,
    preview: F.preview,
    copied: model.copied,
    disabled: frame.disabled ? F.disabled : null,
    answer: answerOf(frame, model.phase),
    close: F.close,
    production: frame.production,
    labels: { refresh: F.refresh, confirm: F.confirm.label, command: F.command, copy: F.copyCommand },
    keys: F.keys
  }
}

/** Every line of text a frame screen shows, in order: what a test reads for what is on screen. */
export const frameLines = (s: FrameScreen): ReadonlyArray<string> => [
  s.title, ...(s.held === null ? [] : [s.held]), ...(s.job === null ? [] : [s.job]),
  ...s.rows.map((r) => `${r.label} ${r.value}`), ...s.notes, s.preview,
  ...(s.guard === null ? [] : [s.guard]), s.expects, ...(s.unguarded === null ? [] : [s.unguarded]),
  ...(s.stale === null ? [] : [s.stale]), ...(s.readError === null ? [] : [s.readError]),
  s.reason.label, ...(s.reason.note === null ? [] : [s.reason.note]),
  ...(s.confirm === null ? [] : [s.confirm.prompt]), ...(s.run === null ? [] : [s.run.label]),
  s.command, s.mcp, ...(s.copied === null ? [] : [s.copied]), ...(s.disabled === null ? [] : [s.disabled]),
  ...(s.answer === null ? [] : [s.answer.text, ...(s.answer.instead === null ? [] : [s.answer.instead]), ...s.answer.next.map((n) => n.label)]),
  s.close
]
