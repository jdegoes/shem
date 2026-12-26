/**
 * An actor turn's sign of life before each awaited host call (the mid-call bound, decision 776; DR-5's regression on
 * 1fa32a8f). An actor's handlers are synchronous (shem's host, `receive`), so a turn on Golem awaits only Shem's own
 * host calls: lease reads, a send's look, creation and trigger, a function run's send, promise completions, a
 * caller's inbox told of a wait for room. Each is bounded by `FIRST_START`, by a timer of Shem's or by Golem's agent
 * start, or else is a host call that never returns, which the bound is there to take as lost. While an actor's agent
 * runs a wire, `TurnBeat` holds its `heartbeat` (rate-limited to once each `BEAT`), and `hostStep` runs it before the
 * call, in the turn's own order: no fiber beside the turn, so its host calls stay one sequence, the same in a replay.
 * A live turn's longest silence is then `BEAT` (a beat skipped as too soon) plus one call (`FIRST_START`): 64 s, under
 * the 68 s bound, however many calls it makes.
 *
 * src/shem-golem.ts reaches Golem's awaited host calls only through this module: `Agents` and `Reflection` (each
 * member stepped) and `hostStep` around every client call (`enveloped`, the one wrapper of every Shem agent method's
 * call, trigger and schedule, and the few clients outside it). scripts/turn-beat-check.mjs holds that (setup part).
 */
import { Context, Effect } from "effect"
import { Agents as GolemAgents, Reflection as GolemReflection } from "@golemcloud/effect-golem"

/** The beat of the actor turn under way (none outside one: a router, a worker, an inbox, a helper). */
export const TurnBeat = Context.Reference<Effect.Effect<void> | undefined>("shem-golem/TurnBeat", { defaultValue: () => undefined })

/** `e`, after the turn's beat if one is under way; the beat itself runs with none, so its own calls do not beat. */
export const hostStep = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.flatMap(Effect.service(TurnBeat), (beat) => beat === undefined ? e : Effect.andThen(Effect.provideService(beat, TurnBeat, undefined), e))

/** Golem's `Agents`, as src/shem-golem.ts uses it, each awaited call a `hostStep`. */
export const Agents = {
  getAgentMetadata: ((id) => hostStep(GolemAgents.getAgentMetadata(id))) as typeof GolemAgents.getAgentMetadata,
  getSelfMetadata: hostStep(GolemAgents.getSelfMetadata),
  Promises: {
    create: hostStep(GolemAgents.Promises.create),
    await: ((id) => hostStep(GolemAgents.Promises.await(id))) as typeof GolemAgents.Promises.await,
    complete: ((id, payload) => hostStep(GolemAgents.Promises.complete(id, payload))) as typeof GolemAgents.Promises.complete
  }
} as const
/** Golem's `Reflection`, as src/shem-golem.ts uses it, stepped. */
export const Reflection = {
  getAgentType: ((name) => hostStep(GolemReflection.getAgentType(name))) as typeof GolemReflection.getAgentType
} as const
