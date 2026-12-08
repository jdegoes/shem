import { Effect } from "effect"
import * as Ch from "effect/Channel"

/** A client whose calls each run through `run`, which provides a context (as code/shem/test/properties/common.ts). */
export const inContext = <C extends object>(client: C, run: (e: Effect.Effect<any, any, any>) => Effect.Effect<any, any>): C => {
  const bind = (r: unknown): unknown => Effect.isEffect(r) ? run(r)
    : Ch.isChannel(r) ? Ch.unwrap(run(Effect.map(Effect.context<never>(), (ctx) => Ch.provide(r, ctx))))
    : r
  const method = (f: any) =>
    Object.assign((...a: Array<unknown>) => bind(f(...a)), Object.fromEntries(["trigger", "triggerAt", "submit"]
      .filter((k) => typeof f[k] === "function").map((k) => [k, (...a: Array<unknown>) => bind(f[k](...a))])))
  return new Proxy(client, { get: (t, k, rcv) => { const v = Reflect.get(t, k, rcv); return typeof v === "function" ? method(v) : v } })
}
