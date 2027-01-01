/**
 * The writes, and their dialogs as data (decision 749): each write's fields, its guard (why it cannot run here), its
 * confirmation (a typed word, on a production connection), its buttons, the `shem` command that does the same
 * (C37) and the answer that command prints, all chosen here by `dialogFor`, so both hosts draw one model and neither
 * decides what a write needs.
 *
 * The writes are those Shem's CLI and HTTP routes have today: create, call, submit, cancel a receipt and cancel a
 * timer. `runWrite` runs one through the `ShemClient`, the same request its printed command sends. A printed command
 * names the URL and never the credentials, and carries `--yes` for the writes the CLI would otherwise ask about
 * (the dialog is that confirmation).
 */
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { ShemClient } from "./client.ts"
import { cliLine } from "./commands.ts"
import { copy } from "./copy.ts"
import { type ActorDetail, Cancelled, ConnectionInfo, Created, Receipt, type ShemError, TimerCancelled, TimerRef } from "./domain.ts"

export const Write = UiSchema.TaggedEnum({
  Create: { type: Schema.String, argument: Schema.Json },
  Call: { type: Schema.String, key: Schema.String, method: Schema.String, argument: Schema.Json },
  Submit: { type: Schema.String, key: Schema.String, method: Schema.String, argument: Schema.Json },
  Cancel: { receipt: Receipt },
  CancelTimer: { timer: TimerRef }
})
export type Write = typeof Write.Type

export const DialogRow = Schema.Struct({ label: Schema.String, value: Schema.String })
export const DialogButton = Schema.Struct({
  label: Schema.String,
  /** `run` sends the write; `close` closes the dialog. */
  action: Schema.Literals(["run", "close"]),
  focused: Schema.Boolean
})

export const Dialog = Schema.Struct({
  write: Write,
  title: Schema.String,
  rows: Schema.Array(DialogRow),
  notes: Schema.Array(Schema.String),
  /** Why the write cannot run on this connection and actor; when set, the dialog has no run button. */
  guard: Schema.NullOr(Schema.String),
  /** The word to type before the run button sends (on production), with its prompt. */
  confirm: Schema.NullOr(Schema.Struct({ word: Schema.String, prompt: Schema.String })),
  buttons: Schema.Array(DialogButton),
  /** The `shem` command line that does the same write. */
  command: Schema.String,
  /** What the write answers, as its command prints it. */
  answer: Schema.String,
  /** Whether what the write does can be undone (decision 1262). Where it cannot, the notes say so
   *  (`copy.dialogs.notes.cannotUndo`), and the dialog never opens with the focus on its Run. */
  undoable: Schema.Boolean,
  /** What a dialog names beyond its write (ticket 207's Interrupt: its prompts, spend and tool calls, and that it
   *  cannot be undone): the frame draws this title, these rows and notes in place of its write's own. */
  names: Schema.optional(Schema.Struct({ title: Schema.String, rows: Schema.Array(DialogRow), notes: Schema.Array(Schema.String), undoable: Schema.Boolean }))
})
export type Dialog = typeof Dialog.Type

/** What a dialog is chosen from: the connection, and the actor written to when the screen has read it. */
export interface DialogContext {
  readonly connection: ConnectionInfo
  readonly actor?: ActorDetail | undefined
}

/** The actor a write goes to (none for Create). */
export const targetOf = (write: Write): { readonly type: string; readonly key: string | undefined; readonly method: string | undefined } =>
  Write.match(write, {
    Create: ({ type }) => ({ type, key: undefined, method: undefined }),
    Call: ({ type, key, method }) => ({ type, key, method }),
    Submit: ({ type, key, method }) => ({ type, key, method }),
    Cancel: ({ receipt }) => ({ type: receipt.actor.actor, key: receipt.actor.key, method: receipt.method }),
    CancelTimer: ({ timer }) => ({ type: timer.actor.actor, key: timer.actor.key, method: timer.method })
  })

/** The word a production write asks to be typed: the type for a create, else the last five characters of what it
 *  names (the actor's key, the receipt's handle, the timer's reference). */
export const confirmWordOf = (write: Write): string =>
  Write.match(write, {
    Create: ({ type }) => type,
    Call: ({ key }) => key.slice(-5),
    Submit: ({ key }) => key.slice(-5),
    Cancel: ({ receipt }) => receipt.handle.slice(-5),
    CancelTimer: ({ timer }) => timer.timer.slice(-5)
  })

const json = (value: unknown) => JSON.stringify(value)

/** The `shem` command that does `write` on `connection`. */
export const commandOf = (write: Write, connection: ConnectionInfo): string => {
  const url = ["--url", connection.url]
  // (ticket 208: a positional that starts with `-` follows `--`, so the CLI never reads it as a flag)
  return Write.match(write, {
    Create: ({ type, argument }) => cliLine(["shem", "create"], [type, json(argument)], url),
    Call: ({ type, key, method, argument }) => cliLine(["shem", "call"], [type, key, method, json(argument)], url),
    Submit: ({ type, key, method, argument }) => cliLine(["shem", "submit"], [type, key, method, json(argument)], url),
    Cancel: ({ receipt }) => cliLine(["shem", "cancel"], [json(receipt)], ["--yes", ...url]),
    CancelTimer: ({ timer }) => cliLine(["shem", "timers", "cancel"], [json(timer)], ["--yes", ...url])
  })
}

/** The Schema of what `write` answers (its command's stdout, its route's body). */
export const answerSchemaOf = (write: Write): Schema.Codec<any, any> =>
  Write.match(write, {
    Create: () => Created,
    Call: () => Schema.Json,
    Submit: () => Receipt,
    Cancel: () => Cancelled,
    CancelTimer: () => TimerCancelled
  })

