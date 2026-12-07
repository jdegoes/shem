/**
 * Adversarial checks, pass 118 (runtime). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits
 * non-zero. Public API only (decision 297).
 */
import { Effect, Exit, Schema } from "effect"
import { Actor, TestRuntime } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

// ---------------------------------------------------------------- ADV118-1 (T1, G6)
// TestRuntime's `messageClient` of another definition of a registered name (adversarial118-types.ts, finding 2): `label`,
// typed as a string, was the registered definition's 42. It is now refused when given, as a provider's clients are.
const R1 = Actor.define("adv118r", { methods: { go: { result: Schema.String } } })
const R2 = Actor.define("adv118r", { methods: { go: { result: Schema.Number } } })
const r2 = Actor.implement(R2)({ methods: { go: ({ succeed }) => [succeed(42)] } })
const R3 = Actor.define("adv118r", { methods: { go: { result: Schema.Number } } })

await check("ADV118-1 TestRuntime refuses a message client, a creation and an invoke of another definition of a registered name", async () => {
  const rt = new TestRuntime().register(r2)
  const id = rt.create(R2)()
  let heard: string | undefined
  try {
    heard = await Effect.runPromise(Effect.map(rt.messageClient(R1, id)(Actor.messages(R1).go()), (label: string) => label))
  } catch (e) { if (!/different definition/.test(String(e))) throw e }
  if (heard !== undefined) throw new Error(`messageClient answered ${JSON.stringify(heard)} (${typeof heard}), typed as a string`)
  let created = false
  try { rt.create(R1)(); created = true } catch (e) { if (!/different definition/.test(String(e))) throw e }
  if (created) throw new Error("create took another definition of the name")
  let invoked = false
  try { rt.invoke(id, R1.methods.go, undefined); invoked = true } catch (e) { if (!/not the registered definition's/.test(String(e))) throw e }
  if (invoked) throw new Error("invoke took another definition's method")
})
await check("ADV118-1 control: a definition of the same meaning works", async () => {
  const rt = new TestRuntime().register(r2)
  const exit = await Effect.runPromiseExit(rt.messageClient(R3, rt.create(R3)())(Actor.messages(R3).go()))
  if (!Exit.isSuccess(exit) || exit.value !== 42) throw new Error(`answered ${JSON.stringify(exit)}`)
})
if (failed) process.exit(1)
