// Decision 391's parity, on Golem: an attach issued while its actor is in a long turn (`longturn.spinTo`, pure
// arithmetic with no host call, ended by the clock at an absolute deadline, so every evaluation of the turn ends then:
// ticket 405) answers within ATTACH_PAST_TURN of that turn's end, the bound every other provider keeps
// (shem/test/receipt-retention.ts RR16, shem-cluster/test/ticket32.ts T32-17, shem-cloudflare's CF11, where it is
// measured: 0 to 1 ms on memory, SQLite and Cluster). Through `Http.provider` over the router, as a client attaches.
//
// ALT-1 attach-during-long-turn: the receipt of an ended `next`, attached while `spin` runs, answers by the turn's end
//   plus ATTACH_PAST_TURN. Golem's first look goes through the actor's agent (`look`), queued behind the turn under
//   way, as an attach on memory waits for it (one JavaScript thread): the same bound. With more turns queued ahead of
//   the attach, every provider waits for them (measured on memory, 2026-12-16: four queued turns, the attach answered
//   with the last), so this check, like the others, has one turn under way and none queued.
//
// Mutant `look-behind-queue` (`SHEM_ALT_MUTANT`: the attach issued behind a second turn of twice the bound, as a look
// queued behind the actor's own wires would be): refused. Mutant `calibrated` (`SHEM_CLOCK_MUTANT`, shem/test-clock: the
// turn sized as before, by a calibrating spin's rounds) under a planted slow machine (`SHEM_PLANT_STALL=alt:<ms>`, the
// server stopped while it calibrates): its turn comes out short, ended before the attach, and is refused.
//
//   node scripts/attach-long-turn.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure.
import { need, serverGroup } from "./env.mjs"
import { calibrated, calibration, deadlineIn, stall } from "shem/test-clock"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Actor, Http, Invocation, ShemProvider } from "shem"

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
/** The bound past the turn's end (ms), and the long turn (ms, to its deadline): the same as on every provider (RR16). */
const ATTACH_PAST_TURN = 1_000, LONG_TURN = 200
const LongTurn = Actor.define("longturn", { make: { run: Schema.String }, methods: { next: { result: Schema.Number }, spin: { argument: { rounds: Schema.Number }, result: Schema.Number }, spinTo: { argument: { until: Schema.Number }, result: Schema.Number } } })
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const client = ShemProvider.remote({ actors: [LongTurn] }).pipe(Layer.provideMerge(Http.provider(base)))
const go = (effect) => Effect.runPromise(Effect.provide(effect, client))
const attach = (r) => Effect.exit(Effect.flatten(Invocation.attach(LongTurn)(r)))

await check("attach-during-long-turn", () => go(Effect.gen(function* () {
  const c = Actor.client(LongTurn)({ run: `${run}-attach-long-turn` })
  const r = yield* Invocation.withRetention(c.next.submit(), "5 minutes")
  const first = yield* attach(r)
  if (!Exit.isSuccess(first)) throw new Error(`the first attach: ${String(first)}`)
  // (a turn of `ms`: `spinTo`, ended by the clock at its deadline; under the mutant `calibrated`, as before, rounds of
  // `spin` sized from a calibrating spin timed from outside, the planted slow machine stopping the server there)
  const cal = calibrated() ? calibration(4, 1) : undefined
  if (cal) { cal.begin(); stall("alt", serverGroup()); yield* c.spin({ rounds: cal.rounds }); cal.end() } else stall("alt", serverGroup())
  const longTurn = (ms) => cal ? c.spin({ rounds: cal.for(ms) }) : c.spinTo({ until: deadlineIn(ms) })
  if (cal) console.log(`# calibrated: a spin's round ${cal.perRound().toFixed(1)} ms as a caller sees it; the long turn ${cal.for(LONG_TURN)} rounds`)
  // (the turn under way when the attach is issued: its call's end says when it ended)
  const turn = yield* Effect.forkChild(Effect.map(longTurn(LONG_TURN), () => Date.now()))
  yield* Effect.sleep(LONG_TURN / 10)
  const issued = Date.now()
  const x = yield* (process.env.SHEM_ALT_MUTANT === "look-behind-queue" ? Effect.andThen(longTurn(2 * ATTACH_PAST_TURN), attach(r)) : attach(r))
  const answered = Date.now()
  const ended = yield* Fiber.join(turn)
  console.log(`# an attach during a long turn: answered ${answered - ended} ms after the turn's end`)
  if (issued >= ended) throw new Error(`the attach was issued ${issued - ended} ms after the long turn ended, not during it${cal ? ` (calibrated: a round ${cal.perRound().toFixed(1)} ms)` : ""}`)
  if (!Exit.isSuccess(x)) throw new Error(`the attach: ${String(x)}`)
  if (answered > ended + ATTACH_PAST_TURN) throw new Error(`the attach answered ${answered - ended} ms after the long turn ended (bound ${ATTACH_PAST_TURN} ms)`)
})))
process.exit(failed ? 1 : 0)
