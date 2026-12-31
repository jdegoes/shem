// Ticket 208, unit: the dialog frame (src/core/dialog-frame.ts, C37). The one frame every write's dialog is drawn
// in: G-UI's Confirmation table for every action on every class of connection, with the reach known or not; the
// guard the write would send, and where none is served (every write today, decision 1151) the frame says it runs
// even if the actor changed since the view, with the view's age, which a planted twin that hides the sentence must
// fail; the stale note, with what was typed kept through `R`; Reason or "Reason (audit)", which fills the argument's
// reason (decision 1154); the job and the hold; a refusal answered with its next actions and never sent again; and a
// 501, which disables the action for the connection rather than refusing. `Story.check` (a short budget under npm
// test, the full one under npm run properties) over generated steps: the sentence on every screen, nothing sent
// twice, and what was typed kept through every read again.
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Schema } from "effect"
import { Story } from "effect/ui/testing"
import { make as httpClient } from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import {
  ACTIONS, actionOf, BULK_TYPED_ABOVE, canRun, Confirmation, confirmationOf, confirmed, DialogFrameLogic, type Frame, FrameMessage, type FrameModel, frameInit,
  frameLines, frameOf, type FrameProps, FrameRead, frameScreen, type FrameScreen, FrameWrite, GUARD_SERVED, inputOf, NextAction, nextActionsOf, Phase,
  phaseOfError, promptOf, STALE_AFTER_MS, withReason
} from "../../src/core/dialog-frame.ts"
import { CopyText } from "../../src/core/saved-views.ts"
import { confirmWordOf, Write } from "../../src/core/dialogs.ts"
import { type ActorDetail, type ConnectionInfo, ShemError } from "../../src/core/domain.ts"
import { connections, coverage, details, enumerate, writes } from "./generators.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const runs = FULL ? 1000 : 60
const NOW = Date.UTC(2026, 11, 31, 10, 0, 0)

describe("G-UI's Confirmation table, for each action and connection", () => {
  const REACHES: ReadonlyArray<ReadonlyArray<string> | null> = [null, [], ["fn/payment.charge"]]
  it("every action on local and production, with the reach unknown, none or a function", () => {
    for (const action of ACTIONS) for (const production of [false, true]) for (const reaches of REACHES) for (const count of [3, BULK_TYPED_ABOVE + 1]) {
      const c = confirmationOf(action, { production, word: "48213", reaches, count, version: "v15" })
      const reachesFn = reaches === null || reaches.length > 0
      const key = Confirmation.TypedKey({ word: "48213" })
      const want = action === "cancel" || action === "interrupt" || action === "hold" ? Confirmation.Button()
        : action === "invoke" || action === "retry" ? (production && reachesFn ? key : Confirmation.Button())
        : action === "repair" ? key
        : action === "bulk" ? (production ? Confirmation.TypedCount({ count, canaryFirst: true }) : count > BULK_TYPED_ABOVE ? Confirmation.TypedCount({ count, canaryFirst: false }) : Confirmation.Button())
        : action === "rollback" ? (production ? Confirmation.TypedVersion({ word: "v15" }) : Confirmation.Button())
        : production ? key : Confirmation.Button()
      assert.deepStrictEqual(c, want, `${action} on ${production ? "production" : "local"}, reach ${JSON.stringify(reaches)}, ${count} targets`)
    }
    // (a keyless retry on production is typed even where it reaches no function)
    assert.deepStrictEqual(confirmationOf("retry", { production: true, word: "48213", reaches: [], keyless: true }), Confirmation.TypedKey({ word: "48213" }))
  })

  it("what confirms: a button at once; a typed key, count or version only when typed exactly", () => {
    assert.isTrue(confirmed(Confirmation.Button(), ""))
    for (const c of [Confirmation.TypedKey({ word: "48213" }), Confirmation.TypedVersion({ word: "48213" }), Confirmation.TypedCount({ count: 48213, canaryFirst: true })]) {
      for (const typed of ["", "4821", "482130", " 48213", "48213 "]) assert.isFalse(confirmed(c, typed), `${c._tag}: ${JSON.stringify(typed)}`)
      assert.isTrue(confirmed(c, "48213"), c._tag)
    }
  })

  it("the typed-confirmation field: no field for a button; each typed kind its prompt and the word it wants", () => {
    const C = copy.dialogFrame.confirm
    assert.isNull(promptOf(Confirmation.Button()))
    assert.deepStrictEqual(promptOf(Confirmation.TypedKey({ word: "48213" })), { prompt: C.key("48213"), word: "48213" })
    assert.deepStrictEqual(promptOf(Confirmation.TypedCount({ count: 12, canaryFirst: true })), { prompt: C.count(12, true), word: "12" })
    assert.deepStrictEqual(promptOf(Confirmation.TypedCount({ count: 12, canaryFirst: false })), { prompt: C.count(12, false), word: "12" })
    assert.deepStrictEqual(promptOf(Confirmation.TypedVersion({ word: "v15" })), { prompt: C.version("v15"), word: "v15" })
    assert.notStrictEqual(C.count(12, true), C.count(12, false), "the canary is said")
  })
})

