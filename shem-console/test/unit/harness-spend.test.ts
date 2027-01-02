// Ticket 551, unit: a loop harness's step spend (Shem's ticket 513, decision 1182) on the Agent tab and in the
// Interrupt dialog. `LoadSpend` (src/core/actor-tabs.ts) reads `spend` from the actor's inspect through the core
// client, here the unit harness's client over a stub inspect, for each answer a reader meets: one prompt running,
// two, none (`prompts: []`) and no `spend` key (no loop harness). Then, for the same answers, the Agent tab's budget
// (a bar per running prompt, steps of the limit, by its handle; a line while idle or with no step budget) and the
// Interrupt dialog's SPEND row, through `x` on the tab as the web's frame opens it.
//
// The wording is `shem inspect`'s (`3 of 16 steps`, `no prompt running, 16 steps each`), written out here so the
// cases say what a person reads.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { Story } from "effect/ui/testing"
import { ActorTabsEvents, ActorTabsLogic, LoadSpend, tabScreenOf } from "../../src/core/actor-tabs.ts"
import { ShemClient } from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import { type ActorDetail, ConnectionInfo } from "../../src/core/domain.ts"
import { interruptDialogFor } from "../../src/core/dialogs.ts"
import { actorTabKeys } from "../../src/core/keys.ts"
import { clientOf, detail } from "./harness.ts"

const T = copy.tabs207
const NOW = Date.UTC(2027, 0, 1, 10, 0, 0)
const INFO = ConnectionInfo.make({ name: "shop", url: "http://127.0.0.1:7400", types: ["support"], production: false })
const STATE = { instructions: "Help the customer.", workspace: null, bindings: {}, steers: [], history: [] }

/** A harness `s-<n>` serving `prompts`, with inspect's `spend` as given (none: no `spend` key). */
const harness = (key: string, prompts: ReadonlyArray<string>, spend?: { readonly limit: number; readonly prompts: ReadonlyArray<{ readonly handle: string; readonly steps: number }> }): ActorDetail => ({
  ...detail("support", key, STATE as never, 7),
  serving: prompts.map((handle) => ({ handle, method: "prompt", caller: "external" })),
  ...(spend === undefined ? {} : { spend: { unit: "steps", ...spend } })
}) as ActorDetail

/** The four answers, each with the harness that gives it and what the reader, the tab and the dialog say. */
const CASES = [
  {
    name: "one prompt running", d: harness("s-1", ["p-3"], { limit: 16, prompts: [{ handle: "p-3", steps: 3 }] }),
    reading: { _tag: "Steps", limit: 16, prompts: [{ handle: "p-3", steps: 3 }] },
    bars: [["p-3", "3 of 16 steps", "3", "16"]], line: null, row: "3 of 16 steps"
  },
  {
    name: "two prompts running", d: harness("s-2", ["p-3", "p-4"], { limit: 16, prompts: [{ handle: "p-3", steps: 3 }, { handle: "p-4", steps: 16 }] }),
    reading: { _tag: "Steps", limit: 16, prompts: [{ handle: "p-3", steps: 3 }, { handle: "p-4", steps: 16 }] },
    bars: [["p-3", "3 of 16 steps", "3", "16"], ["p-4", "16 of 16 steps · at limit", "16", "16"]], line: null, row: "p-3: 3 of 16 steps; p-4: 16 of 16 steps · at limit"
  },
  {
    // (idle: no prompt running; the dialog's case is a prompt the detail saw serving that the spend, read a moment
    //  later, no longer counts)
    name: "idle, prompts: []", d: harness("s-3", ["p-5"], { limit: 16, prompts: [] }),
    reading: { _tag: "Steps", limit: 16, prompts: [] },
    bars: [], line: "no prompt running, 16 steps each", row: "no prompt running, 16 steps each"
  },
  {
    name: "no spend key", d: harness("s-4", ["p-6"]),
    reading: { _tag: "NoBudget" },
    bars: [], line: "no step budget", row: "no step budget"
  }
] as const

/** `LoadSpend`'s answer for `d`, its layer over the unit harness's client of `world` (the calls it makes in `calls`). */
const viaLoadSpend = (world: ReadonlyArray<ActorDetail>, d: ActorDetail, calls?: Array<unknown>) =>
  Effect.gen(function*() { return yield* ((yield* LoadSpend) as any)({ type: d.actor, key: d.key, turn: d.turn }) }).pipe(
    Effect.provide(LoadSpend.layer.pipe(Layer.provide(Layer.succeed(ShemClient, clientOf({ types: ["support"], details: world, calls: calls as never })))))) as Effect.Effect<unknown>

