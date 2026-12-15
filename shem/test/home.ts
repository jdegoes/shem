// The examples on the Shem website's home page (code/shem-website/src/pages/index.astro). The page reads each
// `#region` of this file verbatim (dedented, with nested region markers and `@ts-expect-error` lines left out), so
// every snippet on it compiles and runs here: a conversation actor and a price function tested in memory, the conversation's state
// surviving a restart on SQLite, an order whose charge is cut off by a crash and runs again with the same key, a
// cron actor triggering a function, a function as an endpoint, a toolkit and an agent's tools, and the compile error
// a missing implementation gives, and the typed calls between actors and functions.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Harness, Http, Idempotency, Invocation, Method, Model, ShemProvider, Timer } from "../src/shem/index.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
process.chdir(tempDir(join(tmpdir(), "shem-home-")))   // the samples write "shem.db" where they run

// #region conversation
// an actor: one per conversation, its state saved after every turn
export const Conversation = Actor.define("conversation", {
  make: { thread: Schema.String },
  methods: {
    say: { argument: { text: Schema.String } },
    history: { result: Schema.Array(Schema.String) }
  }
})

export const conversation = Actor.implement(Conversation)({
  state: Schema.Array(Schema.String),
  on: { start: () => ({ state: [] }) },
  methods: {
    say: ({ state, argument }) =>
      ({ state: [...state, argument.text] }),
    history: ({ state, succeed }) => [succeed(state)]
  }
})
// #endregion conversation

// #region price
// a function: stateless, typed by its Schemas
export const Price = Fn.define("price", {
  argument: { item: Schema.String },
  result: Schema.Number
})

export const price = Fn.implement(Price)(({ item }) =>
  Effect.succeed(item === "tea" ? 3 : 5))
// #endregion price

// #region test
// #region memory
// in memory: no database, no server, no cluster
const app = ShemProvider.host(conversation).pipe(
  Layer.provideMerge(price),
  Layer.provideMerge(ShemProvider.memory))
// #endregion memory

const test = Effect.gen(function* () {
  const chat = Actor.client(Conversation)({ thread: "c1" })
  yield* chat.say({ text: "hi" })
  assert.deepEqual(yield* chat.history(), ["hi"])
  assert.equal(yield* Fn.client(Price)({ item: "tea" }), 3)
})

await Effect.runPromise(test.pipe(Effect.provide(app)))
// #endregion test
ok("H1 the hero's test: a conversation and a price, in memory")

// The hero's provider switcher: the SQLite lines (the other providers' are their packages' `host`).
// #region sqlite
const onSqlite = ShemProvider.host(conversation).pipe(
  Layer.provideMerge(price),
  Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(ShemProvider.sqliteStore("shem.db")))
// #endregion sqlite
await Effect.runPromise(test.pipe(Effect.provide(onSqlite)))
ok("H2 the same test on SQLite")

// #region restart
const durable = ShemProvider.host(conversation).pipe(
  Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(ShemProvider.sqliteStore("chats.db")))

const c42 = Actor.client(Conversation)({ thread: "c42" })

// one process adds a message to conversation c42, then stops
await Effect.runPromise(
  c42.say({ text: "hello" }).pipe(Effect.provide(durable)))

// the next process finds the same conversation, message and all
const history = await Effect.runPromise(
  c42.history().pipe(Effect.provide(durable)))   // ["hello"]
// #endregion restart
assert.deepEqual(history, ["hello"])
ok("H3 an actor's state survives a restart")

// A payment API that keeps each charge under its idempotency key. The first run of `charge` charges, then the
// process "dies" (the call never answers); the run again after the restart sends the same key, and the API drops it.
const charged = new Map<string, string>()
let runs = 0
const keys: Array<string | undefined> = []
const payments = {
  charge: (cents: number, options: { idempotencyKey: string | undefined }) => Effect.gen(function* () {
    runs++
    keys.push(options.idempotencyKey)
    const key = options.idempotencyKey ?? `none-${runs}`
    const first = !charged.has(key)
    if (first) charged.set(key, `ch_${charged.size + 1}: ${cents} cents`)
    if (runs === 1) return yield* Effect.never   // the crash: charged, never answered
    return charged.get(key)!
  })
}

// #region charge
const Charge = Fn.define("charge", {
  argument: { cents: Schema.Number },
  result: Schema.String
})

// a run cut short runs again with the same key:
// pass it on, so the payment API drops the repeat
const charge = Fn.implement(Charge)(({ cents }) =>
  Effect.gen(function* () {
    const idempotencyKey =
      yield* Effect.service(Idempotency.IdempotencyKey)
    return yield* payments.charge(cents, { idempotencyKey })
  }))
// #endregion charge

