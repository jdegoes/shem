/**
 * Adversarial checks, pass 122 (a type-safety review, under decision 297). A creation, `Actor.create(D)`, is a function
 * definition (the guide: "Shem's own functions (`Timer.Sleep`, a creation `Actor.create(D)`)"), and `Harness.native`
 * takes Shem functions as tools. Its types take a creation as a tool and ask for what it needs (`D` available), but
 * the options check of pass 109 took only objects as tools, and a creation is itself callable (a function value): the
 * harness was refused when built, "tools an array is not a list of tools" (T1: an operation refused at build that the
 * types accept). With the check fixed the tool runs: the model's call creates an actor and hears its id.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Harness, Model, ShemProvider, Timer } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

const C = Actor.define("adv122c", { methods: { next: { result: Schema.Number } } })
const c = Actor.implement(C)({ methods: { next: ({ succeed }) => [succeed(1)] } })

await check("ADV122-1 a native harness with a creation as a tool is built (it was refused: \"tools an array is not a list of tools\")", () => {
  Harness.native({ tools: [Actor.create(C)], workspaceTools: false })
  Harness.native({ tools: [Actor.create(C), Timer.Sleep] })
})

await check("ADV122-2 the creation tool runs: the model's call creates an actor of the type, and the model hears its id", () =>
  Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Make one.", workspace: null })
    const results: Array<unknown> = []
    const reply = yield* Ch.runForEach(h.prompt({ text: "make one" }),
      (e: Harness.Event) => Effect.sync(() => { if (e.type === "result") results.push(e) }))
    if (reply.text !== "done") throw new Error(`the reply was ${JSON.stringify(reply.text)}`)
    const r = results[0] as { readonly failed: boolean; readonly result: { readonly actor: string; readonly key: string } } | undefined
    if (!r || r.failed || r.result.actor !== "adv122c" || !r.result.key.startsWith("create:")) throw new Error(`the tool answered ${JSON.stringify(results)}`)
    // the actor it created is there: its id attaches and answers
    const made = yield* Actor.attach(C)({ actor: "adv122c", key: r.result.key })
    const n = yield* made.next()
    if (n !== 1) throw new Error(`the created actor answered ${n}`)
  }).pipe(Effect.provide(ShemProvider.host(Harness.native({ tools: [Actor.create(C)], workspaceTools: false })).pipe(
    Layer.provide(Model.scripted((a) => a.messages.some((m) => m.role === "tool")
      ? { text: "done" } : { text: "", calls: [{ id: "1", name: "create:adv122c", params: {} }] })),
    Layer.provideMerge(ShemProvider.host(c)), Layer.provideMerge(ShemProvider.memory)))))))

if (failed) process.exitCode = 1
