/** `shem output-schema [command]`: the JSON Schemas of shem's own output (ticket 79), from `outputs.ts`. It reads no
 *  module and calls nothing: it describes `shem`, not an application. */
import { Console, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { closest, mistake } from "./errors.js"
import { printJson } from "./output.js"
import { commandSchema, type Named, OUTPUTS, outputSchema } from "./outputs.js"
import { root } from "./shared.js"

const listFlag = Flag.Boolean("list").pipe(Flag.withDescription("print the commands it knows, one per line (--json: an array)"), Flag.withoutNegation, Flag.withDefault(false))
const names = Object.keys(OUTPUTS) as ReadonlyArray<Named>

export const outputSchemaCommand = Command.make("output-schema", {
  command: Argument.String("command").pipe(Argument.withDescription("a command, as typed (call, list, deploy cloudflare); default: every command, in one document"), Argument.variadic()),
  list: listFlag
}, ({ command, list }) => Effect.gen(function* () {
  const { json } = yield* root
  if (list) {
    if (command.length > 0) return yield* mistake("--list lists every command: give no command with it")
    return yield* json ? Console.log(JSON.stringify(names)) : Console.log(names.join("\n"))
  }
  if (command.length === 0) return yield* printJson(outputSchema())
  const words = command.join(" ")
  const found = names.find((n) => n === words)
  if (found === undefined) {
    const meant = Option.fromNullishOr(closest(words, names))
    return yield* mistake(`${JSON.stringify(words)} is no shem command: ${names.join(", ")}${Option.match(meant, { onNone: () => "", onSome: (m) => `; did you mean ${m}?` })}`)
  }
  return yield* printJson(commandSchema(found))
})).pipe(
  Command.withDescription("print the JSON Schemas of shem's own output: every command's stdout and stderr lines"),
  Command.withExamples([
    { command: "shem output-schema submit", description: "one command's outputs: {\"stdout\", \"stderr\", \"$defs\"}" },
    { command: "shem output-schema", description: "every command's, in one JSON Schema 2020-12 document" },
    { command: "shem call counter alice next --json", description: "Shem's own lines as JSON: {\"shem\":\"the key \\\"alice\\\" is none of: ...\",\"kind\":\"mistake\"}" }
  ]))