// #region order
// a long-running flow is an actor with a run method
const Order = Actor.define("order", {
  make: { id: Schema.String },
  methods: { run: { argument: { cents: Schema.Number }, result: Schema.String } }
})

const order = Actor.implement(Order)({
  methods: {
    run: Method.implement(Order.methods.run)({
      calls: { charge: Call.one(Charge) },
      on: {
        start: ({ argument, request }) =>
          [request.charge({ cents: argument.cents })],
        response: {
          charge: ({ response, succeed }) => [succeed(
            Exit.isSuccess(response) ? `paid: ${response.value}` : "failed")]
        }
      }
    })
  }
})
// #endregion order

const shop = ShemProvider.host(order).pipe(
  Layer.provideMerge(charge),
  Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(ShemProvider.sqliteStore("orders.db")))
const Receipt = Schema.fromJsonString(Invocation.receiptSchema(Order.methods.run))
// process 1: start the order, and die while its charge runs
const receipt = await Effect.runPromise(Effect.gen(function* () {
  const r = yield* Actor.client(Order)({ id: "o-7" }).run.submit({ cents: 500 })
  for (let i = 0; i < 200 && runs === 0; i++) yield* Effect.sleep(2)
  return Schema.encodeSync(Receipt)(r)
}).pipe(Effect.provide(shop)))
assert.equal(runs, 1)
// process 2: the same store; the order resumes, and charge runs again
const answer = await Effect.runPromise(Effect.gen(function* () {
  const call = yield* Invocation.attach(Order)(Schema.decodeSync(Receipt)(receipt))
  return yield* call
}).pipe(Effect.provide(shop)))
assert.equal(runs, 2)
assert.equal(keys[0], keys[1])
assert.notEqual(keys[0], undefined)
assert.equal(charged.size, 1)
assert.equal(answer, "paid: ch_1: 500 cents")
ok("H4 a charge cut off by a crash runs again with the same key; the card is charged once")

// #region cron
const Report = Fn.define("report", { argument: { day: Schema.Number } })

// a scheduled job: an actor that waits on a durable timer, then triggers a function
const Nightly = Actor.define("nightly", {
  make: { every: Schema.Number },
  methods: { days: { result: Schema.Number } }
})

const nightly = Actor.implement(Nightly)({
  state: Schema.Number,
  calls: { wait: Call.one(Timer.Sleep), report: Call.one(Report) },
  on: {
    start: ({ argument, request }) =>
      ({ state: 0, do: [request.wait({ millis: argument.every })] }),
    response: {
      wait: ({ state, argument, request, trigger }) => ({
        state: state + 1,
        do: [trigger.report({ day: state + 1 }), request.wait({ millis: argument.every })]
      })
    }
  },
  methods: { days: ({ state, succeed }) => [succeed(state)] }
})
// #endregion cron

const reported: Array<number> = []
const report = Fn.implement(Report)(({ day }) => Effect.sync(() => { reported.push(day) }))
await Effect.runPromise(Effect.gen(function* () {
  assert.equal(yield* Actor.client(Nightly)({ every: 20 }).days(), 0)
  for (let i = 0; i < 200 && reported.length < 2; i++) yield* Effect.sleep(5)
}).pipe(Effect.provide(ShemProvider.host(nightly).pipe(Layer.provide(report), Layer.provideMerge(ShemProvider.memory)))))
assert.deepEqual(reported.slice(0, 2), [1, 2])
ok("H5 a cron actor triggers its function on every tick")

const functions = Effect.gen(function* () {
  // #region functions
  const api = yield* Http.handler(Price)            // POST /fn/price
  const toolkit = Fn.toolkit(Price)                 // a tool, for Effect AI
  const agent = Harness.loop({ tools: [Price] })    // an agent: an actor
  // #endregion functions
  const response = yield* Effect.promise(() => api(new Request("http://shem.test/fn/price", {
    method: "POST", body: JSON.stringify({ item: "tea" }) })))
  assert.equal(response.status, 200)
  assert.equal(yield* Effect.promise(() => response.json()), 3)
  assert.equal(toolkit.toolkit !== undefined, true)
  assert.equal(typeof agent, "object")
})
await Effect.runPromise(functions.pipe(Effect.provide(app)))
ok("H6 one function: an endpoint, an Effect AI tool and an agent's tool")

// The compile error on the page (never run).
export const missing = () => {
  const program = Actor.client(Order)({ id: "o-8" }).run({ cents: 500 })
  // #region missing
  const env = ShemProvider.host(order).pipe(
    Layer.provideMerge(ShemProvider.memory))

  // @ts-expect-error FnAvailable<"charge", ...> is not assignable to never: charge is not provided
  Effect.runPromise(program.pipe(Effect.provide(env)))
  // #endregion missing
}
ok("H7 a missing implementation does not compile")

