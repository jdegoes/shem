/**
 * The `shem` command tree, assembled from `commands`, and how it runs (`run`, `main`). `Cli.ts` is the public
 * entry and re-exports from here; the modules of `cli/`:
 *
 *     root.ts       this: the command tree, `run`, `main`, the Node layer
 *     call.ts trigger.ts submit.ts attach.ts cancel.ts timers.ts create.ts actors.ts methods.ts modes.ts inspect.ts calls.ts events.ts history.ts console.ts list.ts describe.ts schema.ts serve.ts dev.ts restart.ts try.ts check.ts init.ts
 *     doctor.ts mcp.ts output-schema.ts skill.ts
 *                   one command each (call and trigger share `send.ts`; try generates with `shapes.ts`; init writes `templates.ts`;
 *                   check runs another command through `run`, given as `Nested`)
 *     versions.ts   the application in a process of its own behind serve's and dev's port, and the restart route
 *     deploy.ts     `shem deploy cloudflare` (shem-cloudflare's deployer runs Wrangler) and `shem deploy golem` (shem-golem's
 *                   deploy script), golem-deploy.ts its golem.yaml reader and the deploy's report
 *     deployments.ts rollback.ts
 *                   `shem deployments cloudflare` and `shem rollback cloudflare` (the deployer's history, Wrangler's)
 *     targets.ts    `shem targets`, and the named targets (shem.json) that --target picks: lookup, ${NAME}, deploy's record
 *     completion.ts `shem completion <shell>`, a script made from the tree; `shem __complete`, a target's candidates
 *     help.ts       `shem help [command]`, and how help and usage mistakes are written
 *     shared.ts     the flags every command shares (--app, --provider, --golem-server, --url, --header, --target)
 *     app.ts        `Cli.app`, its two forms (nothing Node's: cloudflare-local bundles it into a Worker)
 *     module.ts     the module lookup (--app, $SHEM_APP, package.json) and loading
 *     provider.ts   --provider: the choice, the module's form found, memory and sqlite started, the providers'
 *                   packages' launchers (cloudflare-local, golem-local), one serve per store
 *     transport.ts  the requests: in process (the Layer, then `Http.handler`) or over --url (fetch)
 *     shapes.ts     try's arguments: a Schema's shape classes, and values generated from it (Effect's Arbitrary)
 *     args.ts       the words: keys, argument sources (JSON, @file, @-, pairs), targets; shared arguments and flags
 *     output.ts     stdout and stderr, a terminal's indented JSON, NDJSON streams, 404 hints
 *     exit.ts       the exit code a status gives
 *     errors.ts     `Done` (an exit code other than 0), `mistake` (exit 2), `say` (Shem's own stderr lines, JSON with --json)
 *     outputs.ts    every command's stdout and stderr lines as Schemas (`shem output-schema`), which the tests check
 *     version.ts    Shem's version
 *
 * To add a command: write `cli/<name>.ts` exporting a `Command.make("<name>", ...)` (its handler reads the shared
 * flags with `yield* root` from `shared.ts`, finds the application with `whereOf`, sends with `exchange` and writes
 * with `answer`, or prints with `Console`; its own stderr lines with `say`), then add it to `commands` below and its outputs
 * to `OUTPUTS` in `outputs.ts` (its stdout's Schema with --json, or always): the build fails without the entry, and
 * test/cli.ts fails when a line it writes matches none; and a line for it in Shem's skill (skills/shem/SKILL.md): test/cli-skill.ts
 * fails when the skill does not mention it. Golem bundles shem: nothing outside
 * `Cli.ts` and `cli/` may import these modules.
 */
import { Cause, Console, Effect, Exit, Layer, Logger, Option, Stdio } from "effect"
import { Command } from "effect/cli"
import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner"
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem"
import * as NodePath from "@effect/platform-node-shared/NodePath"
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime"
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio"
import * as NodeTerminal from "@effect/platform-node-shared/NodeTerminal"
import type { App } from "./app.js"
import { Application } from "./module.js"
import { actors } from "./actors.js"
import { methods } from "./methods.js"
import { modes } from "./modes.js"
import { inspect } from "./inspect.js"
import { calls } from "./calls.js"
import { events } from "./events.js"
import { history } from "./history.js"
import { attach } from "./attach.js"
import { cancel } from "./cancel.js"
import { timers } from "./timers.js"
import { call } from "./call.js"
import { check, Nested } from "./check.js"
import { complete, completion, Tree } from "./completion.js"
import { consoleCommand } from "./console.js"
import { create } from "./create.js"
import { deploy } from "./deploy.js"
import { deployments } from "./deployments.js"
import { describe } from "./describe.js"
import { doctor } from "./doctor.js"
import { dev } from "./dev.js"
import { asksJson, Done, JsonMessages, prettyCause, say, stderrLogger, warningsAsMessages } from "./errors.js"
import { config, helpArgs } from "./help.js"
import { init } from "./init.js"
import { list } from "./list.js"
import { mcp } from "./mcp.js"
import { outputSchemaCommand } from "./output-schema.js"
import type { Named } from "./outputs.js"
import { schema } from "./schema.js"
import { servedUntilStopped, serve } from "./serve.js"
import { skill } from "./skill.js"
import { restart } from "./restart.js"
import { rollback } from "./rollback.js"
import { root } from "./shared.js"
import { submit } from "./submit.js"
import { targets } from "./targets.js"
import { trigger } from "./trigger.js"
import { tryCommand } from "./try.js"
import { version } from "./version.js"
import { JSON_MESSAGES } from "./versions.js"

