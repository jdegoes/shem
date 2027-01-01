// Handlers are pure (the guide: "the engine may run one more than once for a turn (to replay, to compute outputs), so
// side effects belong in functions"), and a test app's handler that read the clock ran its loop once per evaluation
// (ticket 32's clock repro, 2026-12-21: a 300 s `longturn.spin` ran 600 s, docs-0e's `work` about 3 x 120 s). This
// lint (the coordinator's ruling: the evaluation count is not pinned, the guide promises none) refuses, by file, line
// and handler, a clock read, a random draw or a host call inside a handler of a test app: anything inside the object
// given to `Actor.implement(D)(...)` or `Method.implement(M)(...)`. Refused there: `Date.now()`, `new Date()` or
// `Date()` with no argument, `performance.now()`, `process.hrtime`, `Math.random()`, `crypto.randomUUID()` and
// `getRandomValues`, any name imported from a Golem host module (`golem:*`, `@golemcloud/*`), and a call of a
// function of the same file that does any of these (followed to a fixpoint). A function's implementation
// (`Fn.implement`) is not a handler: its effects are its own.
//   node scripts/handler-purity.mjs [file...]   the test apps (default: every one, `testApps` below, less EXCLUDED,
//                                               each left out with why); names each breach
//   node scripts/handler-purity.mjs --mutants   the lint's own checks: a control handler passes; a handler that reads
//                                               the clock, one that draws a random number, one that calls a helper
//                                               that reads the clock, and one that calls a Golem host function are
//                                               each refused, by name; a function implementation reading the clock
//                                               is not
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure.
import ts from "typescript"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const pkg = fileURLToPath(new URL("..", import.meta.url))
const code = join(pkg, "..")
/** The test apps: every file under the providers' test folders, this package's two components and Cloudflare's app
 *  (and its typing fixtures) that implements an actor or a method; not the providers' own sources. */
const ROOTS = ["shem/test", "shem-cluster/test", "shem-cloudflare/test", "shem-cloudflare/src", "shem-golem/src", "shem-golem/other/src"]
const PROVIDER_SOURCES = new Set(["shem-cloudflare/src/shem-cloudflare.ts", "shem-golem/src/shem-golem.ts"])
/** Test apps left out, each with why it cannot be pure (the coordinator's ruling: only after showing why). The timer
 *  property suites' oracle is a timer's due time, its setting turn's time plus its duration (timers.ts's model):
 *  the turn's time is read in the turn, and their slow work is real time inside a turn, which is what they test. No
 *  handler-free reading gives a turn's time (no provider says it to a handler). */
export const EXCLUDED = {
  "shem/test/properties/timers.ts": "the timer oracle reads its setting turn's time in the turn, and its slow work is real time inside a turn",
  "shem-cluster/test/properties-timers.ts": "the same suite on Cluster (shem/test/properties/timers.ts's actor)",
  "shem-cloudflare/test/properties-timers.mjs": "the same suite on Cloudflare (shem/test/properties/timers.ts's actor, copied)"
}
/** Handlers let read the clock, each by file and handler (as a breach names it, `Method.implement(<M>)`), with why
 *  (the coordinator's ruling, ticket 392, 2026-12-30). An exemption covers only that handler, and one that covers no
 *  breach fails, so it cannot outlive its reason. */
export const ALLOWED = {
  "shem-golem/src/app.ts": {
    "Method.implement(LongTurn.methods.steps)": "its turns end by an absolute deadline (one clock read a round), so a second evaluation of a turn ends at the same time and the evaluation count does not stretch it; a step counted in iterations stretched under load (ticket 392)",
    "Method.implement(AlarmRun.methods.workTo)": "old-agents.mjs's busy call, ended by an absolute deadline (ticket 405): its call sized by calibrated rounds could end before the move it must outlast, or long after",
    "Method.implement(LongTurn.methods.spinTo)": "turn-past-bound's one turn, ended by an absolute deadline as `steps`' are: a turn sized by calibrated rounds ended 121 s into a 168 s target (e383a, ticket 392)"
  },
  "shem/test/receipt-retention.ts": {
    "Method.implement(Desk.methods.spinTo)": "RR16's long turn, ended by an absolute deadline (ticket 405): a turn sized by calibrated rounds is a guess at the machine's pace later, short or long under load"
  },
  "shem-cluster/test/ticket32-app.ts": {
    "Method.implement(Desk.methods.spinTo)": "T32-17's long turn, ended by an absolute deadline as RR16's is (ticket 405)"
  },
  "shem-cluster/test/start-bound-app.ts": {
    "Method.implement(Run.methods.steps)": "the same call on Cluster (ticket 392's spin-past-bound.ts)",
    "Method.implement(Run.methods.spinTo)": "SPB2's one turn on Cluster, ended by an absolute deadline as Golem's spinTo is: a spin sized by calibrated rounds ran 14.6 s of a 70 s target under the suite's load (s392b, ticket 392)"
  }
}
/** A file's breaches less its exemptions (`rel`, the file under code/; `allowed`, its exemptions, ALLOWED's by
 *  default), and the exemptions that covered nothing. */
