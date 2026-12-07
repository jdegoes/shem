// Adversarial compile-time checks, pass 77: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. Each `@ts-expect-error` names a wrong program that once
// compiled; each line marked "a correct program" must keep compiling.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

// 1. `Child.one` and `Child.many` took any node (a mode, an invocation node, or a bare Schema, which is a mode), yet
//    only a request in them can ever start: `call` takes only request slots, `enter` only `Child.modes` slots, and
//    `startWith` only linked ones. A mode or an invocation node held there never ran, and its `done`/`yielded`
//    handlers were dead. Now they take a request only, as `Child.linked` does (and refuse the others when built).
const Host77 = Actor.define("host77", { methods: { go: { argument: { q: Schema.String }, result: Schema.Number }, poke: { result: Schema.Number } } })
const Price77 = Fn.define("price77", { argument: { item: Schema.String }, result: Schema.Number })
export const deadSlots77 = () => [
  // @ts-expect-error an invocation node in a `Child.many` is never started (no `call` takes it): it serves no caller
  Child.many(Child.invocation(Host77.methods.go, { on: { start: ({ succeed }) => [succeed(1)] } })),
  // @ts-expect-error a mode in a `Child.one` is never started (no `call` or `enter` takes it)
  Child.one(Child.mode({ result: Schema.Number, on: { start: ({ succeed }) => [succeed(2)] } })),
  // @ts-expect-error a Schema (a mode that holds data) belongs in `Child.modes`: in a `Child.one` it never starts
  Child.one(Schema.String),
  // @ts-expect-error nor in a `Child.many`
  Child.many(Schema.Number)
]
// (a correct program: a function, a method, a creation and a request node are requests, in `one` and `many` alike;
// a mode or a Schema still goes in `Child.modes`, and invocation children in `methods`)
export const requestSlots77 = () =>
  Actor.implement(Host77)({
    children: {
      f: Child.one(Price77),
      fs: Child.many(Price77),
      m: Child.many(Host77.methods.poke),
      mk: Child.one(Actor.create(Host77)),
      r: Child.one(Child.request(Price77, { on: { start: () => [] } })),
      md: Child.modes({ idle: Schema.Null, busy: Child.mode({ result: Schema.Number }) })
    },
    methods: {
      go: Child.invocation(Host77.methods.go, { on: { start: ({ succeed }) => [succeed(0)] } }),
      poke: ({ succeed, call }) => [succeed(0), call("f", { item: "tea" }), call("fs", { item: "tea" }, { key: "k" })]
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
      stopping: () => { log.push("stopped"); return [] }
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
      talk: Child.invocation(Chat77.methods.talk, {
        on: {
          received: ({ input, emit }) => [emit(input.value)],
          stopping: ({ emit }) => [emit("bye")]
        }
      })
    },
    on: { start: () => [], served: { talk: () => [] } }
  })
