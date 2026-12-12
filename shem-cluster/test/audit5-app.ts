/**
 * The fifth audit's application, shared by its stalled-caller test (`audit5-stall.ts`) and its caller process
 * (`audit5-caller.ts`): an actor whose method sleeps (`Timer.Sleep`) and answers "done", logging in this process when
 * its sleep ends (`log.finished`, by the call's tag, each time its handler runs), so the test sees whether the
 * invocation ran to its end.
 */
import { Exit, Schema } from "effect"
import { Actor, Call, Method, Timer } from "shem"

/** The invocations of `a5work.go` that ran to their end in this process, by their `tag` (empty if none did). */
export const log = { finished: [] as Array<string> }

export const Work = Actor.define("a5work", { methods: { go: { argument: { tag: Schema.String, millis: Schema.Number }, result: Schema.String } } })
export const work = Actor.implement(Work)({
  methods: {
    go: Method.implement(Work.methods.go)({
      state: Schema.Struct({ tag: Schema.String }),
      calls: { t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: { tag: argument.tag }, do: [request.t({ millis: argument.millis })] }),
        response: {
          t: ({ response, state, succeed, interrupt, caller }) => {
            if (!Exit.isSuccess(response)) return [interrupt(caller)]
            log.finished.push(state.tag)
            return [succeed("done")]
          }
        }
      }
    })
  }
})
