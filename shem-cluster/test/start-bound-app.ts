/**
 * The first-call bound's application (`start-bound.ts` and its runner, `start-bound-runner.ts`): an actor, keyed by
 * argument, whose method `go` logs its tag in the process that runs it (`log.ran`) and answers it, so a test sees whether
 * an invocation ever ran here; its method `hang` starts and never answers (the mid-call bound's check, `mid-call-bound.ts`).
 */
import { Schema } from "effect"
import { Actor, Method } from "shem"

/** The tags of `sbrun.go`'s invocations that ran in this process. */
export const log = { ran: [] as Array<string> }

export const Run = Actor.define("sbrun", { make: { k: Schema.String }, methods: { go: { argument: { tag: Schema.String }, result: Schema.String }, hang: { argument: {}, result: Schema.String } } })
export const run = Actor.implement(Run)({
  methods: {
    go: Method.implement(Run.methods.go)({
      on: { start: ({ argument, succeed }) => { log.ran.push(argument.tag); return [succeed(argument.tag)] } }
    }),
    hang: Method.implement(Run.methods.hang)({ on: { start: () => [] } })
  }
})
