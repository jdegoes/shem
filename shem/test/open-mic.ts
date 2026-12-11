// The running example of the "Inside Shem" open-mic deck (code/shem-website/src/pages/open-mic): an assistant
// actor whose `ask` lasts many turns, thinking with a model function and searching with another. The deck reads
// each `#region` of this file verbatim, so every snippet on a slide compiles and runs here.
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Call, Fn, Harness, Method, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const Lines = Schema.Array(Schema.String)

// #region functions
const Reply = Schema.Union([
  Schema.TaggedStruct("answer", { text: Schema.String }),
  Schema.TaggedStruct("search", { query: Schema.String })])

const Think = Fn.define("think", {
  argument: { transcript: Lines },
  result: Reply })

const Search = Fn.define("search", {
  argument: { query: Schema.String },
  result: Schema.String })
// #endregion functions

// #region define
const Assistant = Actor.define("assistant", {
  methods: {
    ask: { argument: { text: Schema.String },
           result: Schema.String },
    asked: { result: Schema.Number } } })
// #endregion define

// #region ask
const ask = Method.implement(Assistant.methods.ask)({
  state: Lines,
  calls: { think: Call.one(Think), search: Call.one(Search) },
  on: {
    start: ({ argument, request }) => ({
      state: [argument.text],
      do: [request.think({ transcript: [argument.text] })] }),
    response: {
      think: ({ state, response, request, succeed }) => {
        if (!Exit.isSuccess(response))
          return [request.think({ transcript: state })]
        const reply = response.value
        return reply._tag === "answer"
          ? [succeed(reply.text)]
          : [request.search({ query: reply.query })]
      },
      search: ({ state, response, request }) => {
        const found = Exit.isSuccess(response)
          ? response.value : "nothing found"
        const next = [...state, found]
        return { state: next,
                 do: [request.think({ transcript: next })] }
      }
    }
  }
})
// #endregion ask

// #region implement
const assistant = Actor.implement(Assistant)({
  state: Schema.Number,
  on: {
    start: () => ({ state: 0 }),
    ended: { ask: ({ state }) => ({ state: state + 1 }) }
  },
  methods: {
    ask,
    asked: ({ state, succeed }) => [succeed(state)]
  }
})
// #endregion implement

// The same loop with modes: what the actor is, one at a time.
const Chat = Actor.define("chat", {
  methods: { say: { argument: { text: Schema.String } },
             last: { result: Schema.String } } })

// #region modes
const chat = Actor.implement(Chat)({
  state: Lines,
  modes: { idle: Schema.Void, thinking: Think, searching: Search },
  next: { thinking: { answer: "idle", search: "searching" } },
  on: {
    start: ({ enter }) => ({ state: [], do: [enter("idle")] }),
    response: {
      thinking: ({ state, response }) => Exit.isSuccess(response)
        && response.value._tag === "answer"
          ? { state: [...state, response.value.text] } : undefined,
      searching: ({ state, response, enter }) => {
        const next = [...state, Exit.isSuccess(response)
          ? response.value : "nothing found"]
        return { state: next,
                 do: [enter("thinking", { transcript: next })] }
      }
    }
  },
  methods: {
    say: ({ state, argument, enter }) => ({
      state: [...state, argument.text],
      do: [enter("thinking", { transcript: [...state, argument.text] })] }),
    last: ({ state, succeed }) => [succeed(state.at(-1) ?? "")]
  }
})
// #endregion modes

// #region implementations
const think = Fn.implement(Think)(({ transcript }) =>
  Effect.succeed(transcript.length > 1
    ? { _tag: "answer" as const, text: transcript.at(-1)! }
    : { _tag: "search" as const, query: transcript[0]! }))

const search = Fn.implement(Search)(({ query }) =>
  Effect.succeed(`Livorno has ${query.length} letters`))
// #endregion implementations

// #region host
const app = ShemProvider.host(assistant, chat).pipe(
  Layer.provide(Layer.merge(think, search)),
  Layer.provideMerge(ShemProvider.memory))
// #endregion host

// #region cli
export default Cli.app([Assistant, Chat], app)
// #endregion cli

// #region tools
const toolkit = Fn.toolkit(Think, Search)       // Effect AI

const agent = Harness.loop({ tools: [Search] }) // a Shem agent
// #endregion tools

// #region use
const askOnce = Effect.gen(function* () {
  const client = Actor.client(Assistant)()
  return yield* client.ask({ text: "Livorno" })
})
// #endregion use

const program = Effect.gen(function* () {
  const client = Actor.client(Assistant)()
  const answer = yield* askOnce
  assert.equal(answer, "Livorno has 7 letters")
  ok("OM1 ask thinks, searches, thinks again and answers")
  yield* Effect.sleep("50 millis")
  assert.equal(yield* client.asked(), 1)
  ok("OM2 the actor hears each ask end (ended.ask) and counts it")
  assert.equal(toolkit.toolkit !== undefined, true)
  assert.equal(typeof agent, "object")
  const c = Actor.client(Chat)()
  yield* c.say({ text: "Livorno" })
  yield* Effect.sleep("50 millis")
  assert.equal(yield* c.last(), "Livorno has 7 letters")
  ok("OM3 modes: thinking, searching, thinking again, then idle with the answer")
  ok("OM4 the same functions are an Effect AI toolkit and a Shem agent's tools")
})

await Effect.runPromise(program.pipe(Effect.provide(app)))