/** Every class of today's write on every class of connection, with the actor read (readable) or not. */
const cases = () => {
  const ws = enumerate(writes, FULL ? 12 : 3), cs = enumerate(connections, 2)
  coverage(writes, ws)
  coverage(connections, cs)
  const out: Array<{ write: Write; actor: ActorDetail | undefined; connection: (typeof cs)[number] }> = []
  for (const [i, write] of ws.entries()) for (const connection of cs) {
    const key = "key" in write ? write.key : write._tag === "Cancel" ? write.receipt.actor.key : write._tag === "CancelTimer" ? write.timer.actor.key : undefined
    const type = "type" in write ? write.type : write._tag === "Cancel" ? write.receipt.actor.actor : write._tag === "CancelTimer" ? write.timer.actor.actor : ""
    out.push({ write, connection, actor: undefined })
    if (key !== undefined) out.push({ write, connection, actor: { ...details.of("plain", i), actor: type, key, turn: 42 } })
  }
  return out
}

describe("the frame of today's writes", () => {
  const all = cases()

  it("the frame's confirmation is the table's, for its action on its connection; Create types its type", () => {
    for (const { write, connection, actor } of all) {
      const f = frameOf({ write, connection, actor, readAt: NOW, now: NOW })
      const want = confirmationOf(actionOf(write), { production: connection.production, word: confirmWordOf(write), reaches: null })
      assert.deepStrictEqual(f.confirmation, want, `${write._tag} on ${connection.name}`)
    }
  })

  it("decision 1151: no expected-turn guard is served yet, so every write on an actor runs unguarded, with the view's age", () => {
    assert.strictEqual(GUARD_SERVED.size, 0, "a guard joins with its write's ticket (242 on)")
    for (const { write, connection, actor } of all) for (const age of [0, 12_000, STALE_AFTER_MS + 1]) {
      const f = frameOf({ write, connection, actor, readAt: NOW - age, now: NOW })
      assert.strictEqual(f.expectation._tag, "NotServed")
      assert.strictEqual(f.expectation._tag === "NotServed" ? f.expectation.turn : -1, actor === undefined ? null : 42, "the turn the view read")
      if (write._tag === "Create") assert.isNull(f.unguarded, "a create has no actor to have moved")
      else {
        assert.isNotNull(f.unguarded, `${write._tag} on ${connection.name}`)
        assert.strictEqual(f.unguarded!.ageMs, age)
      }
    }
  })

  it("the stale note once the view is older than the stale-after; none before, none where nothing was read", () => {
    const { write, connection } = all.find((c) => c.write._tag === "Call")!
    assert.isNull(frameOf({ write, connection, readAt: NOW - STALE_AFTER_MS, now: NOW }).stale)
    assert.deepStrictEqual(frameOf({ write, connection, readAt: NOW - STALE_AFTER_MS - 1, now: NOW }).stale, { at: NOW - STALE_AFTER_MS - 1, ageMs: STALE_AFTER_MS + 1 })
    assert.isNull(frameOf({ write, connection, readAt: null, now: NOW }).stale)
    assert.deepStrictEqual(frameOf({ write, connection, readAt: NOW - 5_000, now: NOW, staleAfterMs: 1_000 }).stale, { at: NOW - 5_000, ageMs: 5_000 })
  })

  it("Reason (audit) where the method's own argument has a reason, which the typed reason fills, and the command prints; Reason elsewhere, not sent", () => {
    const connection = connections.of("local", 0)
    const call = (argument: Schema.Json) => Write.Call({ type: "order", key: "create:abc", method: "cancel", argument })
    const f = (argument: Schema.Json) => frameOf({ write: call(argument), connection, readAt: null, now: NOW }).reason
    assert.strictEqual(f({ reason: "duplicate" }), "audit")
    assert.strictEqual(f({ why: "duplicate" }), "plain")
    assert.strictEqual(f("reason"), "plain")
    assert.strictEqual(f(null), "plain")
    // (decision 1154: the field fills the argument's reason; elsewhere the write is sent as it was)
    assert.deepStrictEqual(withReason(call({ reason: "", amount: 3 }), "customer asked"), call({ reason: "customer asked", amount: 3 }))
    assert.deepStrictEqual(withReason(call({ reason: "dup" }), ""), call({ reason: "dup" }), "an empty field leaves it")
    assert.deepStrictEqual(withReason(call({ why: "x" }), "customer asked"), call({ why: "x" }))
    const props: FrameProps = { connection, write: call({ reason: "" }), readAt: null, now: NOW }
    const shown = frameScreen(frameOf(inputOf(props, { ...frameInit(), reason: "customer asked" })), frameInit())
    assert.include(shown.command, "customer asked", "the printed command is what is sent")
    assert.deepStrictEqual(shown.reason, { label: "Reason (audit)", note: null })
    const plain = frameScreen(frameOf({ write: call({}), connection, readAt: null, now: NOW }), frameInit())
    assert.deepStrictEqual(plain.reason, { label: "Reason", note: copy.dialogFrame.reasonNotSent })
  })

  it("the job and the hold, as given; the MCP call not served", () => {
    const { write, connection } = all[0]!
    const f = frameOf({ write, connection, readAt: null, now: NOW, job: "j-0044", held: true })
    assert.deepStrictEqual([f.job, f.held, f.mcp], ["j-0044", true, "not-served"])
    const g = frameOf({ write, connection, readAt: null, now: NOW })
    assert.deepStrictEqual([g.job, g.held], [null, false])
    const s = frameScreen(f, frameInit())
    assert.deepStrictEqual([s.held, s.job, s.mcp, s.preview], [copy.dialogFrame.held, copy.dialogFrame.job("j-0044"), copy.dialogFrame.mcp, copy.dialogFrame.preview])
    // (the target and the printed command, as the dialog has them)
    assert.deepStrictEqual([s.title, s.rows, s.command], [f.dialog.title, f.dialog.rows, f.dialog.command])
    assert.include(s.held!, "⏸ held")
  })
})

