// `shem completion <shell>` and `shem __complete` (src/shem/cli/completion.ts, ticket 64): each shell's script printed
// and parsed by its shell, what bash and zsh complete with it (each run for real: bash's COMPREPLY, zsh's compadd under
// a pseudo-terminal), every command and flag of the help offered by every script, the usage mistakes, and the targets
// a module gives (never building its Layer or sending a request; nothing at all when it does not load in time).
// fish and PowerShell run only where installed; their scripts are checked as text too.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import application from "./cli-app.js"
import { capturedPromise as run } from "./cli-capture.js"
import { tempDir } from "./temp.js"
import { staticNamed } from "../src/shem/cli/completion.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("cli-completion")

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const appPath = join(root, "dist", "test", "cli-app.js")
const brokenLayer = join(root, "dist", "test", "cli-app-broken.js")
const notAnApp = join(root, "dist", "test", "cli-bad.js")
const SHELLS = ["bash", "zsh", "fish", "powershell"] as const

interface Ran { readonly code: number; readonly out: string; readonly err: string }
/** A process, its output whole (async: a server in this process can answer it meanwhile). */
const exec = (command: string, args: ReadonlyArray<string>, options: { readonly cwd?: string; readonly env?: Record<string, string> } = {}) =>
  new Promise<Ran>((done) => {
    const child = spawn(command, args, { cwd: options.cwd ?? root, env: { PATH: path, HOME: home, ...options.env } })
    let out = "", err = ""
    child.stdout.on("data", (b) => { out += b })
    child.stderr.on("data", (b) => { err += b })
    child.stdin.end()
    child.on("close", (code) => done({ code: code ?? -1, out, err }))
  })
const installed = (shell: string) => spawnSync("sh", ["-c", `command -v ${shell}`]).status === 0
const lines = (text: string) => text.split("\n").filter((l) => l !== "")
const unique = (xs: ReadonlyArray<string>) => [...new Set(xs)]

// a folder on PATH with `shem` (bin/shem.mjs) in it, a working folder with files and no package.json above it
const dir = tempDir(join(tmpdir(), "shem-completion-"))
const home = join(dir, "home"), play = join(dir, "play"), binDir = join(dir, "bin")
for (const d of [home, play, binDir]) mkdirSync(d)
writeFileSync(join(binDir, "shem"), `#!/bin/sh\nexec "${process.execPath}" "${bin}" "$@"\n`)
chmodSync(join(binDir, "shem"), 0o755)
for (const f of ["arg.json", "args-2.json", "app.mjs"]) writeFileSync(join(play, f), "{}")
const path = `${binDir}:${process.env.PATH ?? ""}`
const scripts: Record<string, string> = {}

/** bash, for real: the script sourced, the line split as readline splits it (each break character of
 *  $COMP_WORDBREAKS a word of its own, outside quotes), `_shem` called; COMPREPLY. */
