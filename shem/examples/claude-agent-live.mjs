// A live check of `ClaudeAgent` against the real Claude Agent SDK (not part
// of `npm test`: it needs the SDK and a Claude login, and spends tokens):
//
//   npm run test:live
//
// It runs a prompt, a second prompt that resumes the SDK session, and a
// structured result with refined fields. Checked with SDK 0.3.334
// (2026-12-02): "ok", "heliotrope", {"word":"heliotrope","letters":10}.
// Then a Shem function tool, listed to the SDK over Shem's in-process MCP
// server and called by the harness (decision 391; not yet checked live):
// the reply should name the word the tool answers, "marigold".
import { query } from "@anthropic-ai/claude-agent-sdk"
import { Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Fn, Harness, ShemProvider } from "../dist/src/shem/index.js"

const Secret = Fn.define("secret", { description: "The secret word", result: Schema.String })
const secret = Fn.implement(Secret)(() => Effect.succeed("marigold"))
// (the turn limit is the harness's maxSteps, as Harness.loop's: maxTurns is set by each run)
const env = ShemProvider.host(ClaudeAgent.harness({ tools: [Secret], maxSteps: 3 })).pipe(
  Layer.provide(ClaudeAgent.run),
  Layer.provide(Layer.mergeAll(ClaudeAgent.layer(query, { allowedTools: [] }), ClaudeAgent.memorySessions, secret)),
  Layer.provideMerge(ShemProvider.memory))

const program = Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Answer in as few words as possible.", workspace: null })
  const r1 = yield* Ch.runForEach(h.prompt({ text: "Remember the word: heliotrope. Reply with just: ok" }), (e) => Effect.log(e.type))
  console.log("reply 1:", r1.text)
  const r2 = yield* Ch.runDrain(h.prompt({ text: "Which word did I ask you to remember? Reply with just the word." }))
  console.log("reply 2 (resumed):", r2.text)
  const Answer = Schema.Struct({ word: Schema.NonEmptyString, letters: Schema.Int })
  const { data } = yield* Harness.structured(h, Answer)("Give that word and its number of letters.")
  console.log("structured:", JSON.stringify(data))
  const r3 = yield* Ch.runForEach(h.prompt({ text: "Call the secret tool and reply with just the word it gives." }), (e) => Effect.log(e.type === "text" ? e.type : `${e.type} ${e.name}`))
  console.log("tool:", r3.text)
})
Effect.runPromise(program.pipe(Effect.provide(env))).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
