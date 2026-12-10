/**
 * Adversarial checks, pass 119 (runtime). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits
 * non-zero. Public API only (decision 297).
 */
import { Effect, Schema, Exit } from "effect"
import { Actor, Fn, TestRuntime, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

// ---------------------------------------------------------------- ADV119-1 (T1, G6)
const A1 = Actor.define("adv119a", { methods: { go: { result: Schema.String } } })
const A2 = Actor.define("adv119a", { methods: { go: { result: Schema.Number } } })
const a2 = Actor.implement(A2)({ methods: { go: ({ succeed }) => [succeed(42)] } })

await check("ADV119-1 TestRuntime refuses a message client made before the other definition's implementation is registered", async () => {
  const rt = new TestRuntime()
  const id = Actor.idFor(A1)()
  const c = rt.messageClient(A1, id)
  rt.register(a2)
  let heard: string | undefined
  try {
    heard = await Effect.runPromise(Effect.map(c(Actor.messages(A1).go()), (label: string) => label))
  } catch (e) { if (!/different definition|not the registered/.test(String(e))) throw e }
  if (heard !== undefined) throw new Error(`messageClient answered ${JSON.stringify(heard)} (${typeof heard}), typed as a string`)
})

// ---------------------------------------------------------------- ADV119-2 (T1, G6)
// TestRuntime's `provide` of another definition of a function name an actor requests. The guide: "a different
// definition of the same name does not count, for actors as for functions"; a provider's `host` refuses it when the
// Layer is built (`sameFunction`, internal/launch.ts). TestRuntime kept only the name: F2's implementation, typed to
// take a string, ran on F1's number.
const F1 = Fn.define("adv119f", { argument: Schema.Number, result: Schema.String })
const F2 = Fn.define("adv119f", { argument: Schema.String, result: Schema.String })
const F3 = Fn.define("adv119f", { argument: Schema.Number, result: Schema.String })
const S = Actor.define("adv119s", { methods: { go: { result: Schema.String } } })
const s = Actor.implement(S)({
  methods: {
    go: Method.implement(S.methods.go)({
      calls: { f: Call.one(F1) },
      on: { start: ({ request }) => [request.f(1)], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } }
    })
  }
})
const heardFrom = (rt: TestRuntime): string[] => {
  const h = rt.invoke(Actor.idFor(S)(), S.methods.go, undefined); rt.run()
  return rt.inbox.filter((l) => l.startsWith(`${h.id} `)).map((l) => l.slice(h.id.length + 1))
}
for (const order of ["registered first", "provided first"] as const) {
  await check(`ADV119-2 TestRuntime refuses a function implementation of another definition of a name an actor requests (${order})`, () => {
    let heard: string[] | undefined
    try {
      const rt = new TestRuntime()
      if (order === "registered first") rt.register(s).provide(F2, (x: string) => ({ ok: true, result: typeof x }))
      else rt.provide(F2, (x: string) => ({ ok: true, result: typeof x })).register(s)
      heard = heardFrom(rt)
    } catch (e) { if (!/different definition/.test(String(e))) throw e }
    if (heard !== undefined) throw new Error(`not refused: the caller heard ${JSON.stringify(heard)} (F2's implementation, typed to take a string, was given a number)`)
  })
}
await check("ADV119-2 control: a function definition of the same meaning is taken", () => {
  const heard = heardFrom(new TestRuntime().register(s).provide(F3, (x: number) => ({ ok: true, result: `${x + 1}` })))
  if (JSON.stringify(heard) !== JSON.stringify(['= "2"'])) throw new Error(`heard ${JSON.stringify(heard)}`)
})
if (failed) process.exit(1)
