// An application module whose implementation imports a Node-only module (`node:child_process`), which a Worker does
// not have: `shem --provider cloudflare-local` cannot bundle it (test/cli-local.mjs), and says so naming the import.
/// <reference types="node" />
import { execFileSync } from "node:child_process"
import { Effect, Schema } from "effect"
import { Fn } from "shem"
import * as Cli from "shem/cli"

export const Uname = Fn.define("uname", { result: Schema.String })
const uname = Fn.implement(Uname)(() => Effect.sync(() => execFileSync("uname").toString().trim()))
export default Cli.app([Uname], uname)