const props = (d: ActorDetail) => ({ tab: "agent" as const, type: d.actor, key: d.key, active: true, detail: d, now: NOW })
type Budget = { readonly text: string | null; readonly why?: string | null; readonly bars?: ReadonlyArray<{ readonly handle: string; readonly text: string; readonly steps: number; readonly limit: number }> }

describe("LoadSpend reads a loop harness's spend from inspect (ticket 551)", () => {
  for (const c of CASES) it.effect(`${c.name}: the reader answers what inspect's spend says`, () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* viaLoadSpend(CASES.map((x) => x.d), c.d), c.reading)
    }))
  it.effect("it reads through the client's inspect, of the actor it is asked about", () =>
    Effect.gen(function*() {
      const calls: Array<unknown> = []
      const d = CASES[0].d
      yield* viaLoadSpend([d], d, calls)
      assert.deepStrictEqual(calls, [{ op: "inspect", type: "support", key: "s-1" }])
    }))
})

describe("the Agent tab's budget and the Interrupt dialog's SPEND row, for each answer (ticket 551)", () => {
  for (const c of CASES) it.effect(`${c.name}: the budget draws it, and x's dialog names it`, () =>
    Effect.gen(function*() {
      const s = (yield* Story.make(ActorTabsLogic, props(c.d))).keepPending("modes").keepPending("graph").keepPending("spend")
      s.loaded("spend", c.reading as never)
      const a = tabScreenOf(props(c.d), s.model, { spend: c.reading } as never)
      if (a._tag !== "Agent") return assert.fail(a._tag)
      const budget = a.budget as Budget
      assert.deepStrictEqual((budget.bars ?? []).map((b) => [b.handle, b.text, String(b.steps), String(b.limit)]), c.bars.map((b) => [...b]))
      assert.strictEqual(budget.text, c.line)
      if (c.reading._tag === "NoBudget") assert.include(budget.why ?? "", "Harness.loop", "why it has none: it is no loop harness")
      assert.notInclude(a.degraded.join(" "), "#513", "nothing of the spend is said missing")
      for (const r of actorTabKeys.agent.filter((r) => r.key === "x")) s.send(r.message)
      const prompts = c.d.serving.map((x) => (x as { handle: string }).handle)
      s.emitted(ActorTabsEvents.RequestedInterrupt({ prompts, tools: [], spend: c.row }))
      const dialog = interruptDialogFor({ type: "support", key: c.d.key, prompts, tools: [], spend: c.row }, { connection: INFO })
      assert.deepInclude(dialog.rows.map((r) => [r.label, r.value]), [T.dialog.spend, c.row])
    }))
})

// (ticket 557: a prompt at its limit says so in text, in its bar's label and the SPEND row; one below it doesn't)
describe("a prompt at its limit says so (ticket 557)", () => {
  const at = (steps: number) => ({ _tag: "Steps", limit: 16, prompts: [{ handle: "p-9", steps }] }) as const
  const label = (steps: number) => {
    const a = tabScreenOf(props(CASES[0].d), { cursor: 0, view: "chart", open: null, note: null }, { spend: at(steps) } as never)
    return a._tag === "Agent" ? (a.budget as Budget).bars?.[0]?.text : undefined
  }
  it("at the limit, the label reads at limit; below it, it doesn't", () => {
    assert.strictEqual(label(16), "16 of 16 steps · at limit")
    assert.strictEqual(label(15), "15 of 16 steps")
  })
  it.effect("the SPEND row, through x, says it too", () =>
    Effect.gen(function*() {
      const d = harness("s-9", ["p-9"], { limit: 16, prompts: [{ handle: "p-9", steps: 16 }] })
      const s = (yield* Story.make(ActorTabsLogic, props(d))).keepPending("modes").keepPending("graph").keepPending("spend")
      s.loaded("spend", at(16) as never)
      for (const r of actorTabKeys.agent.filter((r) => r.key === "x")) s.send(r.message)
      s.emitted(ActorTabsEvents.RequestedInterrupt({ prompts: ["p-9"], tools: [], spend: "16 of 16 steps · at limit" }))
    }))
})