/** The commands, in the order help lists them: one line each. */
const commands = [call, trigger, submit, attach, cancel, timers, create, actors, methods, modes, inspect, calls, events, history, consoleCommand, list, describe, schema, tryCommand, check, targets, serve, dev, restart, deploy, deployments, rollback, init, doctor, mcp, completion, outputSchemaCommand, skill] as const
/** Every command has its outputs in `OUTPUTS` (outputs.ts): a command without an entry fails here, at compile time. */
export const commandNames: ReadonlyArray<Named> = commands.map((c) => c.name) satisfies ReadonlyArray<Named>

/** The root: its shared flags, a description holding the forms, and the commands. */
const shem = root.pipe(
  Command.withDescription([
    "Calls a Shem application's actors and functions over its HTTP surface: in process, or a deployment (--url).",
    "",
    "target:    <actor> <key> <method>, or fn/<name>",
    "key:       JSON, the constructor's argument ('{\"start\":0}', '\"alice\"'); null, a singleton; arg:... create:...",
    "argument:  one JSON word, @file, @- (stdin), or pairs: text=hi by:=2 (= a string, := JSON)",
    "output:    the answer on stdout, a stream as {\"element\":...}, then {\"result\":...}; errors on stderr",
    "exit:      0 done, 1 the call failed, 2 a usage mistake, 3 no application answered, 4 not authorized, 5 not supported here",
    "json:      --json: a command's document on stdout, and shem's own stderr lines as JSON (shem output-schema has every shape)"
  ].join("\n")),
  Command.withExamples([
    { command: "shem call counter '{\"start\":0}' add by:=2", description: "an actor's method, its argument {\"by\":2}" },
    { command: "shem call fn/greet name=Ada", description: "a function" },
    { command: "shem submit counter '{\"start\":0}' next | shem attach @-", description: "submit, then wait for the result" },
    { command: "shem list counter --json", description: "an actor's methods, with JSON Schemas" },
    { command: "shem describe counter add", description: "a method in full: an example argument, and the lines that call it" }
  ]),
  Command.withSubcommands(commands))

/** The command tree (its commands' names and subcommands: test/cli-output.ts checks each has its outputs). */
export const tree = shem

/** Effect's Node services that `Command.run` needs, from `@effect/platform-node-shared` (see `Cli.ts`'s header). */
export const layer: Layer.Layer<Command.Environment> = NodeChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, NodeStdio.layer, NodeTerminal.layer)))

/**
 * The command line `args` (without `shem` itself), run; its exit code. Output goes through `Console` (stdout and
 * stderr), stdin and whether stdout is a terminal through `Stdio`, the environment (`$SHEM_APP`, `$SHEM_URL`)
 * through the `ConfigProvider`: each a service a test provides. `app` stands for the module (no module is loaded).
 *
 *     const code = yield* Cli.run(["call", "counter", "null", "next"], { app }).pipe(Effect.provide(Cli.layer))
 *
 * Shem's own stderr lines are JSON with `--json` (or `json`: a version a front started, `$SHEM_JSON_MESSAGES`).
 */
export const run = (args: ReadonlyArray<string>, options?: { readonly app?: App; readonly json?: boolean }): Effect.Effect<number, never, Command.Environment> =>
  (args[0] === "__complete" ? complete(shem, args.slice(1)) : Command.runWith(shem, { version })(helpArgs(args))).pipe(
    Effect.as(0),
    // (a CliError, effect/cli's own: a usage mistake, its error already on stderr)
    Effect.catch((e) => Effect.succeed(e instanceof Done ? e.code : 2)),
    // (anything unforeseen, a defect, said on stderr, never stdout's: stdout is only ever an answer; an interruption, a
    // signal, stays one)
    Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) as never
      : Effect.as(say("unexpected", `failed unexpectedly: ${prettyCause(cause)}`), 1)),
    // (every log, a provider's defect too, to stderr as Shem's own lines: stdout is only ever an answer)
    (self) => Console.consoleWith((console) => Effect.provideService(self, Logger.CurrentLoggers, new Set([stderrLogger(asksJson(args) || options?.json === true, console)]))),
    Effect.provide(config),
    Effect.provideService(Tree, shem),
    Effect.provideService(Nested, { args, run }),
    Effect.provideService(Application, options?.app === undefined ? Option.none() : Option.some(options.app)),
    Effect.provideService(JsonMessages, asksJson(args) || options?.json === true))

/** The `shem` command: `run` over the process's arguments, on Node. Its exit code is set, not exited with, so stdout
 *  drains first (a signal, Ctrl-C, exits at once: 130; but 0 for `serve`, whose normal end a signal is). `shem
 *  __complete` exits once stdout drains: a module it loaded (or is still loading, past the limit) may hold the process
 *  open. */
export const main = (): void => {
  // (with --json, Node's own warnings as Messages: every stderr line has a shape, ticket 289)
  if (asksJson(process.argv.slice(2)) || process.env[JSON_MESSAGES] === "1") warningsAsMessages()
  mainRun()
}
const mainRun = (): void => NodeRuntime.runMain(
  Effect.flatMap(Effect.service(Stdio.Stdio), (s) => Effect.flatMap(s.args, (args) => run(args, { json: process.env[JSON_MESSAGES] === "1" }))).pipe(Effect.provide(layer)),
  { disableErrorReporting: false, teardown: (exit, onExit) => {
    if (Exit.isSuccess(exit) && process.argv[2] === "__complete") { process.stdout.write("", () => process.exit(0)); return }
    if (Exit.isSuccess(exit)) { process.exitCode = exit.value as number; onExit(0); return }
    onExit(Exit.hasInterrupts(exit) ? (servedUntilStopped() ? 0 : 130) : 1)
  } })