const kindOf = (write: Write) =>
  Write.match(write, {
    Create: () => "create" as const,
    Call: () => "call" as const,
    Submit: () => "submit" as const,
    Cancel: () => "cancel" as const,
    CancelTimer: () => "cancelTimer" as const
  })

/** The guard: the first reason `write` cannot run on this connection and actor, or `null`. */
export const guardOf = (write: Write, context: DialogContext): string | null => {
  const { type, key } = targetOf(write)
  if (!context.connection.types.includes(type)) return copy.dialogs.guard.noType(type, context.connection.name)
  const actor = context.actor
  if (key !== undefined && actor !== undefined && actor.actor === type && actor.key === key && !actor.readable)
    return copy.dialogs.guard.unreadable(actor.reason ?? "")
  return null
}

/** The dialog of `write`, chosen from the connection and the actor (decision 749). */
export const dialogFor = (write: Write, context: DialogContext): Dialog => {
  const kind = kindOf(write)
  const { type, key, method } = targetOf(write)
  const D = copy.dialogs
  const title = Write.match(write, {
    Create: () => D.title.create(type),
    Call: () => D.title.call(method!, type, key!),
    Submit: () => D.title.submit(method!, type, key!),
    Cancel: () => D.title.cancel(method!, type, key!),
    CancelTimer: () => D.title.cancelTimer(method!, type, key!)
  })
  const rows = [
    { label: D.rows.connection, value: context.connection.name },
    ...(key === undefined ? [{ label: D.rows.type, value: type }] : [{ label: D.rows.actor, value: `${type} ${key}` }]),
    ...(method === undefined ? [] : [{ label: D.rows.method, value: method }]),
    ...Write.match(write, {
      Create: ({ argument }) => [{ label: D.rows.argument, value: json(argument) }],
      Call: ({ argument }) => [{ label: D.rows.argument, value: json(argument) }],
      Submit: ({ argument }) => [{ label: D.rows.argument, value: json(argument) }],
      Cancel: ({ receipt }) => [{ label: D.rows.handle, value: receipt.handle }],
      CancelTimer: ({ timer }) => [{ label: D.rows.timer, value: timer.timer }]
    })
  ]
  const guard = guardOf(write, context)
  const production = context.connection.production
  const confirm = guard === null && production ? { word: confirmWordOf(write), prompt: D.confirm(confirmWordOf(write)) } : null
  // (focus: the run button where it sends at once; Close where nothing can run or a word must be typed first)
  const buttons = [
    { label: D.buttons.close, action: "close" as const, focused: guard !== null || confirm !== null },
    ...(guard === null ? [{ label: D.buttons[kind], action: "run" as const, focused: confirm === null }] : [])
  ]
  // (a cancel stops a call or drops a timed one: neither can be undone, decision 1262)
  const undoable = Write.match(write, { Create: () => true, Call: () => true, Submit: () => true, Cancel: () => false, CancelTimer: () => false })
  return {
    write,
    title,
    rows,
    notes: [D.notes[kind], ...(undoable ? [] : [D.notes.cannotUndo]), ...(production ? [D.notes.production(context.connection.name)] : [])],
    undoable,
    guard,
    confirm,
    buttons,
    command: commandOf(write, context.connection),
    answer: D.answer[kind]
  }
}

/** `write` sent through the client: the request its printed command sends. */
/** What the Interrupt dialog over a harness's running prompts names (ticket 207, guide §4.13, §4.15). */
export interface PromptInterrupt {
  readonly type: string
  readonly key: string
  /** The running prompts' handles. */
  readonly prompts: ReadonlyArray<string>
  /** The calls they hold now: tool calls, model steps. */
  readonly tools: ReadonlyArray<string>
  /** Their spend so far, or why it is not known (ticket 513). */
  readonly spend: string
}
/**
 * The Interrupt dialog over a harness actor's running prompts: a call of its `interrupt` method (Harness.interrupt,
 * "stop the exchanges in flight"), which stops every one; the dialog names each prompt, its spend and the tool calls
 * running, and is a write like every other (its command, its confirmation on production).
 */
export const interruptDialogFor = (p: PromptInterrupt, context: DialogContext): Dialog => {
  const base = dialogFor(Write.Call({ type: p.type, key: p.key, method: "interrupt", argument: null }), context)
  const rows = [
    ...base.rows.filter((r) => r.label !== copy.dialogs.rows.argument),
    ...p.prompts.map((h) => ({ label: copy.tabs207.dialog.prompt, value: h })),
    { label: copy.tabs207.dialog.spend, value: p.spend },
    ...(p.tools.length === 0 ? [{ label: copy.tabs207.dialog.tool, value: copy.tabs207.dialog.none }] : p.tools.map((t) => ({ label: copy.tabs207.dialog.tool, value: t })))
  ]
  // (stopping the prompts in flight cannot be undone: decision 1262)
  const names = { title: copy.tabs207.dialog.title(p.type, p.key), rows, notes: [copy.tabs207.dialog.note, copy.dialogs.notes.cannotUndo, ...base.notes.slice(1)], undoable: false }
  return { ...base, ...names, names }
}

export const runWrite = (write: Write): Effect.Effect<unknown, ShemError, ShemClient> =>
  Effect.gen(function*() {
    const client = yield* ShemClient
    return yield* Write.match(write, {
      Create: ({ type, argument }) => client.create(type, argument) as Effect.Effect<unknown, ShemError>,
      Call: ({ type, key, method, argument }) => client.call(type, key, method, argument),
      Submit: ({ type, key, method, argument }) => client.submit(type, key, method, argument),
      Cancel: ({ receipt }) => client.cancel(receipt),
      CancelTimer: ({ timer }) => client.cancelTimer(timer)
    })
  })
