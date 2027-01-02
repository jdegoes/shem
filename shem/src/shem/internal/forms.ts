/**
 * The two forms of an actor's interface, and translations between them.
 *
 * **Message form** (a sum): one type, the union of the actor's messages.
 * Each message carries its method's signature as a phantom index (as
 * Effect's `Request<A, E>` carries its success and error types), so a
 * message knows the result it expects (`Message.Result<M>`).
 *
 * **Method form** (a record): one field per method.
 *
 * The forms appear three times, and translate losslessly each time:
 *
 * | Thing | Message form | Method form |
 * | --- | --- | --- |
 * | the interface | `MessageOf<D>`, the union | `Messages<D>`: `input => message` |
 * | an actor's client | `MessageClient<D>`: `message => call` | `MethodClient<D>`: `input => call` |
 * | (driver side, next) | one handler over the union | one handler per method |
 *
 * A **call** is how Effect code sees one invocation, typed by its
 * signature: an `Effect<result, error>` when it streams nothing, and
 * otherwise a `Channel` whose output elements are what it emits, whose
 * input elements are what it receives, and whose done value is its result.
 *
 * Names: message, messages, message form and method form won cold reads;
 * an actor's client has both forms, named by form: a message client
 * and a method client (research/shem-actor-forms.md).
 */
import { unavailableOf } from "./unavailable.js"
import { ATTACH_BOUND, EVENTS_KEEPALIVE, hasInputRoom } from "./bounds.js"
import { Cause, Context, Effect, Queue, Scope } from "effect"
import { IdempotencyKey } from "../Idempotency.js"
import { KeyGiven, keyedBy } from "./given.js"
import type { Channel, Pull, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Schema as S } from "effect"
import type { ActorDefinitionBase, ArgsAll, MarkNever } from "./actor.js"
import type { Definition, Signature, SignatureOf } from "./function.js"
import type { Client as ClientOf, ReceiptNotFound } from "./launch.js"

declare const SIG: unique symbol
/** One message of an actor: the method's tag and input, indexed by its signature. */
export interface Message<Sg extends Signature> {
  readonly _tag: Sg["name"]
  readonly argument: Sg["argument"]
  readonly [SIG]?: Sg
}
export type AnyMessage = Message<Signature>
/** The signature a message is indexed by. */
export type SignatureOfMessage<M> = M extends Message<infer Sg> ? Sg : never
/** The result a message expects (cf. Effect's `Request.Success`). */
export type Result<M> = SignatureOfMessage<M>["result"]
/** The error a message may end with (cf. Effect's `Request.Error`). */
export type Error<M> = SignatureOfMessage<M>["error"]

type Methods<D> = D extends ActorDefinitionBase<any, any, any> ? D["methods"] : never

// ---- The interface: message form and method form.

/** Message form: the union of `D`'s messages. */
// (each member of a definition typed as a union by itself: a method both have is then a union of messages,
// so a client's call takes an argument fitting both, as either may be the one at runtime)
export type MessageOf<D> = D extends unknown ? { [K in keyof Methods<D>]: Message<SignatureOf<Methods<D>[K]>> }[keyof Methods<D>] : never

/** From any union of messages to its method form, and back: an isomorphism. */
export type RecordOf<U extends AnyMessage> = { readonly [M in U as M["_tag"]]: EachConstructor<M, MessageArguments<Extract<U, { readonly _tag: M["_tag"] }>>> }
type MessageArguments<M> = M extends { readonly argument: infer A } ? MarkNever<A> : never
type EachConstructor<M extends AnyMessage, All> = M extends unknown ? (...argument: ArgsAll<M["argument"], All>) => M : never
export type SumOf<R extends Record<string, (...argument: never) => AnyMessage>> = { [K in keyof R]: ReturnType<R[K]> }[keyof R]

/** Method form: one message constructor per method, `input => message`. */
// (only the methods every member of a union definition has)
export type Messages<D> = { readonly [K in keyof RecordOf<MessageOf<D>> & keyof Methods<D>]: RecordOf<MessageOf<D>>[K] }

