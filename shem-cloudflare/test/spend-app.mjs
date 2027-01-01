// Ticket 513's fixture: a loop harness `spender` (maxSteps 5) whose model, for a prompt `hold <n>`, calls the `tick`
// tool at each step before the n-th, and at the n-th never answers, so the prompt stays running at n steps taken; its
// caller, reading its stream, knows it got there once it has heard n - 1 tool results. Also a counter, which has no
// spend. Imported by the Worker test/ticket513-spend.mjs builds, and by that test for Http.handler on memory.
import { Effect, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Model } from "shem"

export const Tick = Fn.define("tick", { result: Schema.Number })
export const tick = Fn.implement(Tick)(() => Effect.succeed(1))
export const Spender = Harness.named("spender")
export const spender = Harness.loop({ as: Spender, tools: [Tick], maxSteps: 5, contextFiles: [] })
export const Counter = Actor.define("counter", { methods: { next: { result: Schema.Number } } })
export const counter = Actor.implement(Counter)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) } })
export const model = Fn.implement(Model.Step)((a) => {
  const first = a.messages[0]
  const at = Number(/hold (\d+)/.exec(first !== undefined && first.role === "user" ? first.text : "")?.[1] ?? 1)
  const step = a.messages.filter((m) => m.role === "tool").length + 1
  if (step < at) return Ch.fromIterable((function* () { return { text: "", calls: [{ id: `t${step}`, name: "tick", params: {} }] } })())
  return Ch.never
})
export const definitions = [Spender, Counter, Tick]
