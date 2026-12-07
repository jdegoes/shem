// Adversarial compile-time checks, pass 81: type-safety holes an adversarial read found (decision 264).
// Type-only: every check is inside a function never called. Each `@ts-expect-error` names a wrong program that
// compiles today; each line marked "rejects a correct program" fails to compile today.
import { Layer, Schema } from "effect"
import { Actor, Fn } from "../src/shem/index.js"

const Approver81 = Actor.define("approver81", { methods: { approve: { argument: { what: Schema.String }, result: Schema.Boolean } } })
type NotBound81 = { readonly "Fn.toolkit's method tools are bound (Actor.tool(method, { to }))": "approve" }

// 1. Decision 263's overloads for a `to` that may be undefined come before the unbound overload
//    (`options?: { to?: undefined; name?: undefined }`), so a `to` typed `undefined` (surely unbound) now resolves to
//    the maybe-bound overload: `MethodTool<Sg, N, boolean, D>`, not `false`. `NotATool` (`true extends B`) accepts
//    `boolean`, so `Fn.toolkit` of a surely unbound tool lost its type error (before pass 80 it was the requirement
//    "Fn.toolkit's method tools are bound"); `Fn.toolkit` throws when built.
export const surelyUnboundToolkit81 = () => {
  const { handlers } = Fn.toolkit(Actor.tool(Approver81.methods.approve, { to: undefined }))
  // @ts-expect-error a method tool whose `to` is undefined is unbound: Fn.toolkit's requirement says so
  const h: Layer.Layer<Layer.Success<typeof handlers>, never, Exclude<Layer.Services<typeof handlers>, NotBound81>> = handlers
  return h
}

// 2. Decision 263 takes `to: ActorId | undefined`, but not an options object whose `to` (and `name`) are optional keys,
//    the shape a helper forwarding its caller's options has; the runtime reads `options.to ? ... : {}` and
//    `options.name ?? method.name` alike for either.
export const forwardedToolOptions81 = (options: { readonly to?: Actor.Id<"approver81", typeof Approver81>; readonly name?: string }) =>
  // rejects a correct program: options with optional `to` and `name`, forwarded as given
  Actor.tool(Approver81.methods.approve, options)