// ---------------------------------------------------------------- decision 1151's sentence, and its planted twin

/** Throws unless every screen `screenOf` draws, for every write on an actor where no guard is served, on every class
 *  of connection and every view age, says that the write runs even if the actor changed since the view, and how
 *  old the view is. */
const saysUnguarded = (screenOf: (frame: Frame, model: FrameModel) => FrameScreen) => {
  let checked = 0
  for (const { write, connection, actor } of cases()) for (const age of [0, 12_000, STALE_AFTER_MS + 1, null]) {
    const f = frameOf({ write, connection, actor, readAt: age === null ? null : NOW - age, now: NOW })
    if (f.expectation._tag !== "NotServed" || f.unguarded === null || f.dialog.guard !== null) continue
    const lines = frameLines(screenOf(f, frameInit()))
    const want = copy.dialogFrame.unguarded(f.unguarded.target, age === null ? null : copy.dialogFrame.age(age))
    assert.include(lines, want, `${write._tag} on ${connection.name}, the view ${age} ms old`)
    if (age === 12_000) assert.include(want, "(12 s old)")
    checked++
  }
  assert.isAbove(checked, 0)
  return checked
}

describe("decision 1151: the confirm step says the write runs unguarded", () => {
  it("for every action kind and connection without a guard: the sentence, with the view's age", () => {
    // (the action kinds of today's writes on an actor: invoke (call, submit) and cancel (a call, a timer))
    const kinds = new Set(cases().filter((c) => c.write._tag !== "Create").map((c) => actionOf(c.write)))
    assert.deepStrictEqual([...kinds].sort(), ["cancel", "invoke"])
    for (const k of kinds) assert.isFalse(GUARD_SERVED.has(k), k)
    saysUnguarded(frameScreen)
  })

  it("a planted twin that hides the sentence fails the same check", () => {
    const twin = (f: Frame, m: FrameModel): FrameScreen => ({ ...frameScreen(f, m), unguarded: null })
    assert.throws(() => saysUnguarded(twin))
  })
})

