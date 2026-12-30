/**
 * `shem completion <shell>`: a completion script for bash, zsh, fish or PowerShell, and `shem __complete`, the
 * candidates a script asks for when it completes a target.
 *
 * The script is effect/cli's (`Completions.generate` over the command tree, so a command added to `commands` in
 * `root.ts` is completed with its flags without more work), with three changes to its descriptor: `--app` completes
 * files, `--help` and `--version` (effect/cli's built-ins, not in the tree) are offered, and the root's functions are
 * renamed `_shem_static...` (`staticNamed`, whichever name effect/cli gave them) so Shem's own function, `_shem`,
 * can wrap them. In bash, zsh and fish, `_shem` falls back
 * to `@` files (an argument read from a file) and then to `shem __complete <words>` where the static script has
 * nothing: a word in an argument's position. PowerShell's script is effect/cli's alone (commands, flags, `--app`).
 *
 * `shem __complete <words>` (the words after `shem`, the last the one being completed; not a command, and not in the
 * help) prints the candidates one per line: actor names (and `fn/<name>`) for an argument named `target`, actor names
 * for one named `actor`, then for the words after an actor (`key method argument`, `method`) `null` in the key's
 * place for a singleton and its methods in the method's. The names are the arguments' (`args.ts`), so a new command
 * that reuses them completes targets too. It loads the module as any command finds it (`--app`, a named target's
 * `app`, `$SHEM_APP`, package.json) and reads its definitions: it never builds the Layer or sends a request. It prints nothing (exit 0)
 * when the module cannot be found or loaded, or takes longer than `LIMIT`.
 */
import { Config, Console, Context, Effect, Option, Path } from "effect"
import { Argument, Command, Completions } from "effect/cli"
import { takesNothingOf } from "../internal/tools.js"
import { actorsOf, type App, functionsOf } from "./app.js"
import { applicationOf } from "./module.js"
import { expand, selectedTarget } from "./targets.js"

/** The command tree (`shem` in `root.ts`, which provides it): the script is made from it. */
export class Tree extends Context.Service<Tree, Command.Command.Any>()("shem/cli/Tree") {}

const SHELLS = ["bash", "zsh", "fish", "powershell"] as const
type Shell = typeof SHELLS[number]

export const completion = Command.make("completion", {
  shell: Argument.Literals("shell", SHELLS).pipe(Argument.withDescription("bash, zsh, fish or powershell"))
}, ({ shell }) => Effect.flatMap(Effect.service(Tree), (tree) => Console.log(scriptOf(tree, shell)))).pipe(
  Command.withDescription("print a shell completion script for shem: commands, flags and files; actors, methods and fn/ names from the module when it loads"),
  Command.withExamples([
    { command: "source <(shem completion bash)", description: "bash, in ~/.bashrc" },
    { command: "shem completion zsh > \"${fpath[1]}/_shem\"", description: "zsh" },
    { command: "shem completion fish > ~/.config/fish/completions/shem.fish", description: "fish" },
    { command: "shem completion powershell > shem.ps1", description: "PowerShell: then add '. <path>/shem.ps1' to $PROFILE" }
  ]))

// ---------------------------------------------------------------- the descriptor

type Descriptor = Completions.CommandDescriptor
type FlagDescriptor = Completions.FlagDescriptor
const builtIn = (name: string, alias: string, description: string): FlagDescriptor =>
  ({ name, aliases: [alias], description, type: { _tag: "Boolean" }, negation: false })
const help = builtIn("help", "h", "Show help information"), versionFlag = builtIn("version", "v", "Show version information")
/** The tree as effect/cli describes it, `--app` a file, with the built-in flags `--help` and `--version`. */
export const descriptorOf = (tree: Command.Command.Any): Descriptor => {
  const go = (d: Descriptor): Descriptor => ({
    ...d,
    flags: [...d.flags.map((f) => f.name === "app" ? { ...f, type: { _tag: "Path", pathType: "file" } as const } : f), help, versionFlag],
    subcommands: d.subcommands.map(go)
  })
  return go(Completions.fromCommand(tree))
}

// ---------------------------------------------------------------- the scripts

/** The commands whose words may have candidates (`__complete`): those with a positional argument of any string. */
const withArguments = (d: Descriptor) => d.subcommands.filter((s) => s.arguments.some((a) => a.type._tag === "String")).map((s) => s.name)
const insertBefore = (script: string, marker: string, text: string): string => {
  const at = script.lastIndexOf(marker)
  if (at < 0) throw new Error(`shem completion: effect/cli's script has no ${JSON.stringify(marker)}`)
  return script.slice(0, at) + text + script.slice(at)
}