/** `D`'s message constructors: `Actor.messages(Bookings).book(300)`. */
export const messages = <D extends ActorDefinitionBase<any, any, any>>(d: D): Messages<D> =>
  Object.fromEntries(Object.keys(d.methods).map((tag) => [tag, (argument: unknown) => ({ _tag: tag, argument })])) as never

/** The Schema of `D`'s messages, for the wire and the log. */
// (none for a definition typed as a union: the Schema built is one member's)
// (the mark in the value type, not around the Codec: a helper generic over D reads a field holding it)
export const messageSchema = <D extends ActorDefinitionBase<any, any, any>>(d: D): Schema.Codec<MessageOf<D> & UnionMark<D>, unknown> =>
  S.Union(Object.values(d.methods as Record<string, Definition<Signature>>).map((m) =>
    S.Struct({ _tag: S.Literal(m.name), argument: m.schemas.argument }))) as never

// ---- An actor, from Effect code.

/** Whether invocations of `Sg` stream (yield or receive elements). */
export type Streams<Sg extends Signature> = [Sg["emits"]] extends [never] ? ([Sg["receives"]] extends [never] ? false : true) : true
/** What a Channel call takes in: the elements it receives, or anything if
 *  it receives none (so `Channel.runDrain` and friends accept it). */
export type InputOf<Sg extends Signature> = [Sg["receives"]] extends [never] ? unknown : Sg["receives"]
/** One invocation as Effect code sees it: an Effect, or a Channel if it streams. */
// (`R`: what the call needs, a function client's call the function available, decision 340)
export type Call<Sg extends Signature, R = never> = Sg extends Signature ? (Streams<Sg> extends true   // per signature: a union of messages is a union of calls
  ? Channel.Channel<Sg["emits"], Sg["error"], Sg["result"], InputOf<Sg>, unknown, unknown, R>
  : Effect.Effect<Sg["result"], Sg["error"], R>) : never
/** A call attached by a receipt (`Invocation.attach`): the call, which may also fail with `ReceiptNotFound` (no record
 *  is kept for the receipt: never submitted, or deleted after its retention), before any element. */
export type AttachedCall<Sg extends Signature, R = never> = Sg extends Signature ? (Streams<Sg> extends true
  ? Channel.Channel<Sg["emits"], Sg["error"] | ReceiptNotFound, Sg["result"], InputOf<Sg>, unknown, unknown, R>
  : Effect.Effect<Sg["result"], Sg["error"] | ReceiptNotFound, R>) : never

/** A client in message form: one function over all messages, each answered at its own type. */
// (answered per the definition's message of that tag: a literal message carries no signature itself)
// (the tag matched as its string: a message tagged with a string enum's member is the method of that name;
// decision 284)
export type MessageClient<U extends AnyMessage> = <M extends U>(message: M) => Call<SignatureOfMessage<Extract<U, { readonly _tag: `${M["_tag"] & (string | number)}` }>>>
/** A client in method form: one function per method (Golem's clients). */
export type MethodClient<U extends AnyMessage> = { readonly [M in U as M["_tag"]]: EachCall<M, MessageArguments<Extract<U, { readonly _tag: M["_tag"] }>>> }
// (per message: two members' messages of one tag are a union of calls, whose argument must fit each)
type EachCall<M extends AnyMessage, All> = M extends unknown ? (...argument: ArgsAll<M["argument"], All>) => Call<SignatureOfMessage<M>> : never

/** A definition typed as a union gives no client form (`methodClient`, `messageClient`, `Actor.fromId`,
 *  `Invocation.attach`, `Actor.tools`): at runtime it is one member, so a call or id fit for another would
 *  go to it. */
export type NotUnion<D, T> = [D] extends [UnionToIntersectionOf<D>] ? T : never
/** The same check on what an applied call gives, so a helper generic over a whole definition, where
 *  `NotUnion` is undecided, carries it to its callers: `unknown` for one definition, `never` for a union
 *  (on a result), or a requirement no Layer provides (on an Effect's requirements). */
