// Ticket 199, unit: the query language (src/core/query.ts, C6). Every form the guide (G-UI §3) and the use cases
// quote parses, prints back as typed and completes; errors point at their token; a query being typed is not an
// error; the canonical text is one per meaning; evaluation over a page is and between terms, or within one, `-` the
// whole term; and the query bar (src/core/query-bar.ts) as a Story: typed, completed, fixed, over one page, which its
// note says.
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Story } from "effect/ui/testing"
import {
  canonical, complete, evaluate, fieldOf, FIELDS, matches, needs, parse, print, type Query, runnable, type Subject, typesOf, whereNote
} from "../../src/core/query.ts"
import { LoadQueryPage, ONE_PAGE, QueryBarLogic, QueryBarMessage, queryBarScreen } from "../../src/core/query-bar.ts"
import { copy } from "../../src/core/copy.ts"

const ok = (s: string, types?: ReadonlyArray<string>): Query => {
  const p = parse(s, { types })
  if (p._tag !== "Query") throw new Error(`${s}: ${JSON.stringify(p)}`)
  return p.query
}
const err = (s: string) => {
  const p = parse(s)
  if (p._tag !== "Invalid") throw new Error(`${s} parsed: ${JSON.stringify(p)}`)
  return p.error
}
/** The text under an error: what its caret marks. */
const under = (s: string) => { const e = err(s); return s.slice(e.at, e.at + e.length) }

/** The forms G-UI §3, C6, C46 and the use cases quote, as written. */
const QUOTED = [
  "type:order status:defect state.total>100",
  "status:defect",
  "attempt:unanswered",
  "handler:pay attempt.version:v14 error~\"total.toFixed\"",
  "type:order status:defect error~\"total.toFixed\"",
  "type:order state.total=\"\"",
  "type:order status:defect,unreadable -forked:yes",
  "type:order status:defect attempt.version:v14",
  "-since:24h",
  "job:j-0043 result:failed",
  "job:j-0043 result:ok",
  "kind:submitted",
  "runner:runner-c",
  "check:overdue-timer",
  "activity:idle mode:awaiting-payment version:v13 turn>40 key:create:"
]

describe("the query language: parse and print", () => {
  for (const s of QUOTED)
    it(`parses and prints back ${s}`, () => {
      const q = ok(s)
      // (an error~ text that needs no quotes prints bare: the canonical form quotes only what must be quoted)
      assert.strictEqual(print(q), s.replace('error~"total.toFixed"', "error~total.toFixed"))
      assert.deepStrictEqual(ok(print(q)), q)
    })

  it("reads a comma as or within a term, a space as and between terms, - as not of the whole term", () => {
    const q = ok("type:order status:defect,unreadable -forked:yes")
    assert.deepStrictEqual(q.terms.map((t) => [t.field, t.values.length, t.negated]), [["type", 1, false], ["status", 2, false], ["forked", 1, true]])
    const neg = ok("-status:ok,held")
    assert.strictEqual(neg.terms.length, 1)
    assert.isTrue(neg.terms[0]!.negated)
    assert.strictEqual(neg.terms[0]!.values.length, 2, "- negates both values: not (ok or held)")
  })

  it("types each value as its field takes it: a number, a duration, one of a set, text", () => {
    assert.deepStrictEqual(ok("turn>40").terms[0]!.values, [{ _tag: "Number", value: 40 }])
    assert.deepStrictEqual(ok("since:24h").terms[0]!.values, [{ _tag: "Duration", amount: 24, unit: "h" }])
    assert.deepStrictEqual(ok("state.total=4999").terms[0]!.values, [{ _tag: "Number", value: 4999 }])
    assert.deepStrictEqual(ok("state.total=\"4999\"").terms[0]!.values, [{ _tag: "Text", text: "4999" }], "quoted, it is text")
    assert.deepStrictEqual(ok("state.total=\"\"").terms[0]!.values, [{ _tag: "Text", text: "" }])
    assert.deepStrictEqual(ok("state.total>-2.5").terms[0]!.values, [{ _tag: "Number", value: -2.5 }])
    assert.deepStrictEqual(ok("key:\"arg:{\\\"id\\\":\\\"o-1\\\"}\"").terms[0]!.values, [{ _tag: "Text", text: "arg:{\"id\":\"o-1\"}" }])
    assert.strictEqual(ok("state.total:4999").terms[0]!.op, "=", "on a state path, : is =")
  })

  it("quotes on print only what must be quoted, and escapes quotes and backslashes", () => {
    assert.strictEqual(print(ok("key:\"a b\" mode:\"x,y\" key:\"\\\\\"")), "key:\"a b\" mode:\"x,y\" key:\"\\\\\"")
    assert.strictEqual(print(ok("key:\"plain\"")), "key:plain")
    assert.strictEqual(print(ok("key:\"5m\" key:\"12\"")), "key:\"5m\" key:\"12\"", "a word that reads as a duration or a number stays quoted")
  })

  it("knows every field of C6 (and C46, C47) and state paths", () => {
    assert.deepStrictEqual(FIELDS.map((f) => f.name).sort(), [
      "activity", "attempt", "attempt.version", "check", "error", "forked", "handler", "job", "key", "kind", "mode", "result", "runner", "since", "status", "turn", "type", "version"
    ])
    assert.isDefined(fieldOf("state.lines.0.sku"))
    assert.isUndefined(fieldOf("state"))
  })
})

