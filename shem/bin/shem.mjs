#!/usr/bin/env node
// shem run <module> <actor> <key> <method> [argument]: see src/shem/Cli.ts.
import { pathToFileURL } from "node:url"
import { resolve } from "node:path"
import { main } from "../dist/src/shem/Cli.js"

// a reader that stops early (`| head`) is not an error
process.stdout.on("error", (e) => { if (e.code === "EPIPE") process.exit(process.exitCode ?? 0); else throw e })
process.exitCode = await main(process.argv.slice(2), (module) => import(pathToFileURL(resolve(module)).href))
