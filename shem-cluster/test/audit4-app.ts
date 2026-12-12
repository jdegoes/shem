/**
 * The fourth audit's application, shared by its tests (`audit4*.ts`): functions whose runs log what they get and how
 * they end (`log`, in this process), and the actors that call them.
 *
 * - `a4recv` receives words until "." and answers `<run>|<count>|<first>|<last>`; it takes one every `pace.ms` ms.
 * - `a4once` emits its run's name, then waits for input for ever (its run logged when it starts and when interrupted).
 * - `a4burst` emits `pace.burst` elements as fast as it can, then ends.
 * - `a4sender.send({ n })` sends `a4recv` the words `w0` to `w<n-1>`, then ".", and answers its result.
 * - `a4hear.go()` calls `a4once`, logging what it hears (`log.heard`), and answers once the call ends.
 * - `a4cut.go()` calls `a4burst` and interrupts it on its first element.
 * - `a4slow.go()` answers "done" after `millis`.
 */
import { randomUUID } from "node:crypto"
import { Cause, Effect, Exit, Schema } from "effect"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"
import { Actor, Call, Fn, Method, Timer } from "shem"

/** What the runs did, in this process. */
export const log = {
  /** each run of `a4recv`: the words it took so far, and its end */
  recv: new Map<string, { got: Array<string>; end?: string }>(),
  /** runs of `a4once` begun, and those interrupted */
  started: [] as Array<string>,
  interrupted: [] as Array<string>,
  /** what `a4hear` heard: elements, then "interrupted", "end <result>" or "failed" */
  heard: [] as Array<string>
}
/** How fast `a4recv` takes its words (ms apart), and how many elements `a4burst` emits. */
export const pace = { ms: 0, burst: 200 }

export const Recv = Fn.define("a4recv", { receives: Schema.String, emits: Schema.String, result: Schema.String })
export const recv = Fn.implement(Recv)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() => {
  const run = `recv-${randomUUID().slice(0, 8)}`
  const entry: { got: Array<string>; end?: string } = { got: [] }
  log.recv.set(run, entry)
  const take: Effect.Effect<never, unknown> = Effect.flatMap(Effect.orDie(input), (word) => {
    if (word === ".") {
      entry.end = `${run}|${entry.got.length}|${entry.got[0] ?? ""}|${entry.got.at(-1) ?? ""}`
      return Cause.done(entry.end)
    }
    entry.got.push(word)
    return pace.ms > 0 ? Effect.andThen(Effect.sleep(pace.ms), take) : take
  })
  return take
})) as never)

export const Once = Fn.define("a4once", { receives: Schema.String, emits: Schema.String, result: Schema.String })
export const once = Fn.implement(Once)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() => {
  const run = `once-${randomUUID().slice(0, 8)}`
  log.started.push(run)
  let emitted = false
  return Effect.suspend(() => {
    if (!emitted) { emitted = true; return Effect.succeed(run) }
    return Effect.onInterrupt(Effect.flatMap(Effect.orDie(input), (w) => Cause.done(w)), () => Effect.sync(() => { log.interrupted.push(run) }))
  })
})) as never)

export const Burst = Fn.define("a4burst", { emits: Schema.Number, result: Schema.String })
export const burst = Fn.implement(Burst)(() => Ch.suspend(() => Ch.concat(Ch.fromIterable(Array.from({ length: pace.burst }, (_, i) => i)), Ch.succeed("done"))) as never)

const words = {} as Fn.Token<number>
export const Sender = Actor.define("a4sender", { make: { k: Schema.String }, methods: { send: { argument: { n: Schema.Number }, result: Schema.String } } })
export const sender = Actor.implement(Sender)({
  methods: {
    send: Method.implement(Sender.methods.send)({
      state: Schema.Struct({ n: Schema.Number }),
      provides: ({ state }) => ({ words: state.n }),
      calls: {
        r: Call.one(Call.handled(Recv, {
          uses: { words },
          on: {
            start: ({ provided, callee, send }) => [...Array.from({ length: provided.words }, (_, i) => send(callee, `w${i}`)), send(callee, ".")],
            received: () => []
          }
        }))
      },
      on: {
        start: ({ argument, request }) => ({ state: { n: argument.n }, do: [request.r()] }),
        response: { r: ({ response, succeed, interrupt, caller }) => [Exit.isSuccess(response) ? succeed(response.value) : interrupt(caller)] }
      }
    })
  }
})

export const Hear = Actor.define("a4hear", { make: { k: Schema.String }, methods: { go: { result: Schema.String } } })
export const hear = Actor.implement(Hear)({
  methods: {
    go: Method.implement(Hear.methods.go)({
      calls: { o: Call.one(Once) },
      on: {
        start: ({ request }) => [request.o()],
        emitted: { o: ({ element }) => { log.heard.push(element); return [] } },
        response: {
          o: ({ response, succeed }) => {
            log.heard.push(Exit.isSuccess(response) ? `end ${response.value}` : Exit.hasInterrupts(response) ? "interrupted" : "failed")
            return [succeed("done")]
          }
        }
      }
    })
  }
})

export const Cut = Actor.define("a4cut", { make: { k: Schema.String }, methods: { go: { result: Schema.String } } })
export const cut = Actor.implement(Cut)({
  methods: {
    go: Method.implement(Cut.methods.go)({
      calls: { b: Call.one(Burst) },
      on: {
        start: ({ request }) => [request.b()],
        emitted: { b: ({ calls, interrupt, succeed }) => calls.b === undefined ? [] : [interrupt(calls.b), succeed("cut")] },
        response: { b: ({ succeed }) => [succeed("ended")] }
      }
    })
  }
})

export const Slow = Actor.define("a4slow", { methods: { go: { argument: { millis: Schema.Number }, result: Schema.String } } })
export const slow = Actor.implement(Slow)({
  methods: {
    go: Method.implement(Slow.methods.go)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => [request.t({ millis: argument.millis })], response: { t: ({ succeed }) => [succeed("done")] } }
    })
  }
})
