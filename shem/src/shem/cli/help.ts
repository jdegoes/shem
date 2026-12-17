/** `shem help [command]` (which is `shem [command] --help`), and how help and usage mistakes are written. */
import { Console, Effect, Layer } from "effect"
import { JsonMessages, say } from "./errors.js"
import { CliConfig, CliOutput, GlobalFlag } from "effect/cli"

/** The command line with `help [command]` read as `[command] --help`. */
export const helpArgs = (args: ReadonlyArray<string>): ReadonlyArray<string> =>
  args[0] === "help" ? [...args.slice(1), "--help"] : args

/** effect/cli's output, but help that was not asked for (a mistake, `shem` alone) goes to stderr, as the mistake's
 *  errors do: stdout is only ever an answer, or help and version that were asked for (`--version --json`:
 *  `{"version":...}`). */
const presenter: CliOutput.Presenter = {
  present: (event) => event._tag === "Version"
    ? Effect.flatMap(JsonMessages, (json) => json ? Console.log(JSON.stringify({ version: event.version })) : CliOutput.defaultPresenter.present(event))
    : Effect.gen(function* () {
    const formatter = yield* CliOutput.Formatter
    // (a blank line before EXAMPLES, which effect/cli's layout runs into the section above)
    const help = () => formatter.formatHelpDoc(event.helpDoc).replace(/([^\n])\n(\S*EXAMPLES)/, "$1\n\n$2")
    if (event._tag === "Help") return yield* (event.reason === "Requested" ? Console.log(help()) : Console.error(help()))
    // a mistake: its first error, one line, and where the usage is (not the whole usage: it would bury the error)
    const e = event.errors[0]!
    // (a choice's, effect/cli's `"a" | "b"`, as "is not one of: a, b")
    const choices = e._tag === "InvalidValue" && /^"[^"]*"( \| "[^"]*")+$/.test(e.expected) ? (JSON.parse(`[${e.expected.replaceAll(" | ", ",")}]`) as Array<string>).join(", ") : undefined
    const said = e._tag === "InvalidValue" && choices !== undefined
      ? `${e.kind === "flag" ? `--${e.option.replace(/^-+/, "")}` : event.commandPath.slice(1).join(" ")}: ${JSON.stringify(e.value)} is not one of: ${choices}`
      : e._tag === "InvalidValue" && e.expected.startsWith("is ") ? `${e.kind === "flag" ? `--${e.option.replace(/^-+/, "")}` : e.option} ${JSON.stringify(e.value)} ${e.expected}` : e.message
    yield* say("mistake", `${said.split("\n")[0]}`)
    yield* say("mistake", `see '${event.commandPath.join(" ")} --help'`)
  })
}
/** The built-in flags kept: help and version (no wizard, completions or log level, which the usage does not offer). */
export const config = Layer.mergeAll(CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] }), CliOutput.layerPresenter(presenter))
