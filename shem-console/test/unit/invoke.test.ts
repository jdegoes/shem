// Ticket 461, unit: Invoke on existing actors (src/core/invoke.ts). The method list read once as Invoke opens; where
// it is not served (an older Shem's listing, a 404, a 501) Invoke closes with decision 967's note, as before; a type
// with one method goes straight to its form; a value the argument's schema refuses keeps Review on the form, saying
// why, and nothing is sent; a valid one opens the dialog frame's step with decision 1151's sentence, which sends the
// call once an actor; and each answer is checked against the method's schemas, a result against its result schema
// and a typed error against its error schema. Copy as command prints `shem call`, a line an actor. The terminal and
// the web draw the same screen (invokeScreen), which the plays and the parity suite read.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Story } from "effect/ui/testing"
import { copy } from "../../src/core/copy.ts"
import { FrameMessage, Phase, phaseOfError } from "../../src/core/dialog-frame.ts"
import { type ConnectionInfo, type ServedMethod, ShemError } from "../../src/core/domain.ts"
import {
  checkOf, commandsOf, cycled, InvokeLogic, InvokeMessage, type InvokeModel, type InvokeProps, invokeInit, invokeLines, invokeScreen,
  InvokeWrite, LoadMethods, notServed, reduce, rowsOf, writesOf
} from "../../src/core/invoke.ts"
import { CopyText } from "../../src/core/saved-views.ts"

const NOW = Date.UTC(2026, 11, 31, 10, 0, 0)
const json = (s: Schema.Top): unknown => {
  const doc = Schema.toJsonSchemaDocument(Schema.toCodecJson(s as never) as never) as { schema: Record<string, unknown>; definitions?: Record<string, unknown> }
  return doc.definitions === undefined || Object.keys(doc.definitions).length === 0 ? doc.schema : { ...doc.schema, $defs: doc.definitions }
}

/** A ledger's methods, as Shem would serve them: one taking a struct with an optional field and a choice, with a
 *  typed error; one taking nothing. */
const post: ServedMethod = {
  name: "post",
  argument: json(Schema.Struct({ amount: Schema.Int, memo: Schema.optional(Schema.String), kind: Schema.Literals(["credit", "debit"]) })) as never,
  result: json(Schema.Number) as never,
  error: json(Schema.Struct({ overdrawn: Schema.Number })) as never
}
const close: ServedMethod = { name: "close", result: json(Schema.Boolean) as never }
const local: ConnectionInfo = { name: "local", url: "http://127.0.0.1:4000", types: ["ledger"], production: false }
const props = (keys: readonly [string, ...Array<string>] = ["l-1"], over: Partial<InvokeProps> = {}): InvokeProps =>
  ({ connection: local, target: { type: "ledger", keys, from: "actor" }, readAt: NOW - 4_000, now: NOW, ...over })

/** The model after `messages`, from Invoke's first frame. */
const after = (p: InvokeProps, ...messages: ReadonlyArray<InvokeMessage>): InvokeModel =>
  messages.reduce((m, msg) => reduce(p, m, msg), invokeInit(p))
const keyOf = (m: InvokeModel, label: string) => rowsOf(m).find((r) => r.label === label)!.key

describe("Invoke: the method list", () => {
  it("Story: it asks for the type's methods once, as it opens; two are picked from, in their order", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(InvokeLogic, props())
      s.expectExact(LoadMethods)
      s.resolve(LoadMethods, InvokeMessage.HeardMethods({ methods: [post, close] }) as never)
      const shown = invokeScreen(props(), s.model)
      assert.deepStrictEqual(shown.methods.map((m) => m.name), ["post", "close"])
      assert.strictEqual(shown.methods[1]!.takes, copy.invoke.takesNothing)
      assert.strictEqual(shown.title, copy.invoke.title("ledger", ["l-1"]))
    }))

  it("one method goes straight to its form", () => {
    const m = after(props(), InvokeMessage.HeardMethods({ methods: [post] }))
    assert.strictEqual(m.stage, "form")
    assert.deepStrictEqual(rowsOf(m).map((r) => [r.label, r.takes]), [["amount", "text"], ["memo", "toggle"], ["kind", "choice"]])
  })

  it("Story: not served (an older Shem's listing, a 404, a 501): Invoke closes with decision 967's note, as before", () =>
    Effect.gen(function*() {
      for (const kind of ["bad-answer", "not-found", "unsupported"] as const)
        assert.isTrue(notServed(new ShemError({ kind, status: null, message: kind })), kind)
      assert.isFalse(notServed(new ShemError({ kind: "unreachable", status: null, message: "lost" })), "a lost connection is a failure, said so")
      const actor = yield* Story.make(InvokeLogic, props())
      actor.resolve(LoadMethods, InvokeMessage.MethodsFailed({ absent: true, message: "a listing" }) as never)
      actor.emitted({ _tag: "Unserved", note: copy.writes.noMethods("ledger") })
      const rows = yield* Story.make(InvokeLogic, props(["l-1", "l-2"], { target: { type: "ledger", keys: ["l-1", "l-2"], from: "rows" } }))
      rows.resolve(LoadMethods, InvokeMessage.MethodsFailed({ absent: true, message: "a listing" }) as never)
      rows.emitted({ _tag: "Unserved", note: copy.writes.noMethodsOn(2) })
      const failed = after(props(), InvokeMessage.MethodsFailed({ absent: false, message: "lost" }))
      assert.deepStrictEqual([failed.stage, failed.note], ["failed", copy.invoke.failed("lost")])
    }))
})

