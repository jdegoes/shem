#!/usr/bin/env node
// shem <command> [options]: a Shem application's actors and functions from a shell; see src/shem/Cli.ts.
import { main } from "../dist/src/shem/Cli.js"

// a reader that stops early (`| head`) is not an error
process.stdout.on("error", (e) => { if (e.code === "EPIPE") process.exit(process.exitCode ?? 0); else throw e })
main()
