/**
 * The idempotency key a caller gave (decision 714): set by `Idempotency.withIdempotencyKey` and by the HTTP routers
 * for an `Idempotency-Key` header, beside `IdempotencyKey`. A call made with the key its caller gave is one call per
 * (actor, method, key) within its receipt retention, on every provider (`ActorHost`, `Kept`). An implementation's own
 * key (`IdempotencyKey` where it runs) is not one its calls were given: it is set without this, so two calls an
 * implementation makes under its key are two calls (`implementationKeyed`, in `keyed.ts`).
 */
import { Context } from "effect"

/** The key the current call's caller gave, if any (internal, not API). */
export const KeyGiven = Context.Reference<string | undefined>("shem/internal/KeyGiven", { defaultValue: () => undefined })

/** Whether a call under `key` is made with the key its caller gave (`given`): then it dedupes by it (decision 714). */
export const keyedBy = (key: string | undefined, given: string | undefined): boolean => key !== undefined && key === given

/** The header Shem's own HTTP client (`Http.provider`) passes a key on in when its caller did not give it (an
 *  implementation's, or one made for the call): the invocation's key, as `Idempotency-Key` is, but no dedupe key
 *  (decision 714). Every Shem router reads it when no `Idempotency-Key` is given. */
export const SHEM_KEY = "shem-key"

/** The run one per key the current code runs inside (internal, not API, ticket 283): set by `implementationKeyed` for
 *  a run its provider's table holds by key from Effect code (`scope` ""), cleared for any other run; `live` until the
 *  run ends. A call one per key naming this run's function and key, made while it is live, would attach to itself. */
export interface OwnRun { readonly name: string; readonly key: string; readonly live: { on: boolean } }
export const OwnRun = Context.Reference<OwnRun | undefined>("shem/internal/OwnRun", { defaultValue: () => undefined })