describe("Invoke: the form, checked before anything is sent", () => {
  const form = after(props(), InvokeMessage.HeardMethods({ methods: [post, close] }), InvokeMessage.Moved({ by: 1 }), InvokeMessage.Moved({ by: -1 }), InvokeMessage.Picked({ index: 0 }))

  it("Review on a value the schema refuses stays on the form, saying why; a valid one opens the frame step", () => {
    const empty = reduce(props(), form, InvokeMessage.RequestedReview())
    assert.strictEqual(empty.stage, "form")
    assert.isNotNull(invokeScreen(props(), empty).problem, "it says why")
    const half = after(props(), InvokeMessage.HeardMethods({ methods: [post] }), InvokeMessage.Changed({ key: keyOf(form, "amount"), text: "2.5" }), InvokeMessage.RequestedReview())
    assert.strictEqual(half.stage, "form", "2.5 is no whole number")
    assert.strictEqual(invokeScreen(props(), half).problem, copy.invoke.problem(".amount", copy.invoke.form.notInteger))
    const kind = rowsOf(form).find((r) => r.label === "kind")!
    const ok = after(props(), InvokeMessage.HeardMethods({ methods: [post] }),
      InvokeMessage.Changed({ key: keyOf(form, "amount"), text: "40" }), InvokeMessage.Cycled({ key: kind.key, by: 1 }), InvokeMessage.RequestedReview())
    assert.strictEqual(ok.stage, "frame")
    assert.deepStrictEqual(ok.argument, { amount: 40, kind: "credit" }, "the optional memo left out")
    // (the optional field given: its rows appear (Effect writes it `anyOf [string, null]`: its option, then its text))
    const memo = keyOf(form, "memo")
    const given = after(props(), InvokeMessage.HeardMethods({ methods: [post] }), InvokeMessage.Cycled({ key: memo, by: 1 }))
    assert.deepStrictEqual(rowsOf(given).map((r) => [r.label, r.takes]), [["amount", "text"], ["memo", "toggle"], ["memo", "option"], ["memo", "text"], ["kind", "choice"]])
  })

  it("a method taking nothing sends null, and its form says so", () => {
    const m = after(props(), InvokeMessage.HeardMethods({ methods: [post, close] }), InvokeMessage.Picked({ index: 1 }))
    assert.strictEqual(invokeScreen(props(), m).takesNothing, copy.invoke.takesNothing)
    const r = reduce(props(), m, InvokeMessage.RequestedReview())
    assert.deepStrictEqual([r.stage, r.argument], ["frame", null])
  })

  it("cycled: a choice not yet picked goes to its first option, a boolean flips, a list grows and never below none", () => {
    const row = { key: "k", label: "k", depth: 0, required: true, hint: "", options: ["a", "b"] }
    assert.strictEqual(cycled({ ...row, takes: "choice", text: "" }, 1), "0")
    assert.strictEqual(cycled({ ...row, takes: "choice", text: "" }, -1), "1")
    assert.strictEqual(cycled({ ...row, takes: "option", text: "1" }, 1), "0")
    assert.strictEqual(cycled({ ...row, takes: "bool", text: "", options: ["true", "false"] }, 1), "true")
    assert.strictEqual(cycled({ ...row, takes: "bool", text: "true", options: ["true", "false"] }, 1), "false")
    assert.strictEqual(cycled({ ...row, takes: "count", text: "0" }, -1), "0")
    assert.strictEqual(cycled({ ...row, takes: "toggle", text: "0" }, 1), "1")
  })
})