// The typed calls (the section after the functions): the page shows the client call sites (region "calls") and a
// function calling a function; the actor-side calls (an actor calling a function, and an actor by its id, inside
// its turn) are kept and run here, for the docs, but are not on the home page.
const Reply = Fn.define("reply", { argument: { text: Schema.String }, result: Schema.String })
const reply = Fn.implement(Reply)(({ text }) => Effect.succeed(`you said: ${text}`))
const Quote = Fn.define("quote", { argument: { items: Schema.Array(Schema.String) }, result: Schema.Number })
const Assistant = Actor.define("assistant", {
  methods: {
    ask: { argument: { text: Schema.String }, result: Schema.String },
    post: { argument: { thread: Schema.String, text: Schema.String } }
  }
})

// #region call-function
// an actor calls a function, typed both ways
const ask = Method.implement(Assistant.methods.ask)({
  calls: { reply: Call.one(Reply) },
  on: {
    start: ({ argument, request }) =>
      [request.reply({ text: argument.text })],
    response: {
      reply: ({ response, succeed }) => [succeed(
        Exit.isSuccess(response) ? response.value : "no reply")]
    }
  }
})
// #endregion call-function

// #region call-actor
// an actor calls an actor by its id,
// which its make arguments give
const post = Method.implement(Assistant.methods.post)({
  calls: { say: Call.one(Conversation.methods.say) },
  on: {
    start: ({ argument, request }) => [request.say(
      { text: argument.text },
      Actor.idFor(Conversation)({ thread: argument.thread }))],
    response: { say: ({ succeed }) => [succeed()] }
  }
})
// #endregion call-actor

// #region call-function-function
// a function calls a function
const quote = Fn.implement(Quote)(({ items }) =>
  Effect.forEach(items, (item) => Fn.client(Price)({ item })).pipe(
    Effect.map((prices) => prices.reduce((a, b) => a + b, 0))))
// #endregion call-function-function

const assistant = Actor.implement(Assistant)({ methods: { ask, post } })
const system = ShemProvider.host(assistant, conversation).pipe(
  Layer.provideMerge(Layer.merge(reply, quote.pipe(Layer.provideMerge(price)))),
  Layer.provideMerge(ShemProvider.memory))
await Effect.runPromise(Effect.gen(function* () {
  const bot = Actor.client(Assistant)()
  const answer: string = yield* bot.ask({ text: "hi" })
  assert.equal(answer, "you said: hi")
  yield* bot.post({ thread: "c9", text: "hello" })
  // #region calls
  // an actor, by identity: the same thread is the same actor, anywhere
  const chat = Actor.client(Conversation)({ thread: "c9" })
  yield* chat.say({ text: "again" })
  const history = yield* chat.history()        // string[]

  // a new actor, with a fresh id
  const fresh = yield* Actor.create(Conversation)({ thread: "c9" })

  // a function, by name
  const total = yield* Fn.client(Quote)({ items: ["tea", "cake"] })   // number
  // #endregion calls
  assert.deepEqual(history, ["hello", "again"])
  assert.equal(total, 8)
  assert.deepEqual(Actor.idOf(chat), Actor.idFor(Conversation)({ thread: "c9" }))
  assert.notDeepEqual(Actor.idOf(fresh), Actor.idOf(chat))
  assert.deepEqual(yield* fresh.history(), [])
}).pipe(Effect.provide(system)))
ok("H8 typed calls: an actor calls a function and an actor by id, a function calls a function")
ok("H9 identities: make arguments give one actor, Actor.create a fresh one")

// The agent tab: an agent is an actor (Harness.loop); its tools are functions. The model is scripted here; in an app it
// is any Effect AI provider's LanguageModel (Model.languageModel).
const scripted = Model.scripted((a) =>
  a.messages.some((m) => m.role === "tool")
    ? { text: "Tea costs 3." }
    : { text: "", calls: [{ id: "c1", name: "price", params: { item: "tea" } }] })
await Effect.runPromise(Effect.gen(function* () {
  // #region agent
  // an agent is an actor: one per conversation, with functions as its tools
  const support = yield* Actor.create(Harness.Harness)({
    instructions: "You answer questions about prices.", workspace: null })

  const reply = yield* Ch.runDrain(
    support.prompt({ text: "What does tea cost?" }))   // the model calls price
  // #endregion agent
  assert.deepEqual([reply.text, reply.steps], ["Tea costs 3.", 2])
}).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: [Price] })).pipe(
  Layer.provide(scripted), Layer.provideMerge(price), Layer.provideMerge(ShemProvider.memory)))))
ok("H10 an agent answers with a tool call: an actor, with a function as its tool")