export type UnionMark<D> = [D] extends [UnionToIntersectionOf<D>] ? unknown : never
export type UnionDefinition<D> = [D] extends [UnionToIntersectionOf<D>] ? never : { readonly "a definition typed as a union gives no client form": D }
type UnionToIntersectionOf<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never
/** Method client from message client: `methods.book(300)` is `messages(Actor.messages(D).book(300))`. */
export const methodClient = <D extends ActorDefinitionBase<any, any, any>>(d: D): NotUnion<D, (client: MessageClient<MessageOf<D>>) => MethodClient<MessageOf<D>> & UnionMark<D>> =>
  ((client: MessageClient<MessageOf<D>>) =>
    Object.fromEntries(Object.keys(d.methods).map((tag) => [tag, (argument: unknown) => client({ _tag: tag, argument } as never)]))) as never

/** Message client from method client: `client(m)` is `methods[m._tag](m.input)`. */
// (from a method client, or an actor's client, `Client<D>`, which a helper over a definition's parts holds)
export const messageClient = <D extends ActorDefinitionBase<any, any, any>>(_d: D): NotUnion<D, (c: MethodClient<MessageOf<D>> | ClientOf<D>) => MessageClient<MessageOf<D>> & UnionMark<D>> =>
  ((c: unknown) =>
    ((m: AnyMessage) => (c as Record<string, (i: unknown) => unknown>)[m._tag]!(m.argument))) as never

// ---- Building calls from invocations (for drivers).

/** What a driver offers to turn one invocation into a call. */
export interface InvocationPort {
  /** Start the invocation; report its elements and its one end, in order: each element of its stream once, in the order
   *  emitted, and the end after the last (decision 462). The provider puts them in order where its wires arrive (a
   *  client record, an inbox, a waiter); nothing is reported after the end. */
  // (`found`: a receipt's call, its record found, before any element or end; what `Http.handler` waits for before it
  // answers a re-attach that streams, so a record not found is a 404, ticket 32)
  // (`atBound`: an attach over HTTP with a bound, decision 517, for a provider that serves the attach elsewhere (in
  // another process) to apply the bound where it is served: it calls `take` as it starts, so `Http.handler` does not
  // leave by its own clock, and `left` once the attach was ended there at the bound, the invocation running on, so
  // that leaving is one answer, never a message beside it whose order to the request's end could break)
  // (`keyed`: the key is the one its caller gave, so the call is one per (actor, method, key), decision 714: the
  // provider marks its invoke so, `Wire`'s `scope` "")
  // (`applied`: the invocation applied the oldest element its caller sent that it had not yet applied (a turn handling
  // it was saved, a function run took it, or it ended): what it holds of its caller's input, which bounds the caller
  // (`bounds.ts`, `HELD_INPUT_ELEMENTS`), went down by one. A port that receives tells each, or its caller, having sent
  // the bound, waits until the invocation's end)
  readonly start: (events: { readonly element: (v: unknown) => void; readonly end: (exit: import("./function.js").Exit) => void; readonly found?: () => void; readonly atBound?: AtBound; readonly applied?: () => void }, idempotencyKey?: string, keyed?: boolean) => void
  /** Whether this port tells each element its invocation applied (`start`'s `applied`): its caller then sends one only
   *  while the invocation has room for it (`bounds.ts`). Ticket 111 gives every provider's port this; until a port has
   *  it, its caller sends as its input comes. */
  readonly applies?: true
  /** (a port that `applies`) The characters of an element's JSON as the invocation is sent it, encoded through its
   *  method's `receives`: what its caller counts against `HELD_INPUT_CHARS`. Not the value's own JSON, which a bigint
   *  or a symbol has none of, and a date or an option another; one that does not encode counts 0 (its send is the
   *  defect, as before, decision 794). */
  readonly size?: (v: unknown) => number
  /** Send an element to the invocation (what it receives). */
  readonly send: (v: unknown) => void
  /** Interrupt the invocation. */
  readonly interrupt: () => void
  /** (an attach) Stop hearing the invocation, which runs on: an attach over HTTP at its bound (decision 517). What the
   *  call holds for its caller is let go; nothing is sent to the invocation. Without it, leaving sends nothing. */
  readonly leave?: () => void
  /** (a streaming call) Its caller read an element, the oldest it held: the provider's count of what its caller holds
   *  unread, which bounds the producer (`bounds.ts`), goes down by one. */
  readonly read?: () => void
}

