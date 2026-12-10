// Adversarial compile-time checks, pass 3: type-safety holes an adversarial
// read found (decision 185). Each expected error below names a wrong
// program that once compiled; each line marked "rejects a correct program"
// once failed to compile. Type-only: every check is inside a function never
// called.
import { Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Call, Method, Mode } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"

const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number })

// 1. In a one-turn method, `caller` is typed `never` (Ctx's `caller: never`
//    for the actor root, intersected with the method's `Incoming<Sg>`), so
//    the "For" operations on it are unchecked: a string result for a Number
//    method, an element for a method that emits nothing. At runtime the
//    output does not encode: a defect, and the call ends interrupted.
const Counter1 = Actor.define("counter1", { methods: { next: { result: Schema.Number }, tick: {} } })
export const turnCallerIsNever = () => Actor.implement(Counter1)({
  methods: {
    // @ts-expect-error next's result is a number, not a string
    next: ({ caller, succeedFor }) => [succeedFor(caller, "not a number")],
    // @ts-expect-error tick emits nothing
    tick: ({ caller, emitFor }) => [emitFor(caller, "an element")]
  }
})
// ... and the documented `caller` cannot be read (rejects a correct program)
export const turnCallerId = () => Actor.implement(Counter1)({
  methods: {
    next: ({ caller, succeed }) => [succeed(caller.id.length)],
    tick: () => []
  }
})

// 2. `emit()` with no element compiles wherever nothing is yielded (a
//    method without `emits`, a request with no `emit` Schema): Optional<never>
//    is [], not uncallable. At runtime: "Expected never", a defect, and the
//    call ends interrupted.
const Shop2 = Actor.define("shop2", { methods: { buy: { result: Schema.Number } } })
export const emitNothing = () => [
  Actor.implement(Shop2)({
    // @ts-expect-error buy emits nothing: a one-turn handler cannot emit
    methods: { buy: ({ emit, succeed }) => [emit(), succeed(1)] }
  }),
  // @ts-expect-error ... nor can its invocation child
  Method.implement(Shop2.methods.buy)({ on: { start: ({ emit, succeed }) => [emit(), succeed(1)] } }),
  // @ts-expect-error ... nor a request that declares no emit Schema
  Call.handled(Price, { on: { start: ({ emit }) => [emit()] } })
]

// 3. A child named like a method handled by an invocation child: the types
//    keep them apart (MethodSlots keys the method as "method:watch"), but at
//    runtime `implement` puts the method's slot in `children.watch`, over the
//    child. `call("watch", { item })` is typed as a call to `price` and
//    crashes the turn ("Cannot read properties of undefined (reading 'actor')").
const Watcher = Actor.define("watcher", { methods: { watch: { result: Schema.Number }, go: { result: Schema.Number } } })
export const childShadowedByMethod = () =>
  // @ts-expect-error the child "watch" collides with the method watch's invocation slot
  Actor.implement(Watcher)({ calls: { watch: Call.one(Price) },
    on: { response: { watch: () => [] } },
    methods: {
      go: ({ request, succeed }) => [request.watch({ item: "tea" }), succeed(0)],
      watch: Method.implement(Watcher.methods.watch)({ on: { start: ({ succeed }) => [succeed(42)] } })
    }
  })

// 4. Pass 2's fix for `request(id)` with an untyped id took away an actor's
//    own methods: `self` is `ActorId<string>`, so an actor cannot send itself
//    a message. It works at runtime (the state below becomes 5), and a
//    created actor has no other id for itself (rejects a correct program).
const Self4 = Actor.define("self4", { make: { n: Schema.Number }, methods: { kick: {}, add: { argument: { by: Schema.Number } } } })
export const selfSend = () => Actor.implement(Self4)({
  state: Schema.Number, calls: { selfAdd: Call.one(Self4.methods.add) }, methods: {
    kick: ({ request, self, trigger }) => [trigger.selfAdd({ by: 5 }, self)],
    add: ({ state, argument }) => ({ state: state + argument.by })
  },
  on: { start: () => ({ state: 0 }) }
})

// 5. Pass 2 required `init` with a `state` Schema in the handler API only:
//    the foundation's `Core.callee` and `Core.caller` still accept a
//    state Schema without `init`, typed as the Schema, starting as null
//    ("Cannot read properties of null (reading 'n')").
const Next5 = Actor.define("next5", { methods: { next: { result: Schema.Number } } })
export const coreStateWithoutInit = () => [
  // @ts-expect-error a state Schema needs an init (the state would start as null, not { n: number })
  Core.callee(Next5.methods.next, { state: Schema.Struct({ n: Schema.Number }),
    decision: Schema.Number, decide: ({ state }) => state.n
  }),
  // @ts-expect-error ... likewise for a request
  Core.caller(Price, { state: Schema.Struct({ n: Schema.Number }),
    decision: Schema.Number, decide: ({ state }) => state.n
  })
]

// 6. A message client given a message whose method is not known statically
//    (a union of messages) answers a Channel whenever any method streams:
//    `Call` is not distributive. For `next` the runtime answers an Effect,
//    and running it as a Channel dies ("toTransform(...) is not a function").
const Ticker6 = Actor.define("ticker6", { methods: { next: { result: Schema.Number }, watch: { emits: Schema.Number } } })
export const unionMessage = (client: Actor.MessageClient<Actor.MessageOf<typeof Ticker6>>, message: Actor.MessageOf<typeof Ticker6>) =>
  // @ts-expect-error the call may be an Effect (next) or a Channel (watch): not certainly a Channel
  Ch.runCollect(client(message))

// 7. A mode with no argument cannot be entered without passing `undefined`
//    (its argument is `undefined`, and Optional<undefined> is [undefined]),
//    where every other void argument may be omitted (rejects a correct program).
const Machine7 = Actor.define("machine7", { methods: { go: {} } })
export const enterArgumentless = () => Actor.implement(Machine7)({
  modes: { idle: Mode.make({}), busy: Schema.Number },
  methods: { go: ({ enter }) => [enter("idle")] }
})
