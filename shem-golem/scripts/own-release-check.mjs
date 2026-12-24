// Decision 707's released mark, offline: src/shem-golem.ts's own-promise code (from `type OwnAwait` to `releaseOwn`,
// its text as it is) run with the real Effect library, Golem's promise host calls stubbed. The case: a promise held for
// an await not yet begun (the run's cancel await, forked), released (`releaseOne`) with a completion that fails (G52),
// then the await begins: it ends at once, interrupted, and asks the host nothing. Without the mark it would await,
// uninterruptibly, a promise nothing completes: a hang. Also: the same with the completion succeeding; and an await
// begun before the release, which the release completes and joins. Mutant `released-unchecked` (awaitOwn's check of
// the mark dropped, as receipt-retention-mutants.mjs makes it live) is caught by the first case.
//   node scripts/own-release-check.mjs [--mutants]
import { readFileSync } from "node:fs"
import ts from "typescript"
import { Effect, Exit, Fiber, Deferred, Cause } from "effect"

const SRC = readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8")
const block = (src) => {
  const from = src.indexOf("  type OwnAwait = "), end = src.indexOf("\n  })\n", src.indexOf("  const releaseOwn = ")) + "\n  })\n".length
  if (from < 0 || end < from) throw new Error("the own-promise code (type OwnAwait to releaseOwn) not found in src/shem-golem.ts")
  return src.slice(from, end)
}
/** The code under test, made a function of its host: `Agents.Promises` and the helpers it names. */
const load = (src) => {
  const js = ts.transpileModule(`${block(src)}\nreturn { ownPromises, awaitOwn, holdOwn, releaseOne, releaseOwn }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  return (Agents) => new Function("Effect", "Exit", "Fiber", "Deferred", "Cause", "Agents", "toJson", "bytes", "text", js)(
    Effect, Exit, Fiber, Deferred, Cause, Agents, (v) => JSON.stringify(v, (_k, x) => typeof x === "bigint" ? String(x) : x),
    (s) => new TextEncoder().encode(s), (b) => new TextDecoder().decode(b))
}
/** A host whose promises complete as `completes` says; `awaits` counts the awaits asked of it. An await of a promise
 *  never completed never returns. */
const hostOf = (completes) => {
  const done = new Map(), waiting = new Map(), h = { awaits: 0 }
  h.Agents = { Promises: {
    await: (p) => Effect.callback((resume) => {
      h.awaits++
      const k = String(p.oplogIdx)
      if (done.has(k)) resume(Effect.succeed(done.get(k)))
      else waiting.set(k, (b) => resume(Effect.succeed(b)))
    }),
    complete: (p, b) => {
      if (!completes) return Effect.fail(new Error("complete_promise failed (stubbed, G52)"))
      const k = String(p.oplogIdx)
      done.set(k, b); waiting.get(k)?.(b)
      return Effect.succeed(true)
    }
  } }
  return h
}
const within = (ms, e) => Effect.timeoutOrElse(e, { duration: ms, orElse: () => Effect.succeed("timed out") })
const P = { oplogIdx: 7n }
const cases = (src) => {
  const run = (completes, body) => { const h = hostOf(completes), m = load(src)(h.Agents); return Effect.runPromise(body(m, h)).then((r) => ({ ...r, awaits: h.awaits })) }
  // (held, released with a failed completion, then the await begins)
  const late = (completes) => run(completes, (m) => Effect.gen(function* () {
    const own = m.ownPromises()
    m.holdOwn(own, P)
    yield* m.releaseOne(own, P)
    const canceller = yield* Effect.forkDetach(m.awaitOwn(own, P))
    const ended = yield* within(1000, Fiber.await(canceller))
    return { ended: ended === "timed out" ? "timed out" : Exit.hasInterrupts(ended) ? "interrupted" : "returned" }
  }))
  // (an await begun first, then released: completed and joined)
  const first = () => run(true, (m) => Effect.gen(function* () {
    const own = m.ownPromises()
    m.holdOwn(own, P)
    const canceller = yield* Effect.forkDetach(m.awaitOwn(own, P))
    yield* Effect.yieldNow
    yield* m.releaseOne(own, P)
    const ended = yield* within(1000, Fiber.await(canceller))
    return { ended: ended === "timed out" ? "timed out" : Exit.hasInterrupts(ended) ? "interrupted" : "returned" }
  }))
  return Promise.all([late(false), late(true), first()]).then(([failed, ok, begun]) => [
    [`an await begun after its release whose completion failed ends at once, the host not asked (${failed.ended}, ${failed.awaits} awaits)`, failed.ended === "interrupted" && failed.awaits === 0],
    [`an await begun after its release whose completion succeeded ends at once, the host not asked (${ok.ended}, ${ok.awaits} awaits)`, ok.ended === "interrupted" && ok.awaits === 0],
    [`an await begun before its release is completed and joined (${begun.ended}, ${begun.awaits} awaits)`, begun.ended === "interrupted" && begun.awaits === 1]
  ])
}
let failed = false
const got = await cases(SRC)
const bad = got.filter(([, held]) => !held)
if (bad.length === 0) console.log(`ok - own-release-mark: ${got.map(([n]) => n).join("; ")}`)
else { failed = true; console.log(`not ok - own-release-mark: ${bad.map(([n]) => n).join("; ")}`) }
if (process.argv.includes("--mutants")) {
  const from = "    if (own.closed || own.releasedKeys.has(k)) return Effect.interrupt\n", to = "    if (own.closed) return Effect.interrupt\n"
  if (SRC.split(from).length !== 2) { failed = true; console.log("not ok - own-release-mark mutant released-unchecked: it does not apply (src/shem-golem.ts changed)") }
  else {
    const m = (await cases(SRC.replace(from, to))).filter(([, held]) => !held)
    if (m.length > 0) console.log(`ok - own-release-mark mutant released-unchecked caught: ${m[0][0]}`)
    else { failed = true; console.log("not ok - own-release-mark mutant released-unchecked: not caught") }
  }
}
process.exit(failed ? 1 : 0)
