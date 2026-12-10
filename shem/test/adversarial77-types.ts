// Adversarial compile-time checks, pass 77: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. Each `@ts-expect-error` names a wrong program that once
// compiled; each line marked "a correct program" must keep compiling.
import { Schema } from "effect"
import { Actor, Fn, Call, Method, Mode } from "../src/shem/index.js"

// 1. `Call.one` and `Call.many` took any node (a mode, an invocation node, or a bare Schema, which is a mode), yet
//    only a request in them can ever start: `call` takes only request slots, `enter` only `Child.modes` slots, and
//    `startWith` only linked ones. A mode or an invocation node held there never ran, and its `done`/`yielded`
//    handlers were dead. Now they take a request only, as `Call.linked` does (and refuse the others when built).
const Host77 = Actor.define("host77", { methods: { go: { argument: { q: Schema.String }, result: Schema.Number }, poke: { result: Schema.Number } } })
const Price77 = Fn.define("price77", { argument: { item: Schema.String }, result: Schema.Number })
export const deadSlots77 = () => [
  // @ts-expect-error an invocation node in a `Call.many` is never started (no `call` takes it): it serves no caller
  Call.many(Method.implement(Host77.methods.go)({ on: { start: ({ succeed }) => [succeed(1)] } })),
  // @ts-expect-error a mode in a `Call.one` is never started (no `call` or `enter` takes it)
  Call.one(Mode.make({ result: Schema.Number, on: { start: ({ succeed }) => [succeed(2)] } })),
  // @ts-expect-error a Schema (a mode that holds data) belongs in `Child.modes`: in a `Call.one` it never starts
  Call.one(Schema.String),
  // @ts-expect-error nor in a `Call.many`
  Call.many(Schema.Number)
]
// (a correct program: a function, a method, a creation and a request node are requests, in `one` and `many` alike;
// a mode or a Schema still goes in `Child.modes`, and invocation children in `methods`)
export const requestSlots77 = () =>
  Actor.implement(Host77)({
    calls: { f: Call.one(Price77), fs: Call.many(Price77), m: Call.many(Host77.methods.poke), mk: Call.one(Actor.create(Host77)), r: Call.one(Call.handled(Price77, { on: { start: () => [] } })) },
  modes: { idle: Schema.Null, busy: Mode.make({ result: Schema.Number }) },
    methods: {
      go: Method.implement(Host77.methods.go)({ on: { start: ({ succeed }) => [succeed(0)] } }),
      poke: ({ succeed, request }) => [succeed(0), request.f({ item: "tea" }), request.fs({ item: "tea" }, { key: "k" })]
    }
  })

// 2. An actor's own `on.stopping` and `on.received` never run (the engine never removes the actor's root, and
//    nothing reaches it as an element: a one-turn method's invocation is at [method, handle]). The actor's `on`
//    table no longer offers them; a child's still does.
const Svc77 = Actor.define("svc77", { methods: { ping: { result: Schema.Number } } })
export const rootStopping77 = (log: Array<string>) =>
  Actor.implement(Svc77)({
    methods: { ping: ({ succeed }) => [succeed(1)] },
    on: {
      start: () => { log.push("started"); return [] },
      // @ts-expect-error the actor itself is never removed: its stopping handler never runs
      stop: () => { log.push("stopped"); return [] }
    }
  })
export const rootReceived77 = (log: Array<string>) =>
  Actor.implement(Svc77)({
    methods: { ping: ({ succeed }) => [succeed(1)] },
    on: {
      // @ts-expect-error the actor itself has no invocation of its own: nothing is ever received there
      received: () => { log.push("received"); return [] }
    }
  })
// (a correct program: an invocation child's `stopping` and `received`, and the actor's other handlers, are kept)
const Chat77 = Actor.define("chat77", { methods: { talk: { receives: Schema.String, yields: Schema.String, result: Schema.Number } } })
export const childStopping77 = () =>
  Actor.implement(Chat77)({
    methods: {
      talk: Method.implement(Chat77.methods.talk)({
        on: {
          received: ({ element, emit }) => [emit(element)],
          stop: ({ emit }) => [emit("bye")]
        }
      })
    },
    on: { start: () => [], ended: { talk: () => [] } }
  })
