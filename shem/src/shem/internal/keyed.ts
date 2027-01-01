/**
 * Where a call's key comes from (decision 714): the key its caller gave (`KeyGiven`, in `given.ts`) dedupes it; an
 * implementation's own key, passed on to the calls it makes, does not.
 */
import { Effect } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import { IdempotencyKey } from "../Idempotency.js"
import { KeyGiven, keyedBy, OwnRun } from "./given.js"

/** The call's key and whether its caller gave it, read where a call starts. */
export const callKey: Effect.Effect<{ readonly key: string | undefined; readonly keyed: boolean }> =
  Effect.suspend(() => Effect.map(Effect.all([Effect.service(IdempotencyKey), Effect.service(KeyGiven)]), ([key, given]) => ({ key, keyed: keyedBy(key, given) })))

/** Run `self` (an implementation, an Effect or a Channel) under its invocation's key, given to none of the calls it
 *  makes: they pass the key on, and each runs (decision 714). `own`: the run one per key it is, where its provider's
 *  table holds it by key (a call it makes with its own key then ends `CallCycle`, ticket 283); any other run is none. */
export const implementationKeyed = <C>(self: C, key: string, own?: OwnRun): C =>
  (Effect.isEffect(self)
    ? Effect.provideService(Effect.provideService(Effect.provideService(self as Effect.Effect<unknown, unknown, unknown>, KeyGiven, undefined), IdempotencyKey, key), OwnRun, own)
    : Ch.provideService(Ch.provideService(Ch.provideService(self as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown, unknown>, KeyGiven, undefined), IdempotencyKey, key), OwnRun, own)) as C

/** Run `self` (a call) with `key` as the one its caller gave (an HTTP router's `Idempotency-Key`), or, when `given` is
 *  false, as its key only (a key Shem's own client passed on, `Shem-Key`, or one the router made). */
export const routerKeyed = <C>(self: C, key: string, given: boolean): C =>
  (Effect.isEffect(self)
    ? Effect.provideService(Effect.provideService(self as Effect.Effect<unknown, unknown, unknown>, KeyGiven, given ? key : undefined), IdempotencyKey, key)
    : Ch.provideService(Ch.provideService(self as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown, unknown>, KeyGiven, given ? key : undefined), IdempotencyKey, key)) as C
