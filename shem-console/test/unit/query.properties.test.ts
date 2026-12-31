// Ticket 199, unit (properties): the query language over generated input, by class (test/unit/generators.ts: each
// operator, each value type, the connectives and their precedence, a deep query at the bound, and each kind of
// malformed input), never random-uniform. `Story.check` types each generated query into the query bar:
// - over generated ASTs, print then parse is the identity, the canonical text is stable (canonical of its own parse
//   is itself) and the same for any order of terms and values;
// - over malformed input, the error points into the token that is wrong, and the rows are the query's before it;
// - every class is generated (coverage), and a generator missing one is caught.
// A short budget under npm test; the full one under npm run properties (SHEM_CONSOLE_FULL=1).
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Schema } from "effect"
import { Story } from "effect/ui/testing"
import { LoadQueryPage, QueryBarLogic, QueryBarMessage, queryBarScreen } from "../../src/core/query-bar.ts"
import { canonical, parse, print, type Query, runnable } from "../../src/core/query.ts"
import { arbitrary, coverage, dropping, enumerate, type Malformed, malformed, missing, queries } from "./generators.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const runs = FULL ? 3000 : 150
// (no types: a `type:` value is any word here, as the grammar has it; the connection's types are checked in query.test.ts)
const props = { types: [] as Array<string>, active: true, rows: 5, width: 100 }
/** The page read: one order, answering whatever read was asked. */
const page = (args: { readonly types: ReadonlyArray<string>; readonly detail: boolean; readonly limit: number }) => Arbitrary.map(Arbitrary.schema(Schema.Literal(0)), () =>
  QueryBarMessage.LoadedPage({ args: { ...args, types: [...args.types] }, rows: [{ type: "order", key: "create:o1", turn: 2, detail: { state: { total: 5 }, mode: null } }], more: true }))

/** `q` with its terms and each term's values in another order (a rotation by `n`). */
const shuffled = (q: Query, n: number): Query => {
  const rot = <A>(xs: ReadonlyArray<A>) => xs.length === 0 ? xs : [...xs.slice(n % xs.length), ...xs.slice(0, n % xs.length)]
  return { terms: rot(q.terms).map((t) => ({ ...t, values: rot(t.values) as unknown as typeof t.values })) }
}

describe("the query language, over generated input", () => {
  it("the generators reach every class at a breadth of four, and a mutant is caught", () => {
    coverage(queries, enumerate(queries, 4))
    coverage(malformed, enumerate(malformed, 4))
    assert.deepStrictEqual(missing(dropping(queries, "precedence", "and"), enumerate(dropping(queries, "precedence", "and"), 4)), ["precedence"])
    // (the bound: no query past four terms, no term past three values)
    for (const q of enumerate(queries, 8)) {
      assert.isAtMost(q.terms.length, 4)
      for (const t of q.terms) assert.isAtMost(t.values.length, 3)
    }
  })

  const asts: Array<Query> = []
  const byText = new Map<string, Query>()
  it.effect(`Story.check: typed into the bar, print then parse is the identity and the canonical text stable (${runs} runs)`, () =>
    Story.check(QueryBarLogic, props, {
      runs,
      seed: 199,
      messages: Arbitrary.map(arbitrary(queries, asts), (q) => {
        byText.set(print(q), q)
        return QueryBarMessage.ChangedText({ text: print(q) })
      }),
      commands: [[LoadQueryPage, { success: page }]],
      transition: ({ message, after }) => {
        if (message._tag !== "ChangedText") return
        const q = byText.get(message.text)!
        const parsed = parse(after.text)
        assert.strictEqual(parsed._tag, "Query", `${after.text}: ${JSON.stringify(parsed)}`)
        assert.deepStrictEqual(runnable(parsed), q, `print then parse: ${after.text}`)
        const c = canonical(q)
        const again = parse(c)
        assert.strictEqual(again._tag, "Query", c)
        assert.strictEqual(canonical(runnable(again)), c, `canonical is stable: ${c}`)
        for (const n of [1, 2, 3]) assert.strictEqual(canonical(shuffled(q, n)), c, `canonical ignores order: ${print(shuffled(q, n))}`)
        assert.isNull(queryBarScreen(after, props, 0).error, "a printed query shows no error")
      }
    }).pipe(Effect.andThen(Effect.sync(() => coverage(queries, asts)))))

  const bad: Array<Malformed> = []
  const malformedOf = new Map<string, Malformed>()
  it.effect(`Story.check: malformed input points at its token, and the rows are the query's before it (${runs} runs)`, () =>
    Story.check(QueryBarLogic, props, {
      runs,
      seed: 1990,
      messages: Arbitrary.map(arbitrary(malformed, bad), (m) => {
        malformedOf.set(m.text, m)
        return QueryBarMessage.ChangedText({ text: m.text })
      }),
      commands: [[LoadQueryPage, { success: page }]],
      transition: ({ message, after }) => {
        if (message._tag !== "ChangedText") return
        const m = malformedOf.get(message.text)!
        const parsed = parse(m.text)
        assert.strictEqual(parsed._tag, "Invalid", `${m.cls}: ${m.text}`)
        if (parsed._tag !== "Invalid") return
        const start = m.text.indexOf(m.token)
        assert.isAtLeast(parsed.error.at, start, `${m.cls}: ${m.text}: the error starts in ${m.token}`)
        assert.isAtMost(parsed.error.at + parsed.error.length, start + m.token.length, `${m.cls}: ${m.text}: and ends in it`)
        assert.strictEqual(print(parsed.before), m.text.slice(0, start).trim(), "the query before the error")
        const screen = queryBarScreen(after, props, 0)
        assert.strictEqual(screen.error?.caret, `${" ".repeat(parsed.error.at)}${"^".repeat(parsed.error.length)}`)
      }
    }).pipe(Effect.andThen(Effect.sync(() => coverage(malformed, bad)))))
})
