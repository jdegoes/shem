// An application module for `shem mcp` (test/cli-mcp.ts runs it): test/cli-app.ts's actors and functions, with a
// function that dies (a defect), one that runs until interrupted, and a Layer whose scope's close is seen. Each is
// noted, one line each, in the file `$SHEM_MCP_MARK`: "hang started", "hang interrupted", "scope closed".
import { appendFileSync } from "node:fs"
import { Effect, Layer, Schema } from "effect"
import { Fn } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"
import { Boom, Counter, Countdown, Double, env, Greet, Ticker, Whose } from "./cli-app.js"

const note = (line: string) => Effect.sync(() => { const mark = process.env.SHEM_MCP_MARK; if (mark !== undefined) appendFileSync(mark, `${line}\n`) })

export const Crash = Fn.define("crash", { result: Schema.String })
const crash = Fn.implement(Crash)(() => Effect.die(new Error("kaboom")))
export const Hang = Fn.define("hang", { result: Schema.String })
const hang = Fn.implement(Hang)(() => note("hang started").pipe(Effect.andThen(Effect.never), Effect.onInterrupt(() => note("hang interrupted"))))
const closed = Layer.effectDiscard(Effect.addFinalizer(() => note("scope closed")))

export default Cli.app([Counter, Ticker, Greet, Boom, Countdown, Double, Whose, Crash, Hang], Layer.mergeAll(env, crash, hang, closed))