describe("Invoke: the frame step and the answer", () => {
  const ready = (p: InvokeProps) => after(p, InvokeMessage.HeardMethods({ methods: [post] }),
    InvokeMessage.Changed({ key: ".amount", text: "40" }), InvokeMessage.Changed({ key: ".kind", text: "1" }), InvokeMessage.RequestedReview())

  it("the frame's lines: decision 1151's sentence with the view's age, the call's command, run on local by its button", () => {
    const s = invokeScreen(props(), ready(props()))
    assert.strictEqual(s.frame?.title, copy.dialogs.title.call("post", "ledger", "l-1"))
    assert.strictEqual(s.frame?.unguarded, copy.dialogFrame.unguarded("ledger l-1", copy.dialogFrame.age(4_000)))
    assert.match(s.frame?.command ?? "", /^shem call ledger l-1 post '\{"amount":40,"kind":"debit"\}' --url /)
    assert.isTrue(s.frame?.run?.enabled)
    assert.include(invokeLines(s), s.frame!.unguarded!)
    assert.deepStrictEqual(s.keys.map(([k]) => k), ["enter", "e", "y", "esc"])
  })

  it("a type the connection does not have: the frame's guard said, Run off, and no Enter among the keys", () => {
    const p = props(["l-1"], { connection: { ...local, types: ["counter"] } })
    const s = invokeScreen(p, ready(p))
    assert.isNotNull(s.frame?.guard)
    assert.notStrictEqual(s.frame?.run?.enabled, true, "no Run")
    assert.notInclude(s.keys.map(([k]) => k), "enter")
  })

  it("on production the key is typed first; marked rows: every actor named, a command line each, one call each", () => {
    const prod = props(["l-1"], { connection: { ...local, name: "prod", production: true } })
    const m = ready(prod)
    assert.isFalse(invokeScreen(prod, m).frame?.run?.enabled, "not before the word")
    assert.isNotNull(invokeScreen(prod, m).frame?.confirm)
    const many = props(["l-1", "l-2"])
    const mm = ready(many)
    const s = invokeScreen(many, mm)
    assert.strictEqual(s.frame?.title, copy.invoke.callMany("post", 2, "ledger"))
    assert.strictEqual(s.frame?.unguarded, copy.dialogFrame.unguarded(copy.invoke.many(2, "ledger"), copy.dialogFrame.age(4_000)))
    assert.deepStrictEqual(commandsOf(many, mm).split("\n").map((l) => l.split(" ").slice(0, 5).join(" ")), ["shem call ledger l-1 post", "shem call ledger l-2 post"])
    assert.deepStrictEqual(writesOf(many, mm).map((w) => w._tag === "Call" ? w.key : ""), ["l-1", "l-2"])
  })

  it("Story: Run sends the calls once; the answer is checked against the result schema; y copies the commands", () =>
    Effect.gen(function*() {
      const p = props()
      const s = yield* Story.make(InvokeLogic, p)
      s.resolve(LoadMethods, InvokeMessage.HeardMethods({ methods: [post] }) as never)
      s.send(InvokeMessage.Changed({ key: ".amount", text: "40" }))
      s.send(InvokeMessage.Changed({ key: ".kind", text: "0" }))
      s.send(InvokeMessage.RequestedReview())
      s.send(InvokeMessage.Frame({ message: FrameMessage.RequestedRun() }))
      s.expectExact(InvokeWrite)
      s.resolve(InvokeWrite, InvokeMessage.Answered({ answers: [{ key: "l-1", phase: Phase.Done({ answer: 140 }) }] }) as never)
      s.send(InvokeMessage.Frame({ message: FrameMessage.RequestedRun() }))
      s.expectNone()
      const shown = invokeScreen(p, s.model)
      assert.deepStrictEqual(shown.answers.map((a) => [a.text, a.check?.text]), [[copy.dialogFrame.done("140"), copy.invoke.check.result]])
      s.send(InvokeMessage.Frame({ message: FrameMessage.RequestedCopy() }))
      s.expectExact(CopyText)
    }))

  it("checkOf: a result or a typed error against its schema; a refusal, a 501 or a lost call is no method's answer", () => {
    assert.deepStrictEqual(checkOf(post, Phase.Done({ answer: 3 })), { ok: true, text: copy.invoke.check.result })
    assert.isFalse(checkOf(post, Phase.Done({ answer: "three" }))!.ok, "not the result schema")
    assert.deepStrictEqual(checkOf(post, Phase.Errored({ error: { overdrawn: 12 } })), { ok: true, text: copy.invoke.check.error })
    assert.isFalse(checkOf(post, Phase.Errored({ error: { other: 1 } }))!.ok, "not the error schema")
    assert.deepStrictEqual(checkOf(close, Phase.Errored({ error: 1 })), { ok: false, text: copy.invoke.check.noError })
    assert.isNull(checkOf(post, Phase.Failed({ message: "lost", maybe: true })))
    // (Shem's 422 is the method's typed error: the frame's phase, not a failure)
    assert.deepStrictEqual(phaseOfError(new ShemError({ kind: "refused", status: 422, message: "{}", failure: { overdrawn: 12 } })), Phase.Errored({ error: { overdrawn: 12 } }))
  })

  it("e goes back to the form with what was typed; not while the call is sending", () => {
    const m = ready(props())
    const back = reduce(props(), m, InvokeMessage.RequestedEdit())
    assert.deepStrictEqual([back.stage, back.inputs[".amount"]], ["form", "40"])
    const sending = { ...m, frame: { ...m.frame, phase: Phase.Running() } }
    assert.strictEqual(reduce(props(), sending, InvokeMessage.RequestedEdit()).stage, "frame")
  })
})
