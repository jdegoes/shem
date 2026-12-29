/**
 * A suite that runs out of work unfinished fails by name (ticket 295, flue's guard of ticket 143 shared). A suite run
 * as `main().then(() => process.exit(0), ...)` whose check waits on what never comes (a `Deferred`, a stream's take, a
 * fiber's join, with no timer or I/O pending) leaves Node nothing to do, and Node would exit 0 with the run unfinished.
 * Node says so first (`beforeExit`, which an exit the suite calls itself never raises): the suite then fails, naming
 * the check after the last one that passed (the last `ok - <name>` line it wrote), and exits 1.
 *
 *     import { guardUnfinished } from "./unfinished.js"
 *     guardUnfinished("flue")
 *
 * Call it once, at the top of a suite that ends by `process.exit` (never in a module a suite imports, nor in a
 * program that ends by running out of work on purpose). test/unfinished-check.mjs checks every suite that calls it.
 */
export const guardUnfinished = (suite: string): void => {
  let passed = "none"
  // (the last check passed, as the suite wrote it: every write to stdout read for `ok - ` lines, so a check printed by
  // `console.log`, a helper or `process.stdout.write` counts alike)
  const write = process.stdout.write.bind(process.stdout) as (chunk: unknown, ...rest: Array<unknown>) => boolean
  process.stdout.write = ((chunk: unknown, ...rest: Array<unknown>) => {
    const text = typeof chunk === "string" ? chunk : chunk instanceof Uint8Array ? Buffer.from(chunk).toString("utf8") : ""
    for (const line of text.split("\n")) { const m = /^ok - (.+)$/.exec(line); if (m !== null) passed = m[1]!.trim() }
    return write(chunk, ...rest)
  }) as typeof process.stdout.write
  process.on("beforeExit", () => {
    write(`not ok - ${suite}: the check after "${passed}" never ended (the process ran out of work with the run unfinished)\n`)
    process.exit(1)
  })
}
