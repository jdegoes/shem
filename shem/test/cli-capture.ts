// `Cli.run` in this process, its output captured: stdout and stderr apart (a `Console` of the test's own), stdin and
// whether stdout is a terminal given (`Stdio`), and the environment given (`ConfigProvider`), so `$SHEM_APP` and
// `$SHEM_URL` are only what the test sets. Everything else is `Cli.layer`, Effect's Node services. Every run's lines
// are checked against `shem output-schema` (ticket 79): a line its command's entry does not describe fails the test.
import { ConfigProvider, Console, Effect, Stdio, Stream } from "effect"
import * as Cli from "../src/shem/Cli.js"
import { assertOutput } from "./properties/output-check.js"

export interface Captured { readonly code: number; readonly out: ReadonlyArray<string>; readonly err: ReadonlyArray<string> }
export interface CaptureOptions {
  readonly app?: Cli.App
  /** Whether stdout is a terminal (default: not, as in a pipe). */
  readonly isTTY?: boolean
  /** Whether stdin is a terminal (default: not). */
  readonly stdinIsTTY?: boolean
  /** Whether stderr is a terminal (default: not). */
  readonly stderrIsTTY?: boolean
  /** What stdin holds (default: nothing). */
  readonly stdin?: string
  /** The environment (default: empty). */
  readonly env?: Record<string, string>
  /** What answers is not Shem (a test's stand-in server answering what no Shem router would): its bodies, which the
   *  command passes on, are not checked against `shem output-schema`. */
  readonly notShem?: boolean
}
/** shem output-schema's document, made once. */
export const outputDocument = Cli.outputSchema()
/** A run's lines checked against its command's entry in `shem output-schema` (thrown: an Error naming each line that
 *  matches no shape); the run, unchanged. */
export const checked = <A extends Captured>(args: ReadonlyArray<string>, got: A, options: { readonly tty?: boolean; readonly notShem?: boolean } = {}): A => {
  if (options.notShem !== true) assertOutput(outputDocument, args, got, { tty: options.tty ?? false })
  return got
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
    stderrIsTerminal: Effect.succeed(options.stderrIsTTY ?? false),
    stdin: options.stdin === undefined ? Stream.empty : Stream.make(new TextEncoder().encode(options.stdin))
  })
  const code = yield* Cli.run(args, options.app === undefined ? {} : { app: options.app }).pipe(
    Effect.provide(stdio),
    Effect.provide(Cli.layer),
    Effect.provideService(Console.Console, capturing(out, err)),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: options.env ?? {} })))
  return checked(args, { code, out, err }, { tty: options.isTTY ?? false, notShem: options.notShem ?? false })
})
/** A long-running command's stderr (serve, dev), checked against its entry (each line, thrown if one matches no shape),
 *  and shown as text: each of Shem's own JSON lines (--json) as `shem: <text>`, the rest as they are. */
export const shownText = (args: ReadonlyArray<string>, out: string, err: string): string => {
  const lines = (t: string) => t === "" ? [] : t.replace(/\n$/, "").split("\n")
  checked(args, { code: 0, out: lines(out), err: lines(err) })
  return err.split("\n").map((l) => {
    if (!l.startsWith("{\"shem\":")) return l
    // (a line still arriving is shown as it is)
    const o = (() => { try { return JSON.parse(l) as { shem?: unknown } } catch { return undefined } })()
    return typeof o?.shem === "string" ? `shem: ${o.shem}` : l
  }).join("\n")
}
/** The same, as a Promise. */
export const capturedPromise = (args: ReadonlyArray<string>, options: CaptureOptions = {}): Promise<Captured> => Effect.runPromise(captured(args, options))