/** A non-streaming call: the invocation's Exit is the Effect's. Interrupting
 *  the Effect interrupts the invocation. */
export const effectCall = (port: InvocationPort): Effect.Effect<unknown, unknown> =>
  Effect.flatMap(Effect.all([Effect.service(IdempotencyKey), Effect.service(AttachFound), Effect.service(AttachLeave), Effect.service(KeyGiven)]), ([key, found, leave, given]) => Effect.callback<unknown, unknown>((resume, signal) => {
    let ended = false
    signal.addEventListener("abort", () => { if (!ended) goneAway(port, leave) })
    port.start({
      ...(found !== undefined ? { found } : {}),
      ...atBoundOf(leave, () => { if (ended) return; ended = true; resume(Effect.interrupt) }),
      element: () => {},
      end: (exit) => {
        ended = true
        resume(exit._tag === "Success" ? Effect.succeed(exit.value) : exit._tag === "Failure" ? Effect.fail(exit.error) : exit._tag === "Unavailable" ? Effect.die(unavailableOf(exit)) : Effect.interrupt)
      }
    }, key, keyedBy(key, given))
  }))

/** A streaming call: a Channel. Output elements are the invocation's emitted elements
 *  and its done value is its result; input elements are sent to it. Closing
 *  the Channel's scope early interrupts the invocation. */
export const channelCall = (port: InvocationPort): Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown> =>
  Ch.unwrap(Effect.map(Effect.all([Effect.service(IdempotencyKey), Effect.service(AttachFound), Effect.service(AttachLeave), Effect.service(KeyGiven)]), ([key, found, leave, given]) => channelOf(port, key, found, leave, keyedBy(key, given)))) as never
/** Told once a receipt's call has found its record (`InvocationPort.start`'s `found`): `Http.handler` provides it to a
 *  re-attach's call (internal, not API). */
export const AttachFound = Context.Reference<(() => void) | undefined>("shem/internal/AttachFound", { defaultValue: () => undefined })
/** An attach that may leave its invocation running (decision 517): set `leaving` before the call is interrupted, and the
 *  call lets the invocation go (`InvocationPort.leave`) instead of interrupting it; `received` counts the elements its
 *  caller sent that were passed to the invocation, so a caller attaching again sends the rest; `bound` is the attach's
 *  bound, and `taken` says a provider applies it where the attach is served (`AtBound`). */
export interface Leave { leaving: boolean; received: number; readonly bound: number; taken: boolean }
/** An attach's bound, for a provider to apply where the attach is served (`InvocationPort.start`'s `atBound`): its
 *  length (ms, from the attach's start), `take` (the provider applies it: `Http.handler` does not leave by its own
 *  clock), and `left` (the attach was ended at the bound, the invocation running on: the call ends as one that left). */
export interface AtBound { readonly bound: number; readonly take: () => void; readonly left: () => void }
/** The `atBound` of an attach that may leave, given how its call ends as one that left. */
const atBoundOf = (leave: Leave | undefined, ends: () => void): { readonly atBound?: AtBound } =>
  leave === undefined ? {} : { atBound: { bound: leave.bound, take: () => { leave.taken = true }, left: () => { leave.leaving = true; ends() } } }
/** Given by `Http.handler` to a re-attach's call (internal, not API). */
export const AttachLeave = Context.Reference<Leave | undefined>("shem/internal/AttachLeave", { defaultValue: () => undefined })
/** How long `Http.handler`'s attach waits for its end before it answers "still running" (decision 517): `ATTACH_BOUND`,
 *  shorter only where a test provides it. */