describe("the query language: errors point at their token", () => {
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    ["type:order sttus:defect", "sttus", copy.query.error.unknownField("sttus")],
    ["type:order order", "order", copy.query.error.notATerm("order")],
    ["type>order", ">", copy.query.error.operator("type", ">", [":"])],
    ["error:boom", ":", copy.query.error.operator("error", ":", ["~"])],
    ["turn>x status:ok", "x", copy.query.error.number("turn", "x")],
    ["since:5", "5", copy.query.error.duration("5")],
    ["status:broken", "broken", copy.query.error.unknownValue("status", "broken")],
    ["turn>1,2", ">", copy.query.error.oneValue(">")],
    ["type:,order", ",", copy.query.error.emptyValue("type")],
    ["key:ab\"c\"", "\"", copy.query.error.strayQuote],
    ["key:\"a\"b", "b", copy.query.error.afterQuote],
    ["- type:order", "-", copy.query.error.negation],
    ["type:order error~\"total", "\"total", copy.query.error.unterminated]
  ]
  for (const [s, token, message] of cases)
    it(`${s}: ${message}, under ${token}`, () => {
      assert.strictEqual(err(s).message, message)
      assert.strictEqual(under(s), token)
    })

  it("suggests the field or value meant", () => {
    assert.deepStrictEqual(err("sttus:defect").suggest, ["status"])
    assert.deepStrictEqual(err("status:defct").suggest, ["defect"])
    assert.deepStrictEqual(parse("type:ordr", { types: ["order", "cart"] })._tag === "Invalid" ? (parse("type:ordr", { types: ["order", "cart"] }) as any).error.suggest : null, ["order"])
  })

  it("names a type the connection lacks only when it knows the connection's types", () => {
    assert.strictEqual(parse("type:nope")._tag, "Query")
    assert.strictEqual(parse("type:nope", { types: ["order"] })._tag, "Invalid")
  })

  it("keeps the query before the token in error: what a list goes on showing", () => {
    const p = parse("type:order turn>x status:ok")
    assert.strictEqual(p._tag, "Invalid")
    assert.strictEqual(print(runnable(p)), "type:order")
  })

  it("a term still being typed is not an error: its field, its value, a value after a comma", () => {
    for (const [s, before] of [["sta", ""], ["type:order st", "type:order"], ["status:", ""], ["status:de", ""], ["type:order,", ""], ["type:order -", "type:order"]] as const) {
      const p = parse(s)
      assert.strictEqual(p._tag, "Incomplete", s)
      assert.strictEqual(print(runnable(p)), before, s)
    }
  })
})

describe("the query language: completion", () => {
  const labels = (s: string, types?: ReadonlyArray<string>) => complete(s, { types }).options.map((o) => o.label)

  it("offers every field where a term starts, numbers with > and error with ~", () => {
    const all = labels("")
    assert.include(all, "type:")
    assert.include(all, "turn>")
    assert.include(all, "error~")
    assert.include(all, "state.")
    assert.strictEqual(all.length, FIELDS.length + 1)
    assert.deepStrictEqual(labels("type:order "), all, "after a space, a new term")
  })

  it("narrows fields by what is typed, keeping a -", () => {
    assert.deepStrictEqual(labels("st"), ["status:", "state."])
    assert.deepStrictEqual(complete("-sta", {}).options.map((o) => o.insert), ["-status:", "-state."])
  })

  it("offers a field's values after its operator: the connection's types, a set's values, by prefix", () => {
    assert.deepStrictEqual(labels("type:", ["order", "payment"]), ["type:order", "type:payment"])
    assert.deepStrictEqual(labels("status:"), ["status:ok", "status:defect", "status:unreadable", "status:held"])
    assert.deepStrictEqual(labels("status:de"), ["status:defect"])
    assert.deepStrictEqual(labels("status:ok,"), ["status:defect", "status:unreadable", "status:held"], "not a value already given")
  })

  it("accepting an option completes the term and starts the next", () => {
    const s = "type:order status:de"
    const c = complete(s, {})
    assert.strictEqual(`${s.slice(0, c.from)}${c.options[0]!.insert}`, "type:order status:defect ")
    const v = complete("-status:ok,u", {})
    assert.strictEqual(`${"-status:ok,u".slice(0, v.from)}${v.options[0]!.insert}`, "-status:ok,unreadable ")
  })

  it("counts what the page knows", () => {
    assert.deepStrictEqual(complete("type:", { types: ["order"], counts: { type: { order: 23 } } }).options.map((o) => o.count), [23])
  })
})

