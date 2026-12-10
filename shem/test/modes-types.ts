// Modes, at compile time: `uses` takes Schemas and is checked against what the ancestors provide; `mode.state` is
// typed by the current mode; `next` offers only modes that can end as keys, and as targets only modes whose argument
// takes what is passed (research/shem-modes-semantics.md).
import { Schema } from "effect"
import { Actor, Call, Fn, Mode } from "../src/shem/index.js"

const Lines = Schema.Array(Schema.String)
const A = Actor.define("modes-types.a", { methods: { go: {} } })
const B = Actor.define("modes-types.b", { methods: { status: { result: Schema.String } } })
const Step = Fn.define("modes-types.step", { argument: { n: Schema.Number }, result: Schema.String })
const Decision = Schema.TaggedUnion({ answer: { text: Schema.String }, tool: { tool: Schema.String }, none: {} })
const thinking = Mode.make({ argument: Schema.Number, result: Decision, on: { start: () => [] } })
const awaiting = Mode.make({ argument: Schema.Struct({ tool: Schema.String }), on: { start: () => [] } })
const showing = Mode.make({ argument: Schema.Struct({ text: Schema.String }), on: { start: () => [] } })
const base = { state: Schema.Struct({ lines: Lines }), on: { start: () => ({ state: { lines: [] } }) } } as const
const go = { go: () => [] }

// uses: a Schema, checked against what the actor provides
export const usesOk = () => Actor.implement(A)({ ...base, provides: ({ state }) => ({ lines: state.lines }),
  modes: { m: Mode.make({ uses: { lines: Lines }, on: { start: ({ provided }) => { const n: number = provided.lines.length; void n; return [] } } }) },
  methods: go })
// @ts-expect-error the actor provides nothing the mode uses
export const usesMissing = () => Actor.implement(A)({ ...base, modes: { m: Mode.make({ uses: { lines: Lines }, on: { start: () => [] } }) }, methods: go })
export const usesWrong = () => Actor.implement(A)({ ...base,
  // @ts-expect-error the actor provides lines as strings, the mode uses a number
  provides: ({ state }) => ({ lines: state.lines }),
  modes: { m: Mode.make({ uses: { lines: Schema.Number }, on: { start: () => [] } }) }, methods: go })

// mode.state: typed by the current mode
export const stateOk = () => Actor.implement(B)({ ...base,
  modes: { idle: Schema.Void, holding: Schema.Struct({ n: Schema.Number }), counting: Mode.make({ state: Schema.Struct({ count: Schema.Number }), on: { start: () => ({ state: { count: 0 } }) } }), stepping: Step },
  methods: { status: ({ mode, succeed }) => {
    if (mode?.mode === "holding") return [succeed(String(mode.state.n))]
    if (mode?.mode === "counting") return [succeed(String(mode.state.count))]
    // @ts-expect-error a mode that is a call shows no state
    if (mode?.mode === "stepping") return [succeed(String(mode.state))]
    // @ts-expect-error holding's state has no count
    if (mode?.mode === "holding") return [succeed(String(mode.state.count))]
    return [succeed("")]
  } } })

// next: by tag, or by name
export const nextOk = () => Actor.implement(A)({ ...base, modes: { idle: Schema.Void, thinking, awaiting, showing },
  next: { thinking: { answer: "showing", tool: "awaiting", none: "idle" }, awaiting: "idle", showing: "idle" }, methods: go })
// a mode that takes nothing takes any result (entered with nothing)
export const nextToNothing = () => Actor.implement(A)({ ...base, modes: { idle: Schema.Void, thinking }, next: { thinking: "idle" }, methods: go })
export const nextWrongFields = () => Actor.implement(A)({ ...base, modes: { idle: Schema.Void, thinking, awaiting, showing },
  // @ts-expect-error an answer carries text, which awaiting's argument does not take
  next: { thinking: { answer: "awaiting" } }, methods: go })
export const nextWholeResult = () => Actor.implement(A)({ ...base, modes: { idle: Schema.Void, thinking, awaiting },
  // @ts-expect-error the whole result (a Decision) is not awaiting's argument
  next: { thinking: "awaiting" }, methods: go })
export const nextNoTag = () => Actor.implement(A)({ ...base, modes: { idle: Schema.Void, thinking },
  // @ts-expect-error Decision has no tag "maybe"
  next: { thinking: { maybe: "idle" } }, methods: go })
export const nextSchemaMode = () => Actor.implement(A)({ ...base, modes: { idle: Schema.Void, thinking },
  // @ts-expect-error idle is a Schema mode: it never ends
  next: { idle: "thinking" }, methods: go })
export const nextNoMode = () => Actor.implement(A)({ ...base, modes: { idle: Schema.Void, thinking },
  // @ts-expect-error elsewhere is not a mode
  next: { thinking: "elsewhere" }, methods: go })
// @ts-expect-error a machine without modes has no next
export const nextNoModes = () => Actor.implement(A)({ ...base, next: { a: "b" }, methods: go })
// next inside a mode, for its own modes
export const nextNested = () => Mode.make({ modes: { idle: Schema.Void, thinking }, next: { thinking: "idle" }, on: { start: () => [] } })
// a call mode: next by its function's result
export const nextCall = () => Actor.implement(A)({ ...base, modes: { idle: Schema.Void, stepping: Step, showing },
  next: { stepping: "idle" }, calls: { s: Call.one(Step) }, methods: go })

// next refused when built: of the five configs test/modes.ts gives the run-time refusal, the two not checked above
// (no modes, a target that is no mode and a Schema mode are), each refused by the types first
const NoOpT = Actor.define("modes.noop.t", { methods: { go: {} } })
const noopT = { methods: { go: ({ succeed }: { succeed: () => never }) => [succeed()] } }
const twoModes = { a: Schema.Void, b: Mode.make({ on: { start: () => [] } }) }
// @ts-expect-error next.c is not a mode
export const nextNotMode = () => Actor.implement(NoOpT)({ ...noopT, modes: twoModes, next: { c: "a" } })
// @ts-expect-error next.b.x moves to c, which is not a mode
export const nextTagToNoMode = () => Actor.implement(NoOpT)({ ...noopT, modes: twoModes, next: { b: { x: "c" } } })
