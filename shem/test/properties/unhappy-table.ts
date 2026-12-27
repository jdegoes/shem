/**
 * The unhappy-path table (code/shem/test/properties/unhappy.ts): the operations its sequences are made of, and what
 * each answers, given how many gets came before. Pure, with no imports, so that a provider's suite outside this
 * package can hold it as is: code/shem-cluster/test/unhappy-table.ts is this file byte for byte, which
 * code/shem-cluster/test/copies-in-step.mjs checks in Cluster's `npm test` (an installed `shem` ships only its
 * sources' build, and Cluster's tsc takes no file outside its package, so the table is held twice and checked equal
 * rather than imported). A provider runs the operations it offers, a subset; the table answers for every one.
 */

/** How a function called answers: as it should, failing, dying, throwing when called, a result its Schema refuses, or
 *  calling a function its provider cannot run, its workers all in use (`exhausted`). */
export type How = "ok" | "fail" | "die" | "throw" | "bad" | "exhausted"

/** An operation of a sequence. */
export type Op =
  | { readonly op: "get" }
  | { readonly op: "crash"; readonly m: "boom" | "badOut" | "badState" }
  | { readonly op: "callFn"; readonly how: How }
  | { readonly op: "fn"; readonly how: How }
  | { readonly op: "pool" }
  | { readonly op: "spawn"; readonly bad: boolean }
  | { readonly op: "orphan" }
  | { readonly op: "arg"; readonly bad: boolean }
  | { readonly op: "create"; readonly bad: boolean }
  | { readonly op: "fromIdNever" }
  | { readonly op: "interrupt" }
  | { readonly op: "restart" }

/** The table: what each operation answers, given how many gets came before. (A crashed implementation ends its call
 *  interrupted, decision 636; so does one whose result its Schema refuses, on every path since ticket 118's F1.) */
export const expected = (ops: ReadonlyArray<Op>): ReadonlyArray<string> => {
  let gets = 0
  return ops.map((o) => {
    switch (o.op) {
      case "get": return `ok ${gets++}`
      case "crash": return "interrupted"
      case "callFn": return `ok ${JSON.stringify(o.how === "ok" ? "ok 1" : o.how === "fail" ? 'error "nope"' : "interrupted")}`
      case "fn": return o.how === "ok" ? "ok 1" : o.how === "fail" ? 'error "nope"' : o.how === "exhausted" ? "passed on Exhausted" : "interrupted"
      case "pool": return "exhausted"
      case "spawn": return `ok ${JSON.stringify(o.bad ? "hi: interrupted" : 'hi: ok "hi"')}`
      case "orphan": return `ok ${JSON.stringify("hi: interrupted")}`
      case "arg": case "create": return o.bad ? "interrupted" : 'ok "hi"'
      case "fromIdNever": return "defect"
      case "interrupt": return "open 0"
      case "restart": return "restarted"
    }
  })
}
