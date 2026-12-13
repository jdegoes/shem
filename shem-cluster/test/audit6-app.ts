/**
 * The sixth audit's application, shared by its stalled-caller test (`audit6-stall.ts`) and its caller process
 * (`audit6-caller.ts`): an actor whose method calls a function that answers only once the test opens its gate, so the
 * test chooses when the call ends.
 *
 * - `a6gate({ tag })` logs its start (`log.started`), waits until `gates.get(tag)` is called, logs its end
 *   (`log.ended`) and answers `done:<tag>`.
 * - `a6work.go({ tag })` calls `a6gate` and answers its result (interrupted if it was).
 */
import { Effect, Exit, Schema } from "effect"
import { Actor, Call, Fn, Method } from "shem"

/** The runs of `a6gate` in this process, by their `tag`: begun, and answered. */
export const log = { started: [] as Array<string>, ended: [] as Array<string> }
/** Each waiting run's gate, by its `tag`: calling it lets the run answer. */
export const gates = new Map<string, () => void>()

export const Gate = Fn.define("a6gate", { argument: { tag: Schema.String }, result: Schema.String })
export const gate = Fn.implement(Gate)(({ tag }) => Effect.callback<string>((resume) => {
  log.started.push(tag)
  gates.set(tag, () => { log.ended.push(tag); resume(Effect.succeed(`done:${tag}`)) })
}))

export const Work = Actor.define("a6work", { methods: { go: { argument: { tag: Schema.String }, result: Schema.String } } })
export const work = Actor.implement(Work)({
  methods: {
    go: Method.implement(Work.methods.go)({
      calls: { g: Call.one(Gate) },
      on: {
        start: ({ argument, request }) => [request.g({ tag: argument.tag })],
        response: { g: ({ response, succeed, interrupt, caller }) => [Exit.isSuccess(response) ? succeed(response.value) : interrupt(caller)] }
      }
    })
  }
})
