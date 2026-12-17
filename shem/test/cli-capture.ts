// `Cli.run` in this process, its output captured: stdout and stderr apart (a `Console` of the test's own), stdin and
// whether stdout is a terminal given (`Stdio`), and the environment given (`ConfigProvider`), so `$SHEM_APP` and
// `$SHEM_URL` are only what the test sets. Everything else is `Cli.layer`, Effect's Node services.
import { ConfigProvider, Console, Effect, Stdio, Stream } from "effect"
import * as Cli from "../src/shem/Cli.js"

export interface Captured { readonly code: number; readonly out: ReadonlyArray<string>; readonly err: ReadonlyArray<string> }
export interface CaptureOptions {
  readonly app?: Cli.App
  /** Whether stdout is a terminal (default: not, as in a pipe). */
  readonly isTTY?: boolean
  /** Whether stdin is a terminal (default: not). */
  readonly stdinIsTTY?: boolean
  /** What stdin holds (default: nothing). */
  readonly stdin?: string
  /** The environment (default: empty). */
  readonly env?: Record<string, string>
}
/** A Console writing to two arrays, each entry split into its lines. */
const capturing = (out: Array<string>, err: Array<string>): Console.Console => {
  const write = (to: Array<string>) => (...args: ReadonlyArray<unknown>) => { to.push(...args.map(String).join(" ").split("\n")) }
  return { ...globalThis.console, log: write(out), info: write(out), error: write(err), warn: write(err) } as unknown as Console.Console
}
/** The command line `args` run in process: its exit code, stdout's lines and stderr's. */
export const captured = (args: ReadonlyArray<string>, options: CaptureOptions = {}): Effect.Effect<Captured> => Effect.gen(function* () {
  const out: Array<string> = [], err: Array<string> = []
  const stdio = Stdio.layerTest({
    args: Effect.succeed(args),
    stdoutIsTerminal: Effect.succeed(options.isTTY ?? false),
    stdinIsTerminal: Effect.succeed(options.stdinIsTTY ?? false),
    stdin: options.stdin === undefined ? Stream.empty : Stream.make(new TextEncoder().encode(options.stdin))
  })
  const code = yield* Cli.run(args, options.app === undefined ? {} : { app: options.app }).pipe(
    Effect.provide(stdio),
    Effect.provide(Cli.layer),
    Effect.provideService(Console.Console, capturing(out, err)),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: options.env ?? {} })))
  return { code, out, err }
})
/** The same, as a Promise. */
export const capturedPromise = (args: ReadonlyArray<string>, options: CaptureOptions = {}): Promise<Captured> => Effect.runPromise(captured(args, options))