const bashCapture = `source "$1"
COMP_LINE="$2"; COMP_POINT=\${#COMP_LINE}; shift 2
COMP_WORDS=("$@"); COMP_CWORD=$(( \${#COMP_WORDS[@]} - 1 ))
_shem shem "\${COMP_WORDS[COMP_CWORD]}" "\${COMP_WORDS[COMP_CWORD-1]}"
for c in "\${COMPREPLY[@]}"; do printf '%s\\n' "$c"; done
`
const readlineWords = (line: string): Array<string> => {
  const words: Array<string> = []
  for (const token of line.match(/'[^']*'|"[^"]*"|\S+/g) ?? []) {
    if (/^['"]/.test(token)) { words.push(token); continue }
    words.push(...token.split(/([@=:])/).filter((w, i, all) => w !== "" || i === all.length - 1))
  }
  if (/\s$/.test(line) || line === "") words.push("")
  return words
}
const bash = async (line: string, env: Record<string, string> = {}) => {
  const r = await exec("bash", [join(dir, "capture.bash"), join(dir, "shem.bash"), line, ...readlineWords(line)], { cwd: play, env })
  assert.equal(r.err, "", `bash, ${JSON.stringify(line)}: nothing on stderr`)
  return lines(r.out)
}
/** zsh, for real: an interactive zsh in a pseudo-terminal (zpty), the script sourced after compinit, `compadd`
 *  wrapped to print each match it adds, the line typed and Tab pressed; the matches. */
const zshCapture = `zmodload zsh/zpty
zpty z zsh -f -i
zpty -w z "PROMPT= ; RPROMPT= ; autoload -U compinit; compinit -u -D"
zpty -w z "source \${(q)1}"
zpty -w z "zstyle ':completion:*' list-grouped false; zstyle ':completion:*' insert-tab false"
zpty -w z 'compadd() { local -a __hits; builtin compadd -A __hits "$@"; local h; for h in "\${__hits[@]}"; do print -rn -- $'"'"'\\x02'"'"'"$h"$'"'"'\\x03'"'"'; done; builtin compadd "$@" }'
zpty -w z "comppostfuncs=( _capture_done ); _capture_done() { print -rn -- \\$'\\\\x04'; exit }"
zpty -w z "bindkey '^I' complete-word"
zpty -w z "\${2}"$'\\t'
local line out=""
while zpty -r z line; do
  out+="$line"
  [[ "$out" == *$'\\x04'* ]] && break
done
zpty -d z
out=\${out%%$'\\x04'*}
print -r -- "$out" | grep -ao $'\\x02[^\\x03]*\\x03' | tr -d $'\\x02\\x03'
`
const zsh = async (line: string, env: Record<string, string> = {}) => {
  const r = await exec("zsh", ["-f", join(dir, "capture.zsh"), join(dir, "shem.zsh"), line], { cwd: play, env })
  assert.equal(r.code, 0, `zsh, ${JSON.stringify(line)}: ${r.err}`)
  return unique(lines(r.out))
}

/** The commands and flags `shem --help` and each `shem <command> --help` list. */
const helped = async () => {
  const flagsOf = (text: string) => {
    const found: Array<string> = []
    let section = ""
    for (const l of text.split("\n")) {
      if (/^\S/.test(l)) section = l
      const m = /^\s+(--[\w-]+)(?:, (-\w))?/.exec(l)
      if (section.includes("FLAGS") && m !== null) found.push(m[1]!, ...(m[2] === undefined ? [] : [m[2]]))
    }
    return found
  }
  const top = (await run(["--help"])).out.join("\n")
  const commands = [...top.split("SUBCOMMANDS")[1]!.split("EXAMPLES")[0]!.matchAll(/^ {2}([a-z][\w-]*) {2,}\S/gm)].map((m) => m[1]!)
  const flags: Record<string, ReadonlyArray<string>> = { "": flagsOf(top) }
  for (const c of commands) flags[c] = flagsOf((await run([c, "--help"])).out.join("\n"))
  return { commands, flags }
}

const main = async () => {
  writeFileSync(join(dir, "capture.bash"), bashCapture)
  writeFileSync(join(dir, "capture.zsh"), zshCapture)

  // ---------------------------------------------------------------- COMP1 each shell's script
  for (const shell of SHELLS) {
    const r = await run(["completion", shell])
    assert.equal(r.code, 0, `${shell}: exit ${r.code} (${r.err.join(" | ")})`)
    assert.deepEqual(r.err, [], `${shell}: nothing on stderr`)
    scripts[shell] = r.out.join("\n")
    assert.ok(scripts[shell]!.length > 1000, `${shell}: a script on stdout`)
    assert.ok(!scripts[shell]!.includes("--completions"), `${shell}: its comments name shem completion, not effect/cli's --completions`)
    const p = await exec(process.execPath, [bin, "completion", shell], { cwd: play })
    assert.deepEqual([p.code, p.err, p.out.trimEnd()], [0, "", scripts[shell]], `${shell}: the same from bin/shem.mjs`)
  }
  writeFileSync(join(dir, "shem.bash"), scripts.bash!)
  writeFileSync(join(dir, "shem.zsh"), scripts.zsh!)
  writeFileSync(join(dir, "shem.fish"), scripts.fish!)
  writeFileSync(join(dir, "shem.ps1"), scripts.powershell!)
  ok("COMP1 shem completion bash, zsh, fish and powershell each print a script on stdout, nothing on stderr, exit 0")

  // ---------------------------------------------------------------- COMP2 each parses in its shell
  const parses: Array<readonly [string, string, ReadonlyArray<string>]> = [
    ["bash", "bash", ["-n", join(dir, "shem.bash")]], ["zsh", "zsh", ["-n", join(dir, "shem.zsh")]],
    ["fish", "fish", ["--no-execute", join(dir, "shem.fish")]],
    ["powershell", "pwsh", ["-NoProfile", "-Command", `$null = [System.Management.Automation.Language.Parser]::ParseFile('${join(dir, "shem.ps1")}', [ref]$null, [ref]$e); if ($e) { $e; exit 1 }`]]]
  for (const [shell, command, args] of parses) {
    if (!installed(command)) { console.error(`(${shell}: ${command} is not installed, so its script was not parsed or run)`); continue }
    const r = await exec(command, args)
    assert.deepEqual([r.code, r.err], [0, ""], `${shell} parses its script: ${r.out}${r.err}`)
  }
  ok("COMP2 each script parses in its shell (bash -n, zsh -n, fish --no-execute, PowerShell's parser), where installed")

  // ---------------------------------------------------------------- COMP3 bash: commands, flags, files
  assert.deepEqual((await bash("shem ca")).sort(), ["call", "calls", "cancel"], "bash: shem ca")
  assert.deepEqual(await bash("shem call --id"), ["--idempotency-key"], "bash: shem call --id")
  assert.deepEqual((await bash("shem --app ")).sort(), ["app.mjs", "arg.json", "args-2.json"], "bash: shem --app <Tab>: files")
  assert.deepEqual((await bash("shem call --app ")).sort(), ["app.mjs", "arg.json", "args-2.json"], "bash: --app after the command too")
  assert.deepEqual(await bash("shem completion b"), ["bash"], "bash: the shells")
  // (after @, a break character, readline replaces only what follows it)
  assert.deepEqual((await bash("shem call fn/greet @ar")).sort(), ["arg.json", "args-2.json"], "bash: @file")
  assert.deepEqual((await zsh("shem call fn/greet @ar")).sort(), ["arg.json", "args-2.json"], "zsh: @file")
  assert.deepEqual((await zsh("shem ca")).sort(), ["call", "calls", "cancel"], "zsh: shem ca")
  assert.deepEqual(await zsh("shem call --id"), ["--idempotency-key"], "zsh: shem call --id")
  assert.deepEqual((await zsh("shem --app ")).sort(), ["app.mjs", "arg.json", "args-2.json"], "zsh: shem --app <Tab>: files")
  ok("COMP3 bash and zsh complete shem ca to call and calls, shem call --id to --idempotency-key, files after --app and after @")

  // ---------------------------------------------------------------- COMP383 Tab works whatever effect/cli names its functions
  // (ticket 383: effect/cli 4.2.3 names the static script's root function from the executable, `_shem`, the wrapper's
  // name; 4.1.2 named it from the descriptor. In a real bash, the function the wrapper calls exists and shem <Tab>
  // gives the commands.)
  const defined = await exec("bash", ["-c", `source "$1"; type -t _shem_static; type -t _shem`, "x", join(dir, "shem.bash")], { cwd: play })
  assert.deepEqual([defined.err, lines(defined.out)], ["", ["function", "function"]], "bash: _shem_static and its wrapper _shem are both functions")
  const top = await bash("shem ")
  assert.ok(top.includes("call") && top.includes("completion") && top.includes("serve"), `bash: shem <Tab> gives subcommands: ${top.join(" ")}`)
  // (each shell its own script sourced, shem ca completed: the subcommands come back, wherever the static functions
  // were named; a shell not installed is skipped, and said)
  assert.deepEqual((await bash("shem ca")).sort(), ["call", "calls", "cancel"], "bash: shem ca, through the wrapper")
  assert.deepEqual((await zsh("shem ca")).sort(), ["call", "calls", "cancel"], "zsh: shem ca, through the wrapper")
  if (!installed("fish")) console.error("(COMP383 fish: fish is not installed, so shem ca was not completed in fish)")
  else {
    const f = await exec("fish", ["--no-config", "-c", `source ${join(dir, "shem.fish")}; complete -C 'shem ca'`], { cwd: play, env: { PATH: path } })
    assert.deepEqual(lines(f.out).map((l) => l.split("\t")[0]!).sort(), ["call", "calls", "cancel"], `fish: shem ca: ${f.out}${f.err}`)
  }
  const old = "_shem_static()\n{\n  _shem_static_call\n}\n_shem_static_call()\n{ :; }\ncomplete -F _shem shem\n"
  assert.equal(staticNamed(old, "complete -F "), old, "a 4.1.2 script, its root already _shem_static: unchanged")
  const now = "# save as _shem\n_shem--choices()\n{ :; }\n_shem()\n{\n  _shem_call; _shem--choices\n}\n_shem_call()\n{ :; }\ncomplete -F _shem shem\n"
  assert.equal(staticNamed(now, "complete -F "),
    "# save as _shem\n_shem_static--choices()\n{ :; }\n_shem_static()\n{\n  _shem_static_call; _shem_static--choices\n}\n_shem_static_call()\n{ :; }\ncomplete -F _shem shem\n",
    "a 4.2.3 script, its root _shem: its family renamed, the comment and the registration (the wrapper's) left")
  ok("COMP383 bash defines _shem_static for the wrapper; shem <Tab> and shem ca complete in bash, zsh and fish (where installed); the renaming is a no-op on a 4.1.2 script")

  // ---------------------------------------------------------------- COMP4 every command and flag of the help
  const { commands, flags } = await helped()
  assert.ok(commands.includes("call") && commands.includes("completion") && flags.call!.includes("--idempotency-key") && flags[""]!.includes("-H"), `the help read: ${commands}`)
  assert.deepEqual((await bash("shem ")).sort(), [...commands].sort(), "bash: every command")
  assert.deepEqual((await zsh("shem ")).sort(), [...commands].sort(), "zsh: every command")
  for (const [command, fs] of Object.entries(flags)) {
    const line = command === "" ? "shem -" : `shem ${command} -`
    assert.deepEqual((await bash(line)).sort(), [...fs].sort(), `bash: ${line}`)
    assert.deepEqual((await zsh(line)).sort(), [...fs].sort(), `zsh: ${line}`)
    for (const f of fs) {
      const name = f.replace(/^-+/, "")
      if (command !== "") {
        assert.ok(scripts.fish!.split("\n").some((l) => l.includes(`__fish_seen_subcommand_from ${command}`) && l.includes(f.startsWith("--") ? `-l ${name}` : `-s ${name}`)), `fish: ${command} ${f}`)
        const block = scripts.powershell!.split(`_shem_Completions['${command}'] = @{`)[1]?.split("\n}")[0]
        assert.ok(block?.includes(`'${f}'`), `powershell: ${command} ${f}`)
      }
    }
  }
  for (const c of commands) {
    assert.ok(scripts.fish!.includes(`-n '__fish_use_subcommand' -f -a '${c}'`), `fish: the command ${c}`)
    assert.ok(scripts.powershell!.includes(`name = '${c}'`), `powershell: the command ${c}`)
  }
  ok("COMP4 every command and flag that shem --help and each command's --help list is offered by every shell's script")

  // ---------------------------------------------------------------- COMP5 mistakes
  const shells = "bash, zsh, fish, powershell"
  for (const [args, said] of [
    [["completion"], /^shem: Missing required argument: shell$/],
    [["completion", "tcsh"], new RegExp(`^shem: completion: "tcsh" is not one of: ${shells}$`)],
    [["completion", "sh"], new RegExp(`^shem: completion: "sh" is not one of: ${shells}$`)],
    [["completion", "pwsh"], new RegExp(`^shem: completion: "pwsh" is not one of: ${shells}$`)],
    [["completion", "bash", "zsh"], /^shem: Unexpected positional argument: "zsh"$/]
  ] as const) {
    const r = await run(args)
    assert.equal(r.code, 2, `${args.join(" ")}: exit 2`)
    assert.deepEqual(r.out, [], `${args.join(" ")}: nothing on stdout`)
    assert.equal(r.err.length, 2, `${args.join(" ")}: the mistake and where the usage is: ${r.err.join(" | ")}`)
    assert.match(r.err[0]!, said, `${args.join(" ")}: the mistake`)
    assert.equal(r.err[1], "shem: see 'shem completion --help'", `${args.join(" ")}: where the usage is`)
  }
  // (--json, every command's (ticket 79): the script as ever)
  const withJson = await run(["completion", "bash", "--json"])
  assert.deepEqual([withJson.code, withJson.err], [0, []], "completion bash --json: the script, exit 0")
  ok("COMP5 no shell, tcsh, sh, pwsh or an extra word is a mistake, said with where the usage is on stderr, exit 2")

  // ---------------------------------------------------------------- COMP6 the same script with any module or none
  for (const env of [{ SHEM_APP: notAnApp }, { SHEM_APP: join(play, "missing.js") }, { SHEM_APP: appPath }]) {
    const r = await run(["completion", "zsh"], { env })
    assert.deepEqual([r.code, r.out.join("\n"), r.err], [0, scripts.zsh, []], `the same script with $SHEM_APP=${env.SHEM_APP}`)
  }
  const p = await exec(process.execPath, [bin, "completion", "bash", "--app", notAnApp], { cwd: play })
  assert.deepEqual([p.code, p.err, p.out.trimEnd()], [0, "", scripts.bash], "the same script with --app naming a module that is not one")
  ok("COMP6 the script is the same with no module, a module that is no application, a missing one, or a good one")

  // ---------------------------------------------------------------- COMP7 targets
  const fns = ["fn/greet", "fn/boom", "fn/countdown", "fn/double", "fn/whose"]
  const methods = ["next", "add", "fail", "reset", "feed"]
  const complete = async (words: ReadonlyArray<string>) => {
    const r = await run(["__complete", ...words], { app: application })
    assert.deepEqual([r.code, r.err], [0, []], `__complete ${words.join(" ")}: exit 0, nothing on stderr`)
    return r.out
  }
  assert.deepEqual(await complete(["call", ""]), ["counter", "ticker", ...fns], "in process: call's target")
  assert.deepEqual(await complete(["call", "ticker", ""]), ["null"], "in process: a singleton's key")
  assert.deepEqual(await complete(["call", "counter", ""]), [], "in process: no other key is guessed")
  assert.deepEqual(await complete(["call", "counter", "{\"start\":0}", ""]), methods, "in process: counter's methods")
  assert.deepEqual(await complete(["call", "--idempotency-key", "k", "counter", "{\"start\":0}", ""]), methods, "in process: past a flag and its value")
  assert.deepEqual(await complete(["call", "counter", "{\"start\":0}", "add", ""]), [], "in process: nothing for the argument")
  assert.deepEqual(await complete(["call", "fn/greet", ""]), [], "in process: nothing after a function")
  assert.deepEqual(await complete(["call", "--idempotency-key", ""]), [], "in process: nothing for a flag's value")
  assert.deepEqual(await complete(["trigger", ""]), ["counter", "ticker", ...fns], "in process: trigger's target")
  assert.deepEqual(await complete(["submit", ""]), ["counter", "ticker"], "in process: submit's actor (a function has no receipts)")
  assert.deepEqual(await complete(["submit", "counter", "{\"start\":0}", ""]), methods, "in process: submit's methods")
  assert.deepEqual(await complete(["create", ""]), ["counter", "ticker"], "in process: create's actor")
  assert.deepEqual(await complete(["list", ""]), ["counter", "ticker"], "in process: list's actor")
  assert.deepEqual(await complete(["describe", ""]), ["counter", "ticker", ...fns], "in process: describe's target")
  assert.deepEqual(await complete(["describe", "ticker", ""]), ["count", "stopAt"], "in process: describe <actor>'s methods")
  assert.deepEqual(await complete(["attach", ""]), [], "in process: nothing for a receipt")
  assert.deepEqual(await complete([""]), [], "in process: nothing for a command (the script's own)")
  const env = { SHEM_APP: appPath }
  // (a named target whose app is the module; written now, the file lists above being done)
  writeFileSync(join(play, "shem.json"), JSON.stringify({ targets: { prod: { url: "http://127.0.0.1:9", app: appPath } } }))
  for (const [shell, capture] of [["bash", bash], ["zsh", zsh]] as const) {
    assert.deepEqual(await capture("shem call ", env), ["counter", "ticker", ...fns], `${shell}: shem call <Tab>`)
    assert.deepEqual(await capture("shem call c", env), ["counter"], `${shell}: shem call c<Tab>`)
    assert.deepEqual(await capture("shem call fn/d", env), ["fn/double"], `${shell}: shem call fn/d<Tab>`)
    assert.deepEqual(await capture("shem call ticker ", env), ["null"], `${shell}: shem call ticker <Tab>`)
    assert.deepEqual(await capture("shem call counter '{\"start\":0}' ", env), methods, `${shell}: shem call counter '{"start":0}' <Tab>`)
    assert.deepEqual(await capture(`shem call --app ${appPath} counter '{"start":0}' a`), ["add"], `${shell}: the module from --app on the line`)
    assert.deepEqual(await capture("shem describe ticker ", env), ["count", "stopAt"], `${shell}: shem describe ticker <Tab>`)
    assert.deepEqual(await capture("shem list ", env), ["counter", "ticker"], `${shell}: shem list <Tab>`)
    assert.deepEqual(await capture("shem call --target prod ticker "), ["null"], `${shell}: the module from a named target's app (--target)`)
    assert.deepEqual(await capture("shem call ticker ", { SHEM_TARGET: "prod" }), ["null"], `${shell}: the module from $SHEM_TARGET's app`)
  }
  ok("COMP7 targets complete from the module (--app, --target, $SHEM_APP, $SHEM_TARGET), actors and fn/ names, null for a singleton's key, then the actor's methods; in process, in bash and in zsh")

  // ---------------------------------------------------------------- COMP8 the Layer unbuilt, failures silent, no request
  const slow = join(play, "slow.mjs")
  writeFileSync(slow, "await new Promise((r) => setTimeout(r, 5000))\nexport default 1\n")
  const syntax = join(play, "syntax.mjs")
  writeFileSync(syntax, "export default (\n")
  const quiet = async (args: ReadonlyArray<string>, what: string, env: Record<string, string> = {}) => {
    const started = Date.now()
    const r = await exec(process.execPath, [bin, "__complete", ...args], { cwd: play, env })
    assert.deepEqual([r.code, r.out, r.err], [0, "", ""], `${what}: nothing offered, nothing printed, exit 0`)
    return Date.now() - started
  }
  const broken = await exec(process.execPath, [bin, "__complete", "--app", brokenLayer, "call", ""], { cwd: play })
  assert.deepEqual([broken.code, broken.out, broken.err], [0, "fn/ping\n", ""], "a module whose Layer fails still completes (its Layer is not built)")
  await quiet(["--app", notAnApp, "call", ""], "a module that is no application")
  await quiet(["--app", join(play, "missing.js"), "call", ""], "a module that is not there")
  await quiet(["--app", syntax, "call", ""], "a module that does not parse")
  await quiet(["call", ""], "no module")
  await quiet(["call", ""], "$SHEM_APP naming a module that does not load", { SHEM_APP: syntax })
  const took = await quiet(["--app", slow, "call", ""], "a module that takes 5 seconds to load")
  assert.ok(took < 3000, `a module that takes 5 seconds to load: given up on after the limit (${took} ms)`)
  assert.deepEqual(await bash(`shem call --app ${notAnApp} `), [], "bash: nothing for a module that is no application")
  assert.deepEqual(await zsh(`shem call --app ${syntax} `), [], "zsh: nothing for a module that does not parse")
  let requests = 0
  const server = createServer((_, res) => { requests++; res.end("{}") })
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await quiet(["--url", base, "call", ""], "--url and no module")
  const withUrl = await exec(process.execPath, [bin, "__complete", "--url", base, "--app", appPath, "call", "c"], { cwd: play })
  assert.deepEqual([withUrl.code, withUrl.out, withUrl.err], [0, ["counter", "ticker", ...fns].join("\n") + "\n", ""], "--url and a module: the module's definitions")
  assert.deepEqual(await bash(`shem call --url ${base} `), [], "bash: --url and no module")
  server.close()
  assert.equal(requests, 0, "no request is sent")
  ok("COMP8 a module whose Layer fails completes; one that does not load, or not in time, offers and prints nothing; nothing is sent with --url")
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
