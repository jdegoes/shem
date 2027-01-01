/**
 * One function call, as every provider runs it: decode the argument, run
 * the implementation (an Effect, or a Channel whose elements are answered
 * as they are yielded and which is fed what the caller sends), and answer
 * the end, encoded through the function's Schemas.
 *
 * A defect (the implementation crashed) is reported, not delivered as an
 * error: the call ends as interrupted and `defect` hears why (spec §7).
 * Interrupting the returned fiber interrupts the implementation.
 */
import { Cause, Effect, Exit, Option, Queue, Schema } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import * as Pull from "effect/Pull"
import { implementationKeyed } from "./keyed.js"
import type { OwnRun } from "./given.js"
import type { Exit as WireExit } from "./function.js"
import type { Wire } from "./host.js"
import { mapExit } from "./host.js"
import type { FunctionService } from "./launch.js"

const encode = toJson
const decode = fromJson
import { fromJson, toJson } from "./json.js"
import { defectReport } from "./defect-report.js"
import { passedOnExit, Unavailable, unavailableExit, unavailableIn, unavailableOf } from "./unavailable.js"

/** How a call ended, on the wire (a defect ends it as interrupted). */
export const wireExitOf = (exit: Exit.Exit<unknown, unknown>, defect: (message: string) => void): WireExit => {
  if (Exit.isSuccess(exit)) return { _tag: "Success", value: exit.value }
  const error = Exit.findErrorOption(exit)
  if (Option.isSome(error)) return { _tag: "Failure", error: error.value }
  // (a call it made that the code now running could not serve, ticket 13: passed on as it came, to this call's caller;
  // this call ran, whether that one did or not: passed on, `via: "callee"`, decision 596)
  const gone = unavailableIn(exit)
  if (gone !== undefined) return passedOnExit(gone)
  if (!Exit.hasInterrupts(exit)) defect(Cause.pretty(exit.cause))
  return { _tag: "Interrupt" }
}

/**
 * A function's implementation called in its caller's process (memory's, Cluster's, any provider's own), ended as a
 * call over the wire ends (`wireExitOf`, decision 636, applying decision 391 and spec §7): a result, an error or an
 * `Unavailable` (passed on) as they came; a defect (the implementation crashed) reported to the host (`report`: its
 * provider's `defect`, or a log with the host's logging; none, the caller's log), and the call
 * interrupted, never delivered to its caller. `executeCall` runs the implementation itself (`FunctionService.run`) and
 * reports a defect to its provider instead, in the same wording (`defectReport`, ticket 173).
 */
export const asOverTheWire = (name: string, raw: Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>, report?: (message: string) => Effect.Effect<void>) => {
  const ended = (exit: Exit.Exit<unknown, unknown>): Effect.Effect<unknown, unknown> => {
    let crashed: string | undefined
    const w = wireExitOf(exit, (m) => { crashed = m })
    const end: Effect.Effect<unknown, unknown> = w._tag === "Success" ? Effect.succeed(w.value) : w._tag === "Failure" ? Effect.fail(w.error)
      : w._tag === "Unavailable" ? Effect.die(unavailableOf(w)) : Effect.interrupt
    if (crashed === undefined) return end
    const said = defectReport(name, crashed)
    return Effect.andThen(report !== undefined ? report(said) : Effect.logError(said), end)
  }
  return Effect.isEffect(raw)
    ? Effect.flatMap(Effect.exit(raw), ended)
    : Ch.catchCause(raw, (cause: Cause.Cause<unknown>) => Ch.fromEffect(ended(Exit.failCause(cause)) as Effect.Effect<never, unknown>))
}

/** What a running call is sent by its caller (its `receives`): made with
 *  the call, it keeps elements that arrive before the call starts. */
export interface CallInput {
  /** (the provider) an element its caller sent; `taken`, told once the run has taken it (it applied it, `bounds.ts`:
   *  what the run holds of its caller's input went down by one), in the order offered */
  readonly offer: (value: unknown, taken?: () => void) => void
  /** (the executor) take what arrived, and what arrives from now on */
  readonly attach: (to: (value: unknown) => void) => void
  /** (the executor) the run took the oldest element it had not taken */
  readonly took: () => void
}
export const callInput = (): CallInput => {
  let target: ((value: unknown) => void) | undefined
  const early: Array<unknown> = []
  // (who is told of each element taken, in the order offered; one offered without is told nothing)
  const told: Array<(() => void) | undefined> = []
  return {
    offer: (v, taken) => { told.push(taken); if (target) target(v); else early.push(v) },
    attach: (to) => { target = to; for (const v of early.splice(0)) to(v) },
    took: () => { const t = told.shift(); t?.() }
  }
}

