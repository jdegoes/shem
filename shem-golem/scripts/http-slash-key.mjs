// A key holding "/" through the ShemHttp router, with Http.provider (decision 202: such a key travels as
// `~` and base64url, since the gateway refuses it in a path): node scripts/http-slash-key.mjs
import { Effect, Exit, Layer } from "effect"
import { Actor, Http, ShemProvider, Workspace } from "shem"
const run = Date.now()
const env = ShemProvider.remote({ actors: [Workspace.Workspace] }).pipe(Layer.provideMerge(Http.provider(`${(process.env.SHEM_GOLEM_HTTP ?? "http://shem.localhost:9006").replace(/\/+$/, "")}/shem`)))
const roundTrip = (name) => Effect.runPromiseExit(Effect.gen(function* () {
  const w = Actor.client(Workspace.Workspace)({ name })
  yield* w.write({ path: "n.md", content: "hello" })
  return yield* w.read({ path: "n.md" })
}).pipe(Effect.provide(env)))
let fail = 0
for (const [label, name] of [["plain", `team-${run}`], ["slash", `team/${run}`]]) {
  const exit = await roundTrip(name)
  if (Exit.isSuccess(exit) && exit.value === "hello") console.log(`ok - golem-http-key-${label}`)
  else { fail = 1; console.log(`not ok - golem-http-key-${label}: ${Exit.isSuccess(exit) ? JSON.stringify(exit.value) : String(exit.cause).split("\n")[0]}`) }
}
process.exit(fail)