// ---------------------------------------------------------------- the answer and the Logic

const connection = connections.of("local", 0)
const golem: ConnectionInfo = { ...connection, name: "golem", provider: "golem" }
const prod = connections.of("production", 0)
const call = Write.Call({ type: "order", key: "create:abc48213", method: "pay", argument: {} })
const refusal = { _tag: "ExpectedTurn" as const, actor: { actor: "order", key: "create:abc48213" }, expected: 42, turn: 43, by: { method: "pay", at: "2026-12-31T10:46:02.000Z" } }
const propsOf = (c: ConnectionInfo, extra: Partial<FrameProps> = {}): FrameProps => ({ connection: c, write: call, readAt: NOW, now: NOW, ...extra })

describe("the answer: a refusal, a 501, a failure", () => {
  it("a refused write's body reaches the frame as its refusal: the client reads `409 {refused}`, the frame offers Open turn 43, then Preview again", () =>
    Effect.gen(function*() {
      const answered = (status: number, body: unknown) => httpClient({
        connection: { ...connection }, base: "http://shem.test",
        fetch: (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch
      }).call("order", "create:abc48213", "pay", {}).pipe(Effect.flip)
      const e = yield* answered(409, { error: "refused: order create:abc48213 is at turn 43, not 42", refused: refusal })
      assert.deepStrictEqual(e.refusal, refusal)
      const phase = phaseOfError(e)
      assert.deepStrictEqual(phase, Phase.Refused({ refusal }))
      assert.deepStrictEqual(nextActionsOf(refusal).map((n) => n._tag), ["OpenTurn", "PreviewAgain"])
      assert.deepStrictEqual(nextActionsOf(refusal)[0], { _tag: "OpenTurn", turn: 43 })
      // (the screen: a gold sentence that nothing was written, and the two next actions)
      const s = frameScreen(frameOf({ write: call, connection, readAt: NOW, now: NOW }), { ...frameInit(), phase })
      assert.strictEqual(s.answer!.tone, "gold")
      assert.include(s.answer!.text, "nothing was written")
      assert.deepStrictEqual(s.answer!.next.map((n) => n.label), [copy.dialogFrame.next.openTurn(43), copy.dialogFrame.next.previewAgain])
      assert.isFalse(s.run!.enabled, "no run while the refusal is shown")
      // (a 409 without a refusal body is a failure, as before; a 501 is unsupported, with its instead)
      assert.strictEqual(phaseOfError(yield* answered(409, { error: "conflict" }))._tag, "Failed")
      const u = phaseOfError(yield* answered(501, { error: "not served by Golem", instead: "golem agent invoke" }))
      assert.deepStrictEqual(u, Phase.Unsupported({ message: "not served by Golem (instead: golem agent invoke)", instead: "golem agent invoke" }))
      const us = frameScreen(frameOf({ write: call, connection: golem, readAt: NOW, now: NOW }), { ...frameInit(), phase: u })
      assert.notInclude(us.answer!.text, "Refused")
      assert.strictEqual(us.answer!.instead, copy.dialogFrame.instead("golem agent invoke"))
    }))

  it("Story: Run sends the write once; a refusal is shown and nothing is sent again", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(DialogFrameLogic, propsOf(connection))
      s.send(FrameMessage.RequestedRun())
      s.expectExact(FrameWrite)
      s.resolve(FrameWrite, FrameMessage.Answered({ phase: Phase.Refused({ refusal }) }) as never)
      s.send(FrameMessage.RequestedRun())
      s.expectNone()
      assert.strictEqual(s.model.phase._tag, "Refused")
    }))

  it("Story: a refusal's next actions: Open turn N goes to the host, Preview again reads again and lets it run once more", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(DialogFrameLogic, propsOf(connection))
      s.send(FrameMessage.RequestedRun())
      s.resolve(FrameWrite, FrameMessage.Answered({ phase: Phase.Refused({ refusal }) }) as never)
      s.send(FrameMessage.ChoseNext({ next: NextAction.OpenTurn({ turn: 43 }) }))
      s.emitted({ _tag: "OpenedTurn", type: "order", key: "create:abc48213", turn: 43 })
      s.send(FrameMessage.ChoseNext({ next: NextAction.PreviewAgain() }))
      s.expectExact(FrameRead)
      assert.strictEqual(s.model.phase._tag, "Editing")
    }))

  it("Story: a 501 is not a refusal: it is said, and the action stays off on that connection (the Atom's list)", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(DialogFrameLogic, propsOf(golem))
      s.send(FrameMessage.RequestedRun())
      s.expectExact(FrameWrite)
      s.resolve(FrameWrite, FrameMessage.Answered({ phase: Phase.Unsupported({ message: "not served", instead: "golem agent invoke" }) }) as never)
      // (the FrameWrite layer adds the action to the Atom; the frame hears it, and disables the action)
      s.send(FrameMessage.HeardUnsupported({ actions: ["invoke"] }))
      const f = frameOf(inputOf(propsOf(golem), s.model))
      assert.isTrue(f.disabled)
      const shown = frameScreen(f, s.model)
      assert.isNull(shown.run)
      assert.strictEqual(shown.disabled, copy.dialogFrame.disabled)
      s.send(FrameMessage.RequestedRun())
      s.expectNone()
    }))

  it("Story: R keeps what was typed and the reason, reads again, and the read's time ends the stale note", () =>
    Effect.gen(function*() {
      const old = NOW - STALE_AFTER_MS - 5_000
      const s = yield* Story.make(DialogFrameLogic, propsOf(prod, { readAt: old }))
      assert.isNotNull(frameOf(inputOf(propsOf(prod, { readAt: old }), s.model)).stale)
      s.send(FrameMessage.ChangedTyped({ text: "48213" }))
      s.send(FrameMessage.ChangedReason({ text: "the customer asked" }))
      s.send(FrameMessage.RequestedRefresh())
      s.expectExact(FrameRead)
      s.resolve(FrameRead, FrameMessage.Reread({ at: NOW, actor: { ...details.of("plain", 0), actor: "order", key: "create:abc48213", turn: 44 } }) as never)
      assert.deepStrictEqual([s.model.typed, s.model.reason], ["48213", "the customer asked"])
      const f = frameOf(inputOf(propsOf(prod, { readAt: old }), s.model))
      assert.isNull(f.stale)
      assert.deepStrictEqual(f.expectation, { _tag: "NotServed", turn: 44 }, "the turn the read again found")
      // (a failed read keeps the older read, and says so)
      s.send(FrameMessage.RequestedRefresh())
      s.resolve(FrameRead, FrameMessage.ReadFailed({ message: "lost" }) as never)
      assert.strictEqual(s.model.readAt, NOW)
      assert.strictEqual(frameScreen(f, s.model).readError, copy.dialogFrame.readFailed("lost"))
    }))

  it("Story: Copy as command copies the printed command as is", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(DialogFrameLogic, propsOf(connection))
      s.send(FrameMessage.RequestedCopy())
      s.expectExact(CopyText)
      s.resolve(CopyText, FrameMessage.Copied({ text: frameOf({ write: call, connection, readAt: NOW, now: NOW }).dialog.command }) as never)
      assert.strictEqual(s.model.copied, copy.dialogFrame.copied)
    }))

  it("canRun: only confirmed, unguarded by the dialog, not disabled, and once", () => {
    const f = frameOf({ write: call, connection: prod, readAt: null, now: NOW })
    const editing = (typed: string) => ({ typed, phase: Phase.Editing() })
    assert.isFalse(canRun(f, editing("")))
    assert.isTrue(canRun(f, editing(confirmWordOf(call))))
    assert.isFalse(canRun(f, { ...editing(confirmWordOf(call)), phase: Phase.Running() }), "not twice")
    const e = new ShemError({ kind: "unreachable", status: null, message: "lost" })
    assert.deepStrictEqual(phaseOfError(e), Phase.Failed({ message: "lost", maybe: true }))
  })
})