/**
 * Run one call (`wire` is its `call` wire): `answer` carries its elements
 * and its end to the caller; `defect` hears crashes (a crash of the
 * implementation as `defectReport(<function>, <defect>)` says it, the one
 * report on every provider, ticket 173). The Effect never
 * fails, except when answering fails (the provider's to retry); it ends
 * when the call has answered its end.
 */
export const executeCall = (
  f: FunctionService | undefined,
  wire: Extract<Wire, { t: "call" }>,
  answer: (w: Wire) => Effect.Effect<void>,
  defect: (message: string) => void,
  input?: CallInput
): Effect.Effect<void> => {
  // a failure to answer is the provider's, not the implementation's: it is not reported as
  // the call's defect but fails this Effect, so the provider can retry (Golem traps)
  let answerFailed = false
  const say = (w: Wire) => Effect.tapCause(answer(w), () => Effect.sync(() => { answerFailed = true }))
  // (each element numbered in this run, and its end counting them, a defect's interruption included: decision 462)
  let emitted = 0
  const end = (exit: WireExit) => say({ t: "end", handle: wire.handle, exit, toCaller: true, count: emitted })
  if (!f) return Effect.suspend(() => { defect(`no implementation of ${wire.name}`); return end({ _tag: "Interrupt" }) })
  // (a crash of its implementation reported in the one wording, `defectReport`'s, decision 391, as `asOverTheWire`
  // reports one run in its caller's process: before ticket 173 it was the Cause's bare text, the function unnamed)
  const crashed = (m: string) => defect(defectReport(wire.name, m))
  const sc = f.definition.schemas
  // (a run its provider's table holds by key for Effect code, `scope` "": the run its own calls see, live until its
  // implementation ends, so one it makes with its own key ends `CallCycle` rather than wait on itself, ticket 283)
  const own: OwnRun | undefined = wire.scope === "" ? { name: wire.name, key: wire.key, live: { on: true } } : undefined
  const over = () => { if (own !== undefined) own.live.on = false }
  return Effect.gen(function* () {
    // (an argument that does not decode under this function's Schema, one sent by other code, say a call kept across a
    // deploy: the call ends `Unavailable`, ticket 13)
    let argument: unknown
    try { argument = decode(sc.argument, wire.argument) }
    catch (e) {
      defect(`${wire.name}: an argument that does not decode: ${String(e)}`)
      return yield* end(unavailableExit("function", wire.name, { _tag: "ArgumentUndecodable", detail: String(e) }, false))
    }
    // (an outcome or element its own Schema refuses to encode is a crash of the call, decision 636: reported in the one
    // wording, `defectReport`'s, decision 391, and the call ends interrupted, an end every caller hears alike and a
    // provider's table records, ticket 118's F1; before, it threw, and was reported as the Cause's bare text)
    const encoded = (w: WireExit): WireExit => {
      try { return mapExit(w, sc, encode) }
      catch (e) { defect(defectReport(wire.name, `its ${w._tag === "Success" ? "result" : "error"} does not encode: ${String(e)}`)); return { _tag: "Interrupt" } }
    }
    const raw = (f.run ?? f.call)(argument)
    if (Effect.isEffect(raw)) {
      const exit = yield* Effect.exit(implementationKeyed(raw, wire.key, own))
      over()
      return yield* end(encoded(wireExitOf(exit, crashed)))
    }
    // A streaming function: feed what the caller sends; answer each element as it is yielded.
    const inbox = yield* Queue.unbounded<unknown, unknown>()
    // (an element that does not decode ends the call `Unavailable`, ticket 13: its run gets nothing more)
    input?.attach((v) => {
      let value: unknown
      try { value = decode(sc.receives, v) }
      catch (e) {
        defect(`${wire.name}: an element sent to it does not decode: ${String(e)}`)
        return Queue.failCauseUnsafe(inbox, Cause.die(new Unavailable({ kind: "function", name: wire.name, reason: { _tag: "ElementUndecodable", from: "caller", detail: String(e) }, ran: true })))
      }
      Queue.offerUnsafe(inbox, value)
    })
    // (each element the run takes told to its provider, which tells its sender: `CallInput.took`, `bounds.ts`)
    const taking = input === undefined ? Ch.fromQueue(inbox as never) : Ch.map(Ch.fromQueue(inbox as never), (v: unknown) => { input.took(); return v })
    const channel = Ch.pipeTo(taking, implementationKeyed(raw as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>, wire.key, own))
    const exit = yield* Effect.exit(Effect.scoped(Effect.gen(function* () {
      const pull = yield* Ch.toPull(channel)
      while (true) {
        const pulled = yield* Effect.exit(pull)
        if (Exit.isSuccess(pulled)) {
          let value: unknown
          try { value = encode(sc.emits, pulled.value) }
          catch (e) { defect(defectReport(wire.name, `an element does not encode: ${String(e)}`)); return yield* Effect.interrupt }
          yield* say({ t: "element", handle: wire.handle, value, toCaller: true, i: emitted++ }); continue
        }
        const done = Pull.doneExitFromCause(pulled.cause)
        return yield* (Exit.isSuccess(done) ? Effect.succeed(done.value) : Effect.failCause(done.cause))
      }
    })))
    over()
    return yield* end(encoded(wireExitOf(exit, crashed)))
  }).pipe(Effect.ensuring(Effect.sync(over)), Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) || answerFailed ? Effect.failCause(cause) : Effect.suspend(() => { crashed(Cause.pretty(cause)); return end({ _tag: "Interrupt" }) })))
}