describe("the query language: the canonical text", () => {
  it("is one text per meaning: terms and values in order, duplicates dropped", () => {
    assert.strictEqual(canonical(ok("status:unreadable,defect type:order")), "type:order status:defect,unreadable")
    assert.strictEqual(canonical(ok("type:order type:order -key:a turn>3")), canonical(ok("turn>3 -key:a type:order")))
    assert.strictEqual(canonical(ok("state.total>100 state.a=1 key:x")), "key:x state.a=1 state.total>100")
  })

  it("does not merge what differs: a negated term, another operator", () => {
    assert.notStrictEqual(canonical(ok("type:order")), canonical(ok("-type:order")))
    assert.notStrictEqual(canonical(ok("turn>3")), canonical(ok("turn>=3")))
  })
})

describe("the query language: evaluation over a page", () => {
  const now = Date.UTC(2026, 11, 30, 12)
  const ago = (h: number) => new Date(now - h * 3_600_000).toISOString()
  const page: ReadonlyArray<Subject> = [
    { type: "order", key: "arg:{\"id\":\"o-1\"}", turn: 41, active: ago(1), detail: { state: { total: "" }, mode: "awaiting-payment" } },
    { type: "order", key: "arg:{\"id\":\"o-2\"}", turn: 3, active: ago(30), detail: { state: { total: 4999 }, mode: "cart" } },
    { type: "payment", key: "create:p1", turn: 1, active: ago(2), detail: { state: { amount: 100 }, mode: null } },
    { type: "cart", key: "create:c1", turn: 7, created: ago(50) }
  ]
  const keys = (s: string) => evaluate(ok(s), page, now).rows.map((r) => r.key)

  it("filters by the row: type, key, turn, since", () => {
    assert.deepStrictEqual(keys("type:order,payment"), ["arg:{\"id\":\"o-1\"}", "arg:{\"id\":\"o-2\"}", "create:p1"])
    assert.deepStrictEqual(keys("-type:order,payment"), ["create:c1"], "- negates the whole term")
    assert.deepStrictEqual(keys("key:create:"), ["create:p1", "create:c1"])
    assert.deepStrictEqual(keys("key~o-2"), ["arg:{\"id\":\"o-2\"}"])
    assert.deepStrictEqual(keys("turn>5 type:order"), ["arg:{\"id\":\"o-1\"}"], "a space is and")
    assert.deepStrictEqual(keys("turn<=3"), ["arg:{\"id\":\"o-2\"}", "create:p1"])
    assert.deepStrictEqual(keys("since:24h"), ["arg:{\"id\":\"o-1\"}", "create:p1"])
    assert.deepStrictEqual(keys("-since:24h"), ["arg:{\"id\":\"o-2\"}", "create:c1"], "idle a day")
  })

  it("filters by the actor's inspect: state paths and mode", () => {
    assert.deepStrictEqual(keys("type:order state.total=\"\""), ["arg:{\"id\":\"o-1\"}"])
    assert.deepStrictEqual(keys("state.total>100"), ["arg:{\"id\":\"o-2\"}"])
    assert.deepStrictEqual(keys("state.amount=100"), ["create:p1"])
    assert.deepStrictEqual(keys("mode:cart,awaiting-payment"), ["arg:{\"id\":\"o-1\"}", "arg:{\"id\":\"o-2\"}"])
    assert.isTrue(needs(ok("state.total>1")).detail)
    assert.isFalse(needs(ok("type:order turn>1")).detail)
  })

  it("names the fields nothing here serves, and does not filter on them", () => {
    assert.deepStrictEqual(evaluate(ok("type:order status:defect error~x"), page, now), { rows: page.slice(0, 2), unserved: ["status", "error"] })
    assert.isTrue(matches(ok("status:defect"), page[3]!, now))
  })

  it("reads only the types its type terms allow", () => {
    assert.deepStrictEqual(typesOf(ok("type:order,cart"), ["order", "payment", "cart"]), ["order", "cart"])
    assert.deepStrictEqual(typesOf(ok("-type:order"), ["order", "payment"]), ["payment"])
    assert.deepStrictEqual(typesOf(ok("turn>1"), ["order", "payment"]), ["order", "payment"])
  })

  it("says where it ran", () => {
    assert.strictEqual(whereNote({ _tag: "Page", loaded: 200, more: true }), copy.query.pageOnly(200))
    assert.strictEqual(whereNote({ _tag: "Page", loaded: 12, more: false }), copy.query.pageAll(12))
    assert.strictEqual(whereNote({ _tag: "Provider" }), copy.query.provider)
  })
})