describe("the frame over generated steps", () => {
  const steps: ReadonlyArray<FrameMessage> = [
    FrameMessage.ChangedTyped({ text: "" }), FrameMessage.ChangedTyped({ text: "48213" }), FrameMessage.ChangedTyped({ text: "4821" }),
    FrameMessage.ChangedReason({ text: "asked" }), FrameMessage.RequestedRun(), FrameMessage.RequestedRefresh(), FrameMessage.RequestedCopy(),
    FrameMessage.ChoseNext({ next: NextAction.PreviewAgain() }), FrameMessage.ChoseNext({ next: NextAction.OpenTurn({ turn: 43 }) }),
    FrameMessage.HeardUnsupported({ actions: [] }), FrameMessage.HeardUnsupported({ actions: ["invoke"] }), FrameMessage.RequestedClose()
  ]
  const answers = [
    FrameMessage.Answered({ phase: Phase.Done({ answer: 1 }) }), FrameMessage.Answered({ phase: Phase.Refused({ refusal }) }),
    FrameMessage.Answered({ phase: Phase.Unsupported({ message: "not served", instead: null }) }), FrameMessage.Answered({ phase: Phase.Failed({ message: "lost", maybe: true }) })
  ]
  for (const c of [connection, prod]) {
    const props = propsOf(c, { readAt: NOW - STALE_AFTER_MS - 1 })
    it.effect(`Story.check on ${c.name}: the sentence on every screen, nothing sent twice, the typed word kept through R (${runs} runs)`, () =>
      Story.check(DialogFrameLogic, props, {
        runs,
        seed: 208,
        messages: Arbitrary.map(Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: steps.length - 1 }))), (i) => steps[i]!),
        commands: [
          [FrameWrite, { success: Arbitrary.map(Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: answers.length - 1 }))), (i) => answers[i]!) }],
          [FrameRead, { success: Arbitrary.map(Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1 }))), (i) => i === 0 ? FrameMessage.Reread({ at: NOW }) : FrameMessage.ReadFailed({ message: "lost" })) }]
        ] as never,
        transition: ({ before, message, after }) => {
          // (a run is sent from editing only: never while one is out, never again after its answer)
          if (message._tag === "RequestedRun" && before.phase._tag !== "Editing") assert.deepStrictEqual(after, before)
          if (message._tag === "RequestedRefresh") assert.deepStrictEqual([after.typed, after.reason], [before.typed, before.reason])
          const screen = frameScreen(frameOf(inputOf(props, after)), after)
          assert.include(frameLines(screen), copy.dialogFrame.unguarded(`order create:abc48213`, copy.dialogFrame.age(Math.max(0, NOW - (after.readAt ?? NOW)))))
          if (screen.run !== null && screen.run.enabled) assert.strictEqual(after.phase._tag, "Editing")
        }
      }))
  }
})