export const AttachBound = Context.Reference<number>("shem/internal/AttachBound", { defaultValue: () => ATTACH_BOUND })
/** How long `Http.handler`'s `?events` stays silent before it sends a blank line (ticket 561): `EVENTS_KEEPALIVE`,
 *  shorter only where a test provides it. */
export const EventsKeepAlive = Context.Reference<number>("shem/internal/EventsKeepAlive", { defaultValue: () => EVENTS_KEEPALIVE })
/** The caller went away: the invocation is interrupted, or, for an attach leaving at its bound, let go. */
const goneAway = (port: InvocationPort, leave: Leave | undefined): void => { if (leave?.leaving === true) port.leave?.(); else port.interrupt() }
const channelOf = (port: InvocationPort, key: string | undefined, found: (() => void) | undefined, leave?: Leave, keyed = false): Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown> =>
  Ch.fromTransform((upstream: Pull.Pull<unknown, unknown, unknown>, scope: Scope.Scope) => Effect.gen(function* () {
    const out = yield* Queue.unbounded<unknown, unknown>()
    let ended = false
    // (what the invocation holds of this caller's input, unapplied: each element's size, oldest first; the caller takes
    // its next element from its input only while there is room for it, `bounds.ts`)
    const unapplied: Array<number> = []
    let unappliedChars = 0
    let roomWaiter: (() => void) | undefined
    const wakeSender = () => { const w = roomWaiter; roomWaiter = undefined; w?.() }
    const close = (exit: import("./function.js").Exit) => {
      ended = true
      Queue.failCauseUnsafe(out, exit._tag === "Success" ? Cause.fail(Cause.Done(exit.value)) : exit._tag === "Failure" ? Cause.fail(exit.error) : exit._tag === "Unavailable" ? Cause.die(unavailableOf(exit)) : Cause.interrupt())
    }
    port.start({
      ...(found !== undefined ? { found } : {}),
      ...atBoundOf(leave, () => { if (!ended) close({ _tag: "Interrupt" }) }),
      // (in order, from the provider, decision 462; nothing after the end)
      element: (v) => { if (!ended) Queue.offerUnsafe(out, v) },
      end: (exit) => { if (!ended) close(exit); wakeSender() },
      applied: () => { if (unapplied.length > 0) unappliedChars -= unapplied.shift()!; wakeSender() }
    }, key, keyed)
    yield* Scope.addFinalizer(scope, Effect.sync(() => { if (!ended) goneAway(port, leave) }))
    // Feed what the caller sends; stop quietly when its input ends.
    // (each counted as it is passed on, for an attach that leaves: `Leave.received`; the next taken from the caller's
    // input only once the invocation has room for it, so a slow invocation holds its caller back, `bounds.ts`; the
    // element in hand waits here, not counted; after the end nothing is sent)
    const bounded = port.applies === true
    const measured = (v: unknown): number => { try { return port.size?.(v) ?? 0 } catch { return 0 } }
    const room = (size: number): Effect.Effect<void> => Effect.suspend(() => !bounded || ended || hasInputRoom(unapplied.length, unappliedChars, 1, size)
      ? Effect.void
      : Effect.flatMap(Effect.callback<void>((resume) => { roomWaiter = () => resume(Effect.void) }), () => room(size)))
    yield* Effect.forkIn(
      Effect.forever(Effect.flatMap(upstream, (v) => { const size = bounded ? measured(v) : 0; return Effect.andThen(room(size), Effect.sync(() => {
        if (ended) return
        if (bounded) { unapplied.push(size); unappliedChars += size }
        port.send(v); if (leave !== undefined) leave.received++
      })) })).pipe(Effect.catchCause(() => Effect.void)),
      scope
    )
    // (each element taken is one its caller has read: the provider's producer may go on, `InvocationPort.read`)
    const read = port.read
    return (read === undefined ? Queue.take(out) : Effect.tap(Queue.take(out), () => Effect.sync(read))) as Pull.Pull<unknown, unknown, unknown>
  }))
