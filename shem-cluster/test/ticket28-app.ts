/**
 * Ticket 28's application, shared by the runner processes (`ticket27-runner.ts`) and its test (`ticket28.ts`): a
 * function that receives words, slowly, logging each one it takes, and answers its run and every word it got; and an
 * actor whose method sends it words, then ".", and answers what the function answered.
 */
import { randomUUID } from "node:crypto"
import { Cause, Effect, Exit, Schema } from "effect"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"
import { Actor, Call, Fn, Method } from "shem"

/** How far apart (ms) the function takes the words it is sent. */
export const TAKE = 400
/** `<runner>:<run>|<word>,<word>,...`: the words this run got, until "."; each one it takes is logged
 *  (`t28got <runner>:<run> <word>`) as it takes it. It emits nothing. */
export const Recv = Fn.define("t28recv", { receives: Schema.String, emits: Schema.String, result: Schema.String })
export const recv = Fn.implement(Recv)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() => {
  const run = `${process.env.T27_NAME ?? "r0"}:${randomUUID().slice(0, 8)}`
  const got: Array<string> = []
  const take: Effect.Effect<never, unknown> = Effect.flatMap(Effect.orDie(input), (word) => word === "."
    ? Cause.done(`${run}|${got.join(",")}`)
    : Effect.andThen(Effect.sleep(TAKE), Effect.suspend(() => { got.push(word); console.log(`t28got ${run} ${word}`); return take })))
  return take
})) as never)
const words = {} as Fn.Token<ReadonlyArray<string>>
/** `send({ words })`: the words to `t28recv`, then "."; answers its result. */
export const Sender = Actor.define("t28sender", { make: { k: Schema.String }, methods: { send: { argument: { words: Schema.Array(Schema.String) }, result: Schema.String } } })
export const sender = Actor.implement(Sender)({
  methods: {
    send: Method.implement(Sender.methods.send)({
      state: Schema.Struct({ words: Schema.Array(Schema.String) }),
      provides: ({ state }) => ({ words: state.words }),
      calls: {
        r: Call.one(Call.handled(Recv, {
          uses: { words },
          on: {
            start: ({ provided, callee, send }) => [...provided.words.map((w) => send(callee, w)), send(callee, ".")],
            received: () => []
          }
        }))
      },
      on: {
        start: ({ argument, request }) => ({ state: { words: argument.words }, do: [request.r()] }),
        response: { r: ({ response, succeed, interrupt, caller }) => [Exit.isSuccess(response) ? succeed(response.value) : interrupt(caller)] }
      }
    })
  }
})