export const unexcepted = (rel, breaches, allowed = ALLOWED[rel] ?? {}) => {
  return { left: breaches.filter((b) => !(b.where in allowed)), unused: Object.keys(allowed).filter((w) => !breaches.some((b) => b.where === w)) }
}
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.name === "node_modules" || e.name === "dist" ? [] : e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])
export const testApps = () => ROOTS.flatMap((r) => walk(join(code, r)))
  .filter((f) => /\.(ts|mjs)$/.test(f) && !PROVIDER_SOURCES.has(relative(code, f)) && !(relative(code, f) in EXCLUDED))
  .filter((f) => /\b(Actor|Method)\.implement\b/.test(readFileSync(f, "utf8")))

const CLOCK = new Set(["Date.now", "performance.now", "process.hrtime", "process.hrtime.bigint", "Math.random", "crypto.randomUUID", "crypto.getRandomValues", "globalThis.crypto.randomUUID"])
const hostModule = (m) => /^golem:/.test(m) || /^@golemcloud\//.test(m)

/** The breaches in `text` (a file's source), each `{ line, what, where }`. */
export const breachesOf = (text, file = "app.ts") => {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  // (the names a Golem host module gives this file)
  const hostNames = new Set()
  for (const st of sf.statements) if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && hostModule(st.moduleSpecifier.text)) {
    const c = st.importClause
    if (c?.name) hostNames.add(c.name.text)
    if (c?.namedBindings && ts.isNamespaceImport(c.namedBindings)) hostNames.add(c.namedBindings.name.text)
    if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) for (const e of c.namedBindings.elements) hostNames.add(e.name.text)
  }
  /** What a node does directly that a handler may not, or undefined. */
  const direct = (n) => {
    if (ts.isCallExpression(n) || ts.isPropertyAccessExpression(n)) {
      const t = (ts.isCallExpression(n) ? n.expression : n).getText(sf).replace(/\s+/g, "")
      if (CLOCK.has(t)) return t
      if (ts.isCallExpression(n) && /(^|\.)getRandomValues$/.test(t)) return t
      if (ts.isCallExpression(n) && t === "Date" && n.arguments.length === 0) return "Date()"
    }
    if (ts.isNewExpression(n) && n.expression.getText(sf) === "Date" && (n.arguments?.length ?? 0) === 0) return "new Date()"
    if (ts.isIdentifier(n) && hostNames.has(n.text) && !ts.isImportSpecifier(n.parent) && !ts.isImportClause(n.parent) && !ts.isNamespaceImport(n.parent)) return `${n.text} (a Golem host module's)`
    return undefined
  }
  /** Every impure thing under `node` (a call's callee not searched again), given the file's impure functions. */
  const impureAll = (node, impure) => {
    const found = []
    const visit = (n) => {
      const d = direct(n)
      if (d) { found.push({ n, what: d }); return }
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && impure.has(n.expression.text)) found.push({ n, what: `${n.expression.text}() (which does ${impure.get(n.expression.text)})` })
      ts.forEachChild(n, visit)
    }
    visit(node)
    return found
  }
  // (the file's top-level functions, by name, and which do something impure, to a fixpoint)
  const fns = new Map()
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && st.body) fns.set(st.name.text, st.body)
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations)
      if (ts.isIdentifier(d.name) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) fns.set(d.name.text, d.initializer.body)
  }
  const impure = new Map()
  for (let changed = true; changed;) {
    changed = false
    for (const [name, body] of fns) if (!impure.has(name)) { const f = impureAll(body, impure)[0]; if (f) { impure.set(name, f.what); changed = true } }
  }
  // (each handler object: the argument of `Actor.implement(D)(...)` or `Method.implement(M)(...)`)
  const out = []
  const visit = (n) => {
    // (the inner call as written, through parentheses and casts: `(Method.implement(M) as any)({...})`)
    let callee = ts.isCallExpression(n) ? n.expression : undefined
    while (callee !== undefined && (ts.isParenthesizedExpression(callee) || ts.isAsExpression(callee) || ts.isNonNullExpression(callee) || (ts.isSatisfiesExpression?.(callee) ?? false) || ts.isTypeAssertionExpression(callee))) callee = callee.expression
    if (callee !== undefined && ts.isCallExpression(callee)) {
      const inner = callee.expression.getText(sf).replace(/\s+/g, "")
      if ((inner === "Actor.implement" || inner === "Method.implement") && n.arguments[0]) {
        const where = `${inner}(${callee.arguments[0]?.getText(sf) ?? ""})`
        for (const f of impureAll(n.arguments[0], impure)) out.push({ line: line(f.n), what: f.what, where })
        return
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out.sort((a, b) => a.line - b.line).filter((b, i, xs) => i === 0 || xs[i - 1].line !== b.line || xs[i - 1].what !== b.what)
}

let failed = false
const check = (name, f) => {
  try { f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const shown = (bs) => bs.map((b) => `line ${b.line}: ${b.what} in ${b.where}`).join("; ")

if (process.argv[2] === "--mutants") {
  const head = `import { Actor, Method, Fn } from "shem"\nimport { Effect } from "effect"\n`
  const handler = (body) => `${head}export const a = Actor.implement(A)({ state: S, methods: { go: ({ state, succeed }) => { ${body} } } })\n`
  const control = handler("let x = 0; for (let i = 0; i < 1000; i++) x = (x * 31 + i) % 7; return [succeed(x)]")
  const cases = {
    "clock-read": [handler("const t = Date.now(); return [succeed(t)]"), "Date.now"],
    "random-draw": [handler("return [succeed(Math.random())]"), "Math.random"],
    "new-date": [handler("return [succeed(String(new Date()))]"), "new Date()"],
    "helper-clock": [`${head}const stamp = () => performance.now()\nconst twice = () => stamp() * 2\n` + handler("return [succeed(twice())]").slice(head.length), "twice() (which does stamp() (which does performance.now))"],
    "method-clock": [`${head}export const m = Method.implement(M)({ on: { start: ({ succeed }) => [succeed(Date.now())] } })\n`, "Date.now"],
    "cast-clock": [`${head}export const m = (Method.implement(M) as any)({ on: { start: (ctx: any) => [ctx.succeed(Date.now())] } })\n`, "Date.now"],
    "host-call": [`import { getSelfMetadata } from "golem:api/host@1.5.0"\n${handler("return [succeed(getSelfMetadata().agentId)]")}`, "getSelfMetadata (a Golem host module's)"]
  }
  check("handler-purity-exemption: an exemption covers its own handler, not another of the same file", () => {
    const two = `${head}export const m = Method.implement(LongTurn.methods.steps)({ on: { start: ({ succeed }) => [succeed(Date.now())] } })\nexport const o = Method.implement(Other.methods.go)({ on: { start: ({ succeed }) => [succeed(Date.now())] } })\n`
    // (an exemption map of its own: ALLOWED's real entries grow, and each is checked against its file below)
    const only = { "Method.implement(LongTurn.methods.steps)": "the test's one exemption" }
    const { left, unused } = unexcepted("shem-golem/src/app.ts", breachesOf(two), only)
    if (left.length !== 1 || left[0].where !== "Method.implement(Other.methods.go)" || unused.length !== 0) throw new Error(`left ${shown(left)}; unused ${unused.join(", ")}`)
    const none = unexcepted("shem-golem/src/app.ts", breachesOf(`${head}export const o = Method.implement(Other.methods.go)({ on: { start: ({ succeed }) => [succeed(1)] } })\n`), only)
    if (none.unused.length !== 1) throw new Error(`an exemption covering nothing was not named: ${none.unused.join(", ")}`)
  })
  check("handler-purity-control: a pure handler, and a function implementation that reads the clock, pass", () => {
    const fn = `${head}export const f = Fn.implement(F)(() => Effect.sync(() => Date.now()))\n`
    const bs = [...breachesOf(control), ...breachesOf(fn)]
    if (bs.length > 0) throw new Error(`refused: ${shown(bs)}`)
  })
  for (const [name, [text, what]] of Object.entries(cases)) check(`handler-purity-mutant ${name}: refused by name`, () => {
    const bs = breachesOf(text)
    if (!bs.some((b) => b.what === what)) throw new Error(`not refused as ${what}: ${bs.length === 0 ? "nothing refused" : shown(bs)}`)
  })
} else {
  const files = process.argv.length > 2 ? process.argv.slice(2) : testApps()
  check(`handler-purity: no handler of ${files.length} test app files reads a clock, draws a random number or calls the host`, () => {
    const all = [], unused = []
    for (const f of files) {
      const rel = relative(code, f), r = unexcepted(rel, breachesOf(readFileSync(f, "utf8"), f))
      all.push(...r.left.map((b) => `${rel}:${b.line}: ${b.what} in ${b.where}`))
      unused.push(...r.unused.map((w) => `${rel}: ${w} is exempted, and reads no clock (ALLOWED outlived its reason)`))
    }
    if (all.length + unused.length > 0) throw new Error([...all, ...unused].join("; "))
  })
}
process.exit(failed ? 1 : 0)