/** A function called with JSON on both sides: its implementation's
 *  Schemas decode the argument and encode the result, error and elements
 *  (what a provider's `call` takes and gives). */
export const callJson = (f: FunctionService, argument: unknown): Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown> => {
  const sc = f.definition.schemas
  const c = f.call(decode(sc.argument, argument))
  return Effect.isEffect(c)
    ? Effect.mapBoth(c, { onSuccess: (v) => encode(sc.result, v), onFailure: (e) => encode(sc.error, e) })
    // (what the caller sends decoded too, as `executeCall` decodes it: the caller's side sent it as its JSON, adversarial
    // pass 127)
    : receiving(sc.receives, c.pipe(Ch.map((v: unknown) => encode(sc.emits, v)), Ch.mapError((e: unknown) => encode(sc.error, e)), Ch.mapDone((v: unknown) => encode(sc.result, v))), decode) as never
}
/** A Channel call whose input elements (what its caller sends, its `receives`) pass through `code` with the Schema. */
// (only where it receives: a call that receives nothing ignores what it is sent, and `receives` is never there)
const receiving = (receives: Schema.Top, c: Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>, code: (s: Schema.Top, v: unknown) => unknown) =>
  receives.ast._tag === "Never" ? c : Ch.mapInput(c, (v: unknown) => Effect.sync(() => code(receives, v)))
/** The caller's side of a JSON call: encode the argument with the caller's
 *  definition and decode what comes back with it, so two definitions agree
 *  on the encoded form only (which resolution compares). */
export const viaJson = (signature: { readonly argument: Schema.Top; readonly result: Schema.Top; readonly error: Schema.Top; readonly emits: Schema.Top; readonly receives: Schema.Top },
  call: (json: unknown) => Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>) => (argument: unknown) => {
  const c = call(encode(signature.argument, argument))
  return Effect.isEffect(c)
    ? Effect.mapBoth(c, { onSuccess: (v) => decode(signature.result, v), onFailure: (e) => decode(signature.error, e) })
    // (and what the caller sends encoded with the caller's definition, as the argument is: sent as it was, the callee read
    // a value of the caller's type as one of its own, a number where its Schema says a string, adversarial pass 127)
    : receiving(signature.receives, c.pipe(Ch.map((v: unknown) => decode(signature.emits, v)), Ch.mapError((e: unknown) => decode(signature.error, e)), Ch.mapDone((v: unknown) => decode(signature.result, v))), encode) as never
}
