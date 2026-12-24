// The cost of a send to an actor on Golem, as measured, not checked against a bound: how long a wire to an actor's
// agent takes from Effect code in a function (`umvcost`: `n` calls of `umv.ping`, one after another, timed inside the
// function's worker) and from an actor's turn (`umvcaller.fan`: `n` triggers of `ping` in one turn, timed from outside,
// less the same turn with none), each to one actor (`same`: every send after the first finds the target checked
// already) and to `n` of them (`distinct`: each one new). Printed as `# send-cost: ...` lines, the median of ROUNDS
// rounds, in ms per send, to compare before and after a change to how a wire reaches an actor (as the move guard on
// every path into an actor's agent, scripts/unmovable.mjs).
//   node scripts/send-cost.mjs [<run>]   (on a server with this app deployed: node scripts/golem-server.mjs --deploy --)
import { need } from "./env.mjs"
import { Effect, Layer } from "effect"
import { Actor, Fn, Http, ShemProvider } from "shem"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const { UmvCaller, UmvCost } = await import("../src/unmovable-app.ts")
const N = 50, ROUNDS = 5
const go = (program) => Effect.runPromise(Effect.provide(program, ShemProvider.remote({ actors: [UmvCaller], functions: [UmvCost] }).pipe(Layer.provideMerge(Http.provider(base)))))
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }
const timed = async (f) => { const t0 = performance.now(); await f(); return performance.now() - t0 }
const said = []
for (const distinct of [false, true]) {
  const which = distinct ? "distinct" : "same"
  // (a round's targets its own, so `distinct` sends always go to agents not yet made, and `same` to one made by its
  // first send; one round first, unmeasured, so every agent type and route is warm)
  const fn = [], turn = []
  for (let r = -1; r < ROUNDS; r++) {
    const tag = `${run}-${which}-${r}`
    const inside = await go(Fn.client(UmvCost)({ n: N, distinct, run: `f-${tag}` }))
    const caller = Actor.client(UmvCaller)({ run: `c-${tag}` })
    const none = await timed(() => go(caller.fan({ n: 0, distinct, run: `t0-${tag}` })))
    const some = await timed(() => go(caller.fan({ n: N, distinct, run: `t-${tag}` })))
    if (r < 0) continue
    fn.push(inside / N)
    turn.push((some - none) / N)
  }
  said.push(`# send-cost: ${which}: from a function ${median(fn).toFixed(2)} ms a call (${fn.map((x) => x.toFixed(2)).join(", ")}); from a turn ${median(turn).toFixed(2)} ms a trigger (${turn.map((x) => x.toFixed(2)).join(", ")})`)
}
for (const s of said) console.log(s)