const bashGlue = `# Shem's own: @ files, then the candidates from the module (shem __complete) where the static script has none.
# (readline replaces only the part of the word after its last break character, $2: @ is one, so each candidate
# drops the part before it)
_shem()
{
  _shem_static "$@"
  (( \${#COMPREPLY[@]} )) && return
  local cur prev words cword _c _head
  _init_completion -n "$COMP_WORDBREAKS" || return
  _head="\${cur%"$2"}"
  case "$cur" in
    -*) return ;;
    @*)
      while IFS= read -r _c; do
        [[ -d "$_c" ]] && { _c+=/; compopt -o nospace 2>/dev/null; }
        _c="@$_c"
        COMPREPLY+=("\${_c#"$_head"}")
      done < <(compgen -f -- "\${cur#@}")
      return
      ;;
  esac
  while IFS= read -r _c; do
    [[ -n "$_c" && "$_c" == "$cur"* ]] && COMPREPLY+=("\${_c#"$_head"}")
  done < <(shem __complete "\${words[@]:1:cword}" 2>/dev/null)
}

`
const zshGlue = `# Shem's own: @ files, then the candidates from the module (shem __complete) where the static script has none
_shem() {
  local -a _shem_words
  _shem_words=("\${(@)words[2,CURRENT]}")
  local _shem_prefix="$PREFIX"
  _shem_static "$@"
  local ret=$?
  (( compstate[nmatches] > 0 )) && return 0
  [[ "$_shem_prefix" == -* ]] && return ret
  if [[ "$_shem_prefix" == @* ]]; then
    compset -P '@'
    _files
    return
  fi
  local -a _shem_found
  _shem_found=("\${(@f)$(shem __complete "\${(@)_shem_words}" 2>/dev/null)}")
  _shem_found=("\${(@)_shem_found:#}")
  (( \${#_shem_found} )) || return ret
  compadd -a _shem_found
}

`
const fishGlue = (commands: ReadonlyArray<string>) => `# Shem's own: @ files, then the candidates from the module (shem __complete)
function __shem_complete_words
    set -l token (commandline -ct)
    string match -q -- '-*' $token; and return
    if string match -q -- '@*' $token
        for f in (__fish_complete_path (string sub -s 2 -- $token))
            echo @$f
        end
        return
    end
    shem __complete (commandline -opc)[2..-1] $token 2>/dev/null
end
complete -c shem -n '__fish_seen_subcommand_from ${commands.join(" ")}' -f -a '(__shem_complete_words)'

`

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** The static script's own functions all named `_shem_static...`, whatever effect/cli named them, so Shem's `_shem`
 *  can wrap them (ticket 383). effect/cli 4.1.2 named the root function from the descriptor (`shem_static`, given
 *  below); 4.2.3 names it from the executable (`_shem`, Shem's wrapper's name). The root is the shortest function the
 *  script defines (its helpers and subcommands extend its name); every function of its family is renamed where it is
 *  defined or called, in the code before the script's registration (`tail`, which names the wrapper and stays), and
 *  never in a comment (zsh's says to save the file as `_shem`). Nothing to rename when the root already is. */
export const staticNamed = (script: string, tail: string): string => {
  const at = script.lastIndexOf(tail)
  if (at < 0) throw new Error(`shem completion: effect/cli's script has no ${JSON.stringify(tail)}`)
  const head = script.slice(0, at)
  const defined = [...head.matchAll(/^([A-Za-z_][\w-]*)\(\)/gm)].map((m) => m[1]!)
  const root = defined.filter((n) => !n.includes("--")).sort((a, b) => a.length - b.length)[0]
  if (root === undefined) throw new Error("shem completion: effect/cli's script defines no function")
  if (root === "_shem_static") return script
  const family = defined.filter((n) => n.startsWith(root)).sort((a, b) => b.length - a.length)
  const word = new RegExp(`(?<![\\w-])(${family.map(escaped).join("|")})(?![\\w-])`, "g")
  const renamed = head.split("\n").map((l) => l.trimStart().startsWith("#") ? l : l.replace(word, (n) => `_shem_static${n.slice(root.length)}`)).join("\n")
  return renamed + script.slice(at)
}

/** Where each script's registration starts: the wrapper, `_shem`, is what it registers. */
const TAILS = { bash: "complete -F ", zsh: "# Handle both direct invocation and autoload" } as const

/** The script for `shell`. */
export const scriptOf = (tree: Command.Command.Any, shell: Shell): string => {
  const d = descriptorOf(tree)
  const generated = Completions.generate("shem", shell, { ...d, name: "shem_static" })
  const script = (shell === "bash" || shell === "zsh" ? staticNamed(generated, TAILS[shell]) : generated).replace("# Static completion script for ", shell === "powershell" ? "# Static completion script for " : "# Completion script for ")
    .replaceAll("shem --completions ", "shem completion ")
  switch (shell) {
    case "bash": return insertBefore(script, "###-end-shem-completions-###", bashGlue)
    case "zsh": return insertBefore(script, "# Handle both direct invocation and autoload", zshGlue)
    case "fish": return insertBefore(script, "###-end-shem-completions-###", fishGlue(withArguments(d)))
    case "powershell": return script
  }
}

// ---------------------------------------------------------------- the candidates

/** How long loading the module may take before completion gives up and offers nothing. */
export const LIMIT = "500 millis"

const unquote = (w: string) => /^(['"]).*\1$/s.test(w) ? w.slice(1, -1) : w
const takesValue = (f: FlagDescriptor) => f.type._tag !== "Boolean" && f.optionalValue !== true
const formsOf = (f: FlagDescriptor) => [`--${f.name}`, ...f.aliases.map((a) => a.length === 1 ? `-${a}` : `--${a}`)]

/** What the words being completed are: the command, its positional words before the current one, and the values of
 *  `--app` and `--target`, which find the module. */
const wordsOf = (d: Descriptor, words: ReadonlyArray<string>) => {
  let command: Descriptor | undefined, pending: FlagDescriptor | undefined, ended = false
  const values: Record<string, string> = {}
  const positional: Array<string> = []
  for (const w of words.slice(0, -1)) {
    const flags = (command ?? d).flags
    if (pending !== undefined) {
      values[pending.name] = unquote(w)
      pending = undefined
      continue
    }
    if (!ended && w === "--") { ended = true; continue }
    if (!ended && w.startsWith("-") && w.length > 1) {
      const eq = w.indexOf("=")
      const flag = flags.find((f) => formsOf(f).includes(eq < 0 ? w : w.slice(0, eq)))
      if (flag !== undefined && eq >= 0) values[flag.name] = unquote(w.slice(eq + 1))
      else if (flag !== undefined && takesValue(flag)) pending = flag
      continue
    }
    if (command === undefined) {
      command = d.subcommands.find((s) => s.name === w)
      if (command === undefined) return undefined
      continue
    }
    positional.push(unquote(w))
  }
  return pending !== undefined || command === undefined ? undefined
    : { command, positional, app: Option.fromNullishOr(values.app), target: Option.fromNullishOr(values.target) }
}

/** The candidates for the word after `positional` in `command`, from the application's definitions. */
const candidatesOf = (a: App, command: Descriptor, positional: ReadonlyArray<string>): ReadonlyArray<string> => {
  const args = command.arguments
  const at = (i: number) => {
    const fixed = args.findIndex((x) => x.variadic)
    return fixed < 0 || i < fixed ? { arg: args[i], index: i, offset: 0 } : { arg: args[fixed], index: fixed, offset: i - fixed }
  }
  const here = at(positional.length)
  if (here.arg === undefined) return []
  const actors = actorsOf(a), names = actors.map((x) => x.name as string)
  if (here.offset === 0 && here.arg.name === "target") return [...names, ...functionsOf(a).map((f) => `fn/${f.name}`)]
  if (here.offset === 0 && here.arg.name === "actor") return names
  // the words after an actor: its key, then its method (`key method argument`); or its method (`method`)
  let anchor = here.index - 1
  while (anchor >= 0 && args[anchor]!.name !== "target" && args[anchor]!.name !== "actor") anchor--
  const actor = anchor < 0 ? undefined : actors.find((x) => x.name === positional[anchor])
  if (actor === undefined || anchor !== here.index - 1) return []
  const methods = Object.keys(actor.methods)
  if (here.arg.name === "key method argument") return here.offset === 0 ? (takesNothingOf(actor.constructorSchema) ? ["null"] : []) : here.offset === 1 ? methods : []
  if (here.arg.name === "method") return here.offset === 0 ? methods : []
  return []
}

/** The module as a command finds it: `--app`, else the target's `app` (`--target`, `$SHEM_TARGET`), else `$SHEM_APP`,
 *  else package.json (`applicationOf`). */
const moduleOf = (app: Option.Option<string>, target: Option.Option<string>) => Effect.gen(function* () {
  if (Option.isSome(app)) return yield* applicationOf(app)
  const name = Option.isSome(target) ? target : yield* Config.option(Config.String("SHEM_TARGET")).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const t = Option.getOrUndefined(yield* selectedTarget(name))
  if (t?.app === undefined) return yield* applicationOf(Option.none())
  const path = yield* Path.Path
  return yield* applicationOf(Option.some(path.resolve(t.dir, yield* expand(t, "app", t.app))))
})
const silent = { ...globalThis.console, log: () => {}, info: () => {}, error: () => {}, warn: () => {}, debug: () => {} } as unknown as Console.Console
/** `shem __complete <words>`: the candidates, one per line; nothing at all when there are none or the module does
 *  not load in time. */
export const complete = (tree: Command.Command.Any, words: ReadonlyArray<string>) => Effect.gen(function* () {
  const at = wordsOf(descriptorOf(tree), words.length === 0 ? [""] : words)
  if (at === undefined || (words.at(-1) ?? "").startsWith("-")) return
  const app = yield* moduleOf(at.app, at.target).pipe(
    Effect.provideService(Console.Console, silent),
    Effect.timeoutOption(LIMIT),
    Effect.map(Option.flatten),
    Effect.catchCause(() => Effect.succeed(Option.none<App>())))
  if (Option.isNone(app)) return
  const found = candidatesOf(app.value, at.command, at.positional)
  if (found.length > 0) yield* Console.log(found.join("\n"))
})
