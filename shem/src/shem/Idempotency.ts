/**
 * Idempotency keys for invocations.
 *
 * Every invocation (of a function or an actor's method) carries an
 * idempotency key. An implementation may ignore it; an HTTP implementation
 * sends it as an `Idempotency-Key` header. The key is ambient, the Effect
 * way: a caller sets it with `withIdempotencyKey(key)`, otherwise the
 * provider mints a fresh one; an implementation reads `IdempotencyKey`.
 *
 * Requests an actor makes while handling an invocation get keys derived
 * from that invocation's key and their position in the actor's log, so a
 * replay derives the same keys (as Golem derives keys for the remote calls
 * of one invocation). `derive(base, ...parts)` is the derivation, for
 * implementations that make several external calls of their own.
 */
import { Context, Effect } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import { KeyGiven } from "./internal/given.js"

/** The current invocation's idempotency key, if any. */
export const IdempotencyKey = Context.Reference<string | undefined>("shem/IdempotencyKey", { defaultValue: () => undefined })

/**
 * Why a key cannot be an invocation's, or undefined: a key travels as the `Idempotency-Key` header (`Http.provider`,
 * the HTTP routers), so it must arrive unchanged: a string, not empty (an empty key was sent as none, and the
 * invocation got a fresh one), without spaces or tabs at its ends (a header's value is trimmed), and without control
 * characters or characters past U+00FF (no header carries them: the call died over HTTP). Each provider would
 * otherwise see another key than the one given (adversarial pass 109).
 */
export const keyRefusal = (key: unknown): string | undefined =>
  typeof key !== "string" ? `the idempotency key ${String(key)} is not a string`
  : key === "" ? "the idempotency key is empty"
  : /^[ \t]|[ \t]$/.test(key) ? `the idempotency key ${JSON.stringify(key.slice(0, 60))} starts or ends with a space or a tab (an Idempotency-Key header's value is trimmed)`
  : /[\u0000-\u0008\u000a-\u001f\u007f]/.test(key) ? `the idempotency key ${JSON.stringify(key.slice(0, 60))} holds a control character (no Idempotency-Key header carries it)`
  : /[^\u0000-\u00ff]/.test(key) ? `the idempotency key ${JSON.stringify(key.slice(0, 60))} holds a character past U+00FF (no Idempotency-Key header carries it)`
  : undefined
const checkKey = (key: unknown): void => { const why = keyRefusal(key); if (why !== undefined) throw new Error(`Idempotency.withIdempotencyKey: ${why}`) }

type Call = Effect.Effect<any, any, any> | Channel.Channel<any, any, any, any, any, any, any>
// (given: the call dedupes by it, decision 714)
const keyed = (self: Effect.Effect<unknown, unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown, unknown>, key: string) =>
  Effect.isEffect(self) ? Effect.provideService(Effect.provideService(self, KeyGiven, key), IdempotencyKey, key) : Ch.provideService(Ch.provideService(self, KeyGiven, key), IdempotencyKey, key)
/** Run `self` (a call: an Effect, or a Channel if it streams) with this idempotency key. A key that cannot travel
 *  unchanged as an `Idempotency-Key` header (`keyRefusal`) is refused when given. A call of an actor's method made
 *  with it, or a submission, is one call per (actor, method, key) within its receipt retention: made again while the
 *  first runs, it attaches to it; after its end, it hears the kept end and nothing runs; after the retention, it runs
 *  again (decision 714). */
export const withIdempotencyKey: {
  (key: string): <C extends Call>(self: C) => C
  <C extends Call>(self: C, key: string): C
} = function (...args: ReadonlyArray<unknown>): any {
  if (args.length >= 2) { checkKey(args[1]); return keyed(args[0] as never, args[1] as string) }
  checkKey(args[0])
  return (self: Call) => keyed(self as never, args[0] as string)
} as never

/** A deterministic key derived from a base key and parts (UUID-shaped). */
export const derive = (base: string, ...parts: ReadonlyArray<string | number>): string => {
  const input = [base, ...parts].join("\u0000")
  // Four independent 32-bit FNV-1a variants make 128 bits.
  const words = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b].map((seed) => {
    let h = seed >>> 0
    for (let i = 0; i < input.length; i++) { h ^= input.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
    return h.toString(16).padStart(8, "0")
  }).join("")
  return `${words.slice(0, 8)}-${words.slice(8, 12)}-5${words.slice(13, 16)}-${words.slice(16, 20)}-${words.slice(20, 32)}`
}

let counter = 0
/** A fresh key, for invocations started without one. */
export const fresh = (): string => derive(`fresh:${Date.now()}:${Math.random()}`, ++counter)