describe("the query bar as a Story", () => {
  const props = { types: ["order", "payment"], active: true, rows: 10, width: 100 }
  const rows = [{ type: "order", key: "create:o1", turn: 4 }, { type: "order", key: "create:o2", turn: 1 }, { type: "payment", key: "create:p1", turn: 2 }]

  it.effect("type, complete and fix a query: the error points at its token, the one-page note is shown", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(QueryBarLogic, props)
      s.expectExact(LoadQueryPage)
      s.resolve(LoadQueryPage, QueryBarMessage.LoadedPage({ args: { types: ["order", "payment"], detail: false, limit: ONE_PAGE }, rows, more: true }))
      let screen = queryBarScreen(s.model, props, 0)
      assert.strictEqual(screen.where, copy.query.pageOnly(3))
      assert.isTrue(screen.gold)
      // typed: "ty", completed with Tab to "type:", then to "type:order "
      s.send(QueryBarMessage.ChangedText({ text: "ty" }))
      assert.strictEqual(queryBarScreen(s.model, props, 0).completion[0]!.label, "type:")
      s.send(QueryBarMessage.AcceptedCompletion())
      assert.strictEqual(s.model.text, "type:")
      s.send(QueryBarMessage.AcceptedCompletion())
      assert.strictEqual(s.model.text, "type:order ")
      assert.deepStrictEqual(queryBarScreen(s.model, props, 0).rows.map((r) => r.key), ["create:o1", "create:o2"])
      // a mistake: the error points at its token, and the rows are the query's before it
      s.send(QueryBarMessage.ChangedText({ text: "type:order turn>x" }))
      screen = queryBarScreen(s.model, props, 0)
      assert.strictEqual(screen.error?.line, copy.query.error.at(17, copy.query.error.number("turn", "x")))
      assert.strictEqual(screen.error?.caret, `${" ".repeat(16)}^`)
      assert.strictEqual(screen.count, copy.query.lastValid)
      assert.deepStrictEqual(screen.rows.map((r) => r.key), ["create:o1", "create:o2"])
      // fixed
      s.send(QueryBarMessage.ChangedText({ text: "type:order turn>2" }))
      screen = queryBarScreen(s.model, props, 0)
      assert.isNull(screen.error)
      assert.deepStrictEqual(screen.rows.map((r) => r.key), ["create:o1"])
      assert.strictEqual(screen.count, copy.query.count(1))
      s.expectNone()
    }))

  it.effect("reads each actor's inspect only once the query reads its state, and drops an answer it no longer wants", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(QueryBarLogic, { ...props, text: "type:order" })
      s.expectExact(LoadQueryPage)
      assert.deepStrictEqual(s.model.loading, { types: ["order"], detail: false, limit: ONE_PAGE })
      s.keepPending(LoadQueryPage)
      s.send(QueryBarMessage.ChangedText({ text: "type:order state.total>1" }))
      assert.deepStrictEqual(s.model.loading, { types: ["order"], detail: true, limit: ONE_PAGE })
      // the first read's answer arrives after the second was asked: dropped
      s.resolve(LoadQueryPage, QueryBarMessage.LoadedPage({ args: { types: ["order"], detail: false, limit: ONE_PAGE }, rows, more: false }))
      assert.isNull(s.model.page)
      s.resolve(LoadQueryPage, QueryBarMessage.LoadedPage({ args: { types: ["order"], detail: true, limit: ONE_PAGE }, rows: [{ ...rows[0]!, detail: { state: { total: 5 }, mode: null } }], more: false }))
      assert.strictEqual(queryBarScreen(s.model, props, 0).where, copy.query.pageAll(1))
      // a query the page covers reads nothing more
      s.send(QueryBarMessage.ChangedText({ text: "type:order turn>1" }))
      assert.isNull(s.model.loading)
    }))

  it("reads one page at most", () => assert.strictEqual(ONE_PAGE, 200))

  it.effect("moves through the completion with up and down, wrapping", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(QueryBarLogic, { ...props, text: "status:" })
      s.resolve(LoadQueryPage, QueryBarMessage.LoadedPage({ args: { types: ["order", "payment"], detail: false, limit: ONE_PAGE }, rows, more: false }))
      s.send(QueryBarMessage.MovedCompletion({ by: -1 }))
      assert.strictEqual(queryBarScreen(s.model, props, 0).completion.find((o) => o.selected)?.label, "status:held")
      s.send(QueryBarMessage.AcceptedCompletion())
      assert.strictEqual(s.model.text, "status:held ")
    }))
})
