// An application module whose handlers defect (test/cli-defect-log.ts runs it through the bin): a function that dies,
// an actor method that throws, and a function that logs. The provider logs each defect; under `shem` that log is stderr's, never stdout's.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

export const Crash = Fn.define("crash", { result: Schema.String })
const crash = Fn.implement(Crash)(() => Effect.die(new Error("crash on purpose")))
export const Chatty = Fn.define("chatty", { result: Schema.String })
const chatty = Fn.implement(Chatty)(() => Effect.as(Effect.log("chatty logs"), "ok"))
export const Bomb = Actor.define("bomb", { methods: { explode: { result: Schema.Number }, ok: { result: Schema.Number } } })
const bomb = Actor.implement(Bomb)({
  methods: {
    explode: () => { throw new Error("explode on purpose") },
    ok: ({ succeed }) => [succeed(1)]
  }
})

export const implementations = Layer.mergeAll(ShemProvider.host(bomb), crash, chatty)
export default Cli.app([Crash, Chatty, Bomb], implementations.pipe(Layer.provideMerge(ShemProvider.memory)))
