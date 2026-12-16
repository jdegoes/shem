// A `yield*` in `Effect.gen` whose effect fails or is interrupted abandons the generator: the fiber never resumes
// it, so a JavaScript `finally` around that `yield*` does not run, and a `catch` does not catch the failure. The
// cleanup that must happen belongs to Effect: `Effect.ensuring`, `Effect.onExit`, `Effect.acquireRelease`. This pins
// both, then checks test/gen-try-gate.mjs, the gate `npm test` runs on src and test (it fails on such a `try`
// unless the line says `// gen-try: <reason>`), and its mutant: one of the sites it found, put back, fails it.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Fiber } from "effect"

const ok = (name: string) => console.log(`ok - ${name}`)

// (dist/test/gen-try.js: the package is two folders up)
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
type Site = { readonly line: number; readonly column: number; readonly why: string }
const gate = (await import(join(root, "test", "gen-try-gate.mjs"))) as {
  readonly scanText: (text: string, fileName?: string) => ReadonlyArray<Site>
  readonly scanPaths: (paths: ReadonlyArray<string>) => ReadonlyArray<Site & { readonly file: string }>
}

// The yielded effects: one that fails, one that dies, one that waits forever (interrupted below).
const how = {
  fails: Effect.fail("boom"),
  dies: Effect.die("boom"),
  "is interrupted": Effect.never
} as const
type How = keyof typeof how

/** Runs `body` (given a flag to raise in its cleanup) to its end: interrupted after a moment for `Effect.never`. */
const run = (body: (cleaned: { done: boolean }) => Effect.Effect<unknown, unknown>, which: How) => Effect.gen(function* () {
  const cleaned = { done: false }
  const fiber = yield* Effect.forkChild(body(cleaned))
  if (which === "is interrupted") { yield* Effect.sleep("20 millis"); yield* Fiber.interrupt(fiber) }
  const exit = yield* Fiber.await(fiber)
  return { exit, cleaned: cleaned.done }
})

const program = Effect.gen(function* () {
  for (const which of Object.keys(how) as Array<How>) {
    const effect: Effect.Effect<never, unknown> = how[which]
    // the bug: a `finally` (and a `catch`) around the failed `yield*` does not run
    let caught = false
    const js = yield* run((cleaned) => Effect.gen(function* () {
      try { yield* effect } catch { caught = true } finally { cleaned.done = true }   // gen-try: the behaviour this pins
    }), which)
    assert.ok(Exit.isFailure(js.exit), `the yielded effect that ${which} ended the generator's effect`)
    assert.equal(js.cleaned, false, `a finally ran when the yielded effect ${which}: Effect's generators changed, see test/gen-try-gate.mjs`)
    assert.equal(caught, false, `a catch caught it when the yielded effect ${which}`)
    ok(`a finally around a yield* does not run, nor a catch catch, when the yielded effect ${which}`)
    // the fixes: each runs its cleanup
    const ensuring = yield* run((cleaned) => effect.pipe(Effect.ensuring(Effect.sync(() => { cleaned.done = true }))), which)
    const onExit = yield* run((cleaned) => effect.pipe(Effect.onExit(() => Effect.sync(() => { cleaned.done = true }))), which)
    const acquireRelease = yield* run((cleaned) => Effect.scoped(Effect.gen(function* () {
      yield* Effect.acquireRelease(Effect.void, () => Effect.sync(() => { cleaned.done = true }))
      yield* effect
    })), which)
    assert.deepEqual({ ensuring: ensuring.cleaned, onExit: onExit.cleaned, acquireRelease: acquireRelease.cleaned }, { ensuring: true, onExit: true, acquireRelease: true })
    ok(`Effect.ensuring, Effect.onExit and Effect.acquireRelease run their cleanup when the yielded effect ${which}`)
  }
})

await Effect.runPromise(program)

// ---- the gate
const flagged = (text: string) => gate.scanText(text).map((s) => s.why)
assert.deepEqual(flagged("const f = function* () { try { yield* x } finally { done() } }"), ["finally around a yield*"])
assert.deepEqual(flagged("const f = function* () { try { yield* x } catch { done() } }"), ["catch around a yield*"])
assert.deepEqual(flagged("const f = function* () { try { a() } catch { yield* x } finally { done() } }"), ["finally after a catch that yields*"])
ok("the gen-try gate flags a finally or catch around a yield* in a generator, and a finally after a catch that yields*")
assert.deepEqual(flagged([
  "const sync = function* () { try { JSON.parse(s) } catch { return yield* fail() } }",              // only synchronous code in the try
  "const nested = function* () { try { run(function* () { yield* x }) } finally { done() } }",       // the yield* is another generator's
  "const notGen = async () => { try { await x } finally { done() } }",                                // not a generator
  "const justified = function* () {\n  // gen-try: the yield* cannot fail\n  try { yield* x } finally { done() }\n}",
  "const sameLine = function* () { try { yield* x } finally { done() } }   // gen-try: the yield* cannot fail"
].join("\n")), [])
ok("the gen-try gate passes synchronous try blocks, another function's yield*, async functions and a try justified by // gen-try: <reason>")
assert.deepEqual(flagged("const f = function* () {\n  // gen-try:\n  try { yield* x } finally { done() }\n}"), ["finally around a yield*"])
ok("the gen-try gate takes no justification without a reason")
// the tree as it is passes; the mutant: one of the sites it found (test/adversarial57.ts) put back as it was fails it
assert.deepEqual(gate.scanPaths([join(root, "src"), join(root, "test")]), [], "the gen-try gate fails on shem's own src or test")
const site = join(root, "test", "adversarial57.ts")
const fixed = readFileSync(site, "utf8")
const fix = "  // (restored by Effect.ensuring, not a `finally`: a failed or interrupted `yield*` skips a generator's `finally`)\n  yield* (Effect.gen(function* () {"
assert.equal(fixed.split(fix).length, 2, "the mutant's site in test/adversarial57.ts changed: update this mutant")
const mutant = fixed.replace(fix, "  try {\n  yield* (Effect.gen(function* () {")
  .replace("    .pipe(Effect.ensuring(Effect.sync(() => { Object.assign(console, orig) })))", "  } finally { Object.assign(console, orig) }")
assert.deepEqual(gate.scanText(mutant, site).map((s) => s.why), ["finally around a yield*"], "the gen-try gate passed its mutant")
ok("the gen-try gate passes shem's src and test, and fails its mutant (a fixed site put back)")
