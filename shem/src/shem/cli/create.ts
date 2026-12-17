/** `shem create`: an actor created with a fresh key; `{"key":"create:..."}` printed. */
import { Effect } from "effect"
import { Argument, Command } from "effect/cli"
import { argumentArg, sourceOf, textOf } from "./args.js"
import { mistake } from "./errors.js"
import { answer, hintOf } from "./output.js"
import { root } from "./shared.js"
import { exchange, whereOf } from "./transport.js"

export const create = Command.make("create", {
  actor: Argument.String("actor").pipe(Argument.withDescription("the actor's name")),
  argument: argumentArg("the constructor's argument")
}, ({ actor, argument }) => Effect.gen(function* () {
  const shared = yield* root
  const source = sourceOf(argument)
  if (typeof source === "string") return yield* mistake(source)
  const where = yield* whereOf(shared)
  const body = yield* textOf(source, "the argument")
  return yield* exchange(where, `/${encodeURIComponent(actor)}`, { body, headers: { "content-type": "application/json" }, keeps: "the actor created" },
    (r) => answer(where, r, hintOf(where, { _tag: "Actor", actor })))
})).pipe(Command.withDescription("create an actor with a fresh key; print {\"key\":\"create:...\"}"))
