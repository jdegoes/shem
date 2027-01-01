// Cards-calls check, static, over src/shem-golem.ts and golem.yaml (no server): every method of another agent type
// that a carded holder can reach a call to is granted in that holder's permission card. A call Golem's card refuses is
// never dispatched, and a trigger's refusal is swallowed: a starter's `c.settle.trigger` on ShemFunction, with no
// grant, left a helper Idle for good (an input agent, before decision 591). The carded holders are the agent types golem.yaml's `agents:` gives an
// `initialCard`: each actor's agent (ShemCounter, ShemDesk, ..., ShemRelay), and each component's sender and creator
// (ShemSender, ShemOtherSender, ShemCreator, ShemOtherCreator).
//
// Call sites, found with the TypeScript compiler's parser and binder (scope-exact: a name resolves to its own
// declaration). A client of an agent type is `X.client.get(`, `.getPhantom(` or `.newPhantom(`, where X is a helper's
// definition (`defineAgent({ name: helper.<k>`, or `inboxOf(helper.inbox)`: its Golem type is the holder's component's
// prefix and the helper's suffix, ShemInbox or ShemOtherInbox), `inboxOf(<other>)` (any component's inbox),
// `agentOf(<actor>)` (an actor type), or a reflective type (`Reflection.getAllAgentTypes`, named by the methods its
// predicate tests: a component's reaper). It is followed where it goes: `Effect.flatMap(client, (c) =>` (or
// `andThen`), `const c = yield* client`, `(yield* client).m`, a client kept once made (`let c = undefined`, then
// `c ??= yield* client`: a loop's, made once for its run, ticket 146), a function whose result is a client (`inboxClient`), or
// a wrapper that hands its parameter on as that callback (`inboxCall(f)`, `throughSender(..., ask)`), to each of its
// calls. Each use of `c` must be a method, `c.<m>` (`c.m(`, `c.m.trigger(`, `c.m.schedule(`) or `c.method("<m>")` (a
// kept client's also its keeping, `c ??= yield* <a client of the same type>`): a client used any other way, or one of a
// type it cannot name, is refused (`cannot follow`), never let through.
//
// Reachability, per holder: its root region (an actor's agent: the actor host's `actorAgent(...).implement(...)`; the
// sender's and the creator's whole definitions), closed transitively over the identifiers it references, each resolved
// to its declaration (`const f = ...` at any level, or a function declaration), whose whole text is then reached too.
// Another agent's definition is never entered (naming it to call it runs none of its code). A call site is reached
// when it lies in reached text. This over-approximates (a reached function's every branch counts), refined twice, with
// no exemption:
//   - flags: a parameter that defaults to `false` (`deliverTo`'s `viaSender`) has the branches it guards (`p ? a : b`'s
//     `a`, `if (p)`'s then-branch) cut while every reached use of its function is a call that leaves it `false`;
//   - capability gates (GATES): code only an actor that calls functions, or streams, runs (a wire to a function in its
//     outbox, the release of an input slot it holds, elements to an outside caller), cut for an actor without that
//     capability. Capabilities come from the application (`npm run cards -- --capabilities`, src/cards.ts's
//     `capabilities`), not from the cards; each gate is the smallest node of its kind around an anchor that must occur
//     once in the source (gone, it is refused).
// Targets known only at run time are the holder's peers, as its card names them: `agentOf(<actor>)` is each actor type
// the card grants any `invoke` on (an actor's peers and itself; every actor, for the sender and the creator), a
// reflective reaper the reaper of the holder's component and of each peer's, `inboxOf(<other>)` every component's
// inbox. Each reached (holder, type, method) needs `agent(?env/<component>/<Type>(*)) @ ?agent : invoke : <m>`.
// One exemption (EXEMPT, with its reason and the source text it rests on): the creator's `read` of its own component's
// inbox, which `inboxMade` never asks it to make.
//   node scripts/cards-calls-check.mjs [--mutants] [--pairs] [--paths]
// Prints `ok - cards-calls (<n> pairs; ...)` or `not ok - cards-calls: <holder> calls <Type>.<method> without a grant`
// (`--paths`: with how the holder reaches it; `--pairs`: every pair checked). With --mutants, each must be refused:
// `card-drops-release` (ShemDesk's grant of ShemInbox `inRelease` taken out of golem.yaml in memory, a pair the
// check proves needed), `call-added` (a `c.settle.trigger` on ShemFunction added to `deliverTo`, which every
// actor reaches, in a copy of the source), `reached-through-graph` (that call in a new function only `deliverTo`
// calls), `client-escapes` (a client handed on as a value), `kept-client-call` and `kept-client-escapes` (a kept
// client's method added to `deliverTo`, which no card grants; the kept client handed on as a value), `flag-set` (the
// actor's flush passing `viaSender`: the sender's `deliver`), `gate-lost` (a gate's anchor changed),
// `capability-gated` (an actor given a capability it lacks is refused that capability's calls) and `creator-own-inbox` (the exemption's premise gone). Prints
// `ok - cards-calls-mutant-<name>` for each.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import ts from "typescript"

const SRC = new URL("../src/shem-golem.ts", import.meta.url).pathname
const YAML = new URL("../golem.yaml", import.meta.url).pathname
const DIR = new URL("..", import.meta.url).pathname
/** Code that only an actor with a capability runs (src/cards.ts's `capabilities`: it calls functions, it streams), each
 *  the smallest node of `kind` around its `anchor`, which must occur once in the source. An actor without the
 *  capability is checked with the gate cut out; one with it, through it. */
const GATES = [
  // (a wire to a function in a turn's outbox is the actor's own call of one: its run, through the sender, and what it
  // sends the running call, to its input slot)
  { cap: "functions", kind: "CaseClause", anchor: 'case "function": return Effect.gen' },
  // (elements sent to a function call it started go to the call's input slot, decision 591, F2)
  { cap: "functions", kind: "ForOfStatement", anchor: "for (const o of fanned) if (inputting(o)" },
  // (`fns` holds only the handles of the function calls this actor started: the input slot's release)
  { cap: "functions", kind: "IfStatement", anchor: "if (input !== undefined) yield* releaseInput(input)" },
  // (a `~cancelBy` comes only from the worker of a function call this actor started: its promise, its input slot)
  { cap: "functions", kind: "IfStatement", anchor: 'if (control?.t === "~cancelBy") {' },
  // (elements to an outside caller are the actor's own stream's: batched, one at a time, and its ask for the caller's
  // room for them, `askRoom`, a function of the actor's own, whose one call is for elements its caller has no room for)
  { cap: "streams", kind: "IfStatement", anchor: 'if ("values" in o) return Effect.gen' },
  { cap: "streams", kind: "IfStatement", anchor: "if (wire.i !== undefined) yield* owned(" },
  { cap: "streams", kind: "VariableDeclaration", anchor: "const askRoom = (" },
  // (a `~inwait` comes only from a sender of elements to an invocation of the actor's, a method that receives: its
  // answer, `applied`, to the call's inbox, ticket 111)
  { cap: "receives", kind: "VariableDeclaration", anchor: "const answerInwait = (" }
]
/** Calls allowed without a grant, each by holder kind, target, method, which inbox (its own component's or not), the
 *  source text it rests on (gone, the exemption is void), and why. */
const EXEMPT = [
  // The creator's `makeInbox` reads `inboxOf(type)`, any inbox to the check; but it is asked only for another
  // component's inbox: its one asker is its component's sender's `makeInbox`, whose one asker is `inboxMade`, which
  // returns at once for its own component's type (`type === helper.inbox`): a call's own inbox is made by its first push.
  { kind: "creator", target: "anyInbox", method: "read", own: true, premise: "if (type === helper.inbox ||" },
  // The creator's methods carry no wire, so a refusal of one has no origin to tell (`refuseTo` is "" but for the methods
  // whose body carries a call, `carriesCall`): its `refused` reached through a refusal's `tellRefused` is never called.
  { kind: "creator", target: "origin", method: "refused", own: true, premise: "const carriesCall = (role: Role, name: string): boolean => (role === \"actor\" && name === \"deliver\")" },
  { kind: "creator", target: "origin", method: "refused", own: false, premise: "const carriesCall = (role: Role, name: string): boolean => (role === \"actor\" && name === \"deliver\")" }
]

/** The carded holders of a golem.yaml: each type's invoke grants, by component and type; and every actor type's
 *  component, and every component's prefix (from the grants' type names). */
const cardsOf = (yaml) => {
  const holders = new Map()
  let type
  for (const line of yaml.slice(yaml.search(/^agents:/m)).split("\n")) {
    const t = /^ {2}([A-Za-z0-9]+):\s*$/.exec(line)
    if (t) { type = t[1]; holders.set(type, { invoke: new Set(), deliverTo: new Map() }); continue }
    const g = /"agent\(\?env\/([^/]+)\/([A-Za-z0-9]+)\(\*\)\) @ \?agent : invoke : ([^"]+)"/.exec(line)
    if (g && type) holders.get(type).invoke.add(`${g[1]}/${g[2]}/${g[3].trim()}`)
  }
  return holders
}

/** The call sites, and what each holder reaches, from a source text: `reachedBy(kind, gatesOff)` gives the sites a
 *  holder of that kind (actor, sender, creator) reaches, with the gates `gatesOff` (their indices in GATES) cut. */
const analyse = (text) => {
  const host = ts.createCompilerHost({})
  const sf0 = ts.createSourceFile(SRC, text, ts.ScriptTarget.ESNext, true)
  const getSourceFile = host.getSourceFile
  host.getSourceFile = (f, ...rest) => f === SRC ? sf0 : getSourceFile.call(host, f, ...rest)
  const program = ts.createProgram([SRC], { noLib: true, noResolve: true, target: ts.ScriptTarget.ESNext, types: [] }, host)
  const checker = program.getTypeChecker()
  const sf = program.getSourceFile(SRC)
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const unfollowed = []
  const all = []
  const walk = (n, f) => { f(n); ts.forEachChild(n, (c) => walk(c, f)) }
  walk(sf, (n) => all.push(n))
  const symOf = (n) => { const s = checker.getSymbolAtLocation(n); return s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s }
  const declOf = (id) => symOf(id)?.declarations?.[0]

  // the helper object: key -> suffix (`${prefix}Inbox` -> Inbox)
  const helperDecl = all.find((n) => ts.isVariableDeclaration(n) && n.name.getText(sf) === "helper" && n.initializer && ts.isObjectLiteralExpression(n.initializer))
  if (!helperDecl) throw new Error("no helper object")
  const suffix = new Map(helperDecl.initializer.properties.map((p) => [p.name.getText(sf), p.initializer.getText(sf).replace(/^`\$\{prefix\}/, "").replace(/`$/, "")]))
  /** The root call of a chain (`defineAgent({...}).implement(...)` -> the defineAgent call). */
  const rootCall = (e) => { let r; while (e && (ts.isCallExpression(e) || ts.isPropertyAccessExpression(e))) { if (ts.isCallExpression(e)) r = e; e = e.expression } return r }
  const objProp = (o, k) => o && ts.isObjectLiteralExpression(o) ? o.properties.find((p) => p.name?.getText(sf) === k) : undefined
  // agent definitions: declaration -> { kind, suffix | own inbox | actor, methods }
  const defs = new Map()
  for (const n of all) {
    if (!ts.isVariableDeclaration(n) || !n.initializer) continue
    const r = rootCall(n.initializer)
    if (!r || !ts.isIdentifier(r.expression)) continue
    const callee = r.expression.text
    if (callee === "defineAgent" || callee === "helperAgent") {
      // (a helper's definition: `defineAgent(spec)`, or `helperAgent(role, spec)`, its envelope's, decision 566)
      const spec = r.arguments[callee === "helperAgent" ? 1 : 0]
      const name = objProp(spec, "name")?.initializer?.getText(sf) ?? ""
      const k = /^helper\.(\w+)$/.exec(name)
      // (the methods an object literal, or a const naming one)
      let methods = objProp(spec, "methods")?.initializer
      if (methods && ts.isIdentifier(methods)) {
        const d = all.find((x) => ts.isVariableDeclaration(x) && ts.isIdentifier(x.name) && x.name.text === methods.text && x.initializer)
        methods = d?.initializer
      }
      if (k && methods !== undefined && !ts.isObjectLiteralExpression(methods)) throw new Error(`${name}: its methods are neither an object literal nor a const naming one`)
      if (k) defs.set(n, { kind: "helper", suffix: suffix.get(k[1]), methods: methods ? methods.properties.map((p) => p.name.getText(sf)) : [] })
    } else if (callee === "inboxOf" && r.arguments[0]?.getText(sf) === "helper.inbox") defs.set(n, { kind: "helper", suffix: suffix.get("inbox"), methods: [] })
    else if (callee === "actorAgent" && n.initializer !== r) defs.set(n, { kind: "actorHost" })
  }
  // (two definitions of one helper type, the implemented one and a test client of it with a method it lacks,
  // `AbsentLog`: their methods together)
  const helperBySuffix = new Map()
  for (const d of defs.values()) if (d.kind === "helper") {
    const h = helperBySuffix.get(d.suffix)
    helperBySuffix.set(d.suffix, h === undefined ? d : { ...h, methods: [...new Set([...h.methods, ...d.methods])] })
  }

  /** The agent type a client expression's `X` names, or undefined. */
  const typeOf = (x) => {
    if (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) return typeOf(x.expression)
    if (ts.isIdentifier(x)) {
      const d = declOf(x)
      if (d && defs.get(d)?.kind === "helper") return { kind: "own", suffix: defs.get(d).suffix }
      // a reflective type: `types.find((t) => ... m.name === "<a>" ... m.name === "<b>")` of `Reflection.getAllAgentTypes`
      if (d && ts.isVariableDeclaration(d) && d.initializer) {
        const t = d.initializer.getText(sf)
        const src = declOfText(d.initializer)
        if (/\.find\(/.test(t) && src && /Reflection\.getAllAgentTypes/.test(src)) {
          const names = [...t.matchAll(/m\.name === "(\w+)"/g)].map((m) => m[1])
          const h = [...helperBySuffix.values()].filter((h) => names.length > 0 && names.every((m) => h.methods.includes(m)))
          if (h.length === 1) return { kind: "peerComponent", suffix: h[0].suffix }
        }
      }
      return undefined
    }
    if (ts.isCallExpression(x) && ts.isIdentifier(x.expression)) {
      // a function that defines a client of another component's type by a helper's methods (
      // `defineAgent({ name, ..., methods: <a helper's methods const> })`): that helper, in a peer component
      const fd = declOf(x.expression)
      const ft = fd && ts.isVariableDeclaration(fd) && fd.initializer ? fd.initializer.getText(sf) : ""
      const via = /(?:defineAgent\(|helperAgent\("\w+", )\{[\s\S]*?\bmethods: (\w+)/.exec(ft)?.[1]
      if (via !== undefined) {
        const h = [...defs.entries()].find(([d, v]) => v.kind === "helper" && d.initializer && new RegExp(`methods: ${via}\\b`).test(d.initializer.getText(sf)))
        if (h !== undefined) return { kind: "peerComponent", suffix: h[1].suffix }
      }
      if (x.expression.text === "inboxOf") return x.arguments[0]?.getText(sf) === "helper.inbox" ? { kind: "own", suffix: suffix.get("inbox") } : { kind: "anyInbox" }
      if (x.expression.text === "agentOf") return { kind: "actor" }
      // (a refused call's origin, decision 569: any component's inbox, or a calling peer's agent, by its fixed `refused`)
      if (x.expression.text === "refusedClient") return { kind: "origin" }
    }
    return undefined
  }
  // (the initializer text of the identifier a `.find(` is called on)
  const declOfText = (init) => {
    const c = ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) ? init.expression.expression : undefined
    const d = c && ts.isIdentifier(c) ? declOf(c) : undefined
    return d && ts.isVariableDeclaration(d) && d.initializer ? d.initializer.getText(sf) : undefined
  }
  /** A client expression's target, or undefined: `X.client.get(` and its kin, or a call of a client function. */
  const clientFns = new Map()
  const clientOf = (n) => {
    if (!ts.isCallExpression(n)) return undefined
    const e = n.expression
    if (ts.isPropertyAccessExpression(e) && ["get", "getPhantom", "newPhantom"].includes(e.name.text) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "client") {
      const t = typeOf(e.expression.expression)
      if (t === undefined) unfollowed.push(`line ${lineOf(n)}: a client of an agent type it cannot name (${e.expression.expression.getText(sf)})`)
      return t
    }
    // (a client function of any inbox given its own component's type, `inboxAt(helper.inbox, name)`, decision 591: its own)
    if (ts.isIdentifier(e)) { const d = declOf(e); if (d && clientFns.has(d)) return clientFns.get(d).kind === "anyInbox" && n.arguments[0]?.getText(sf) === "helper.inbox" ? { kind: "own", suffix: suffix.get("inbox") } : clientFns.get(d) }
    return undefined
  }
  const isEffectCall = (n, names) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.expression.getText(sf) === "Effect" && names.includes(n.expression.name.text)
  const fnOf = (n) => { while (n && !(ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n))) n = n.parent; return n }
  const sites = [] // { node, target, method }
  const boundDone = new Set()
  const sameTarget = (a, b) => a !== undefined && b !== undefined && a.kind === b.kind && a.suffix === b.suffix
  /** Every use of a client binding: a method; a kept client's (`kept`) also each keeping of it, `c ??= yield* <client>`,
   *  that client's target the same. */
  const bind = (id, target, kept = false) => {
    if (!ts.isIdentifier(id)) { unfollowed.push(`line ${lineOf(id)}: a client bound to a pattern`); return }
    const sym = symOf(id)
    if (boundDone.has(sym)) return
    boundDone.add(sym)
    const scope = fnOf(id.parent.parent) ?? sf
    walk(scope, (r) => {
      if (r === id || !ts.isIdentifier(r) || symOf(r) !== sym) return
      const p = r.parent
      if (kept && ts.isBinaryExpression(p) && p.left === r && p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken &&
        ts.isYieldExpression(p.right) && p.right.asteriskToken && p.right.expression && sameTarget(clientOf(p.right.expression), target)) return
      if (ts.isPropertyAccessExpression(p) && p.expression === r) {
        if (p.name.text === "method") {
          const c = p.parent
          const a = ts.isCallExpression(c) ? c.arguments[0] : undefined
          if (a && ts.isStringLiteral(a)) sites.push({ node: c, target, method: a.text })
          else unfollowed.push(`line ${lineOf(r)}: a reflective method it cannot name`)
        } else sites.push({ node: p, target, method: p.name.text })
      } else unfollowed.push(`line ${lineOf(r)}: a client (${r.text}) used other than by a method`)
    })
  }
  const wrappers = new Map() // declaration of a wrapper function -> [{ index, target }]
  /** Where a client expression goes. */
  const follow = (c, target) => {
    let p = c.parent
    while (ts.isParenthesizedExpression(p) && p.parent && !ts.isPropertyAccessExpression(p.parent)) p = p.parent
    if (isEffectCall(p, ["flatMap", "andThen"]) && p.arguments[0] === c) {
      const f = p.arguments[1]
      if (f && (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && f.parameters[0]) return bind(f.parameters[0].name, target)
      if (f && ts.isIdentifier(f)) {
        const d = declOf(f)
        if (d && ts.isParameter(d)) {
          const fn = d.parent
          const decl = fn.parent
          if (ts.isVariableDeclaration(decl)) { wrappers.set(decl, [...(wrappers.get(decl) ?? []), { index: fn.parameters.indexOf(d), target }]); return }
        }
      }
      return void unfollowed.push(`line ${lineOf(c)}: a client's callback it cannot follow`)
    }
    if (ts.isYieldExpression(p) && p.asteriskToken) {
      const q = p.parent
      if (ts.isVariableDeclaration(q)) return bind(q.name, target)
      // (a kept client: `c ??= yield* client`, `c` a `let` first undefined, ticket 146)
      if (ts.isBinaryExpression(q) && q.right === p && q.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken && ts.isIdentifier(q.left)) {
        const d = declOf(q.left)
        const init = d && ts.isVariableDeclaration(d) ? d.initializer : undefined
        if (d && ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(d.parent) && (d.parent.flags & ts.NodeFlags.Let) && (init === undefined || init.getText(sf) === "undefined")) return bind(d.name, target, true)
      }
      if (ts.isParenthesizedExpression(q) && ts.isPropertyAccessExpression(q.parent)) return void sites.push({ node: q.parent, target, method: q.parent.name.text })
    }
    // a function whose result is the client (`inboxClient`): its calls are clients
    let r = c
    // (or mapped to a client of the same methods, `Effect.map(client, f)`: `inboxAt`'s slot client, decision 591)
    while (r.parent && ((isEffectCall(r.parent, ["andThen"]) && r.parent.arguments.at(-1) === r) || (isEffectCall(r.parent, ["map"]) && r.parent.arguments[0] === r))) r = r.parent
    if (ts.isArrowFunction(r.parent) && r.parent.body === r && ts.isVariableDeclaration(r.parent.parent)) {
      if (!clientFns.has(r.parent.parent)) { clientFns.set(r.parent.parent, target); return "fn" }
      return
    }
    unfollowed.push(`line ${lineOf(c)}: a client it cannot follow (${c.getText(sf).slice(0, 60)})`)
  }
  // clients, to a fixed point over client functions
  const followed = new Set()
  for (let again = true; again;) {
    again = false
    for (const n of all) {
      if (followed.has(n)) continue
      const t = clientOf(n)
      if (t === undefined) continue
      followed.add(n)
      if (follow(n, t) === "fn") again = true
    }
  }
  // wrappers' calls: the callback at the wrapper's index is a client's
  for (let again = true; again;) {
    again = false
    for (const n of all) {
      if (followed.has(n) || !ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) continue
      const w = wrappers.get(declOf(n.expression))
      if (!w) continue
      followed.add(n)
      for (const { index, target } of w) {
        const f = n.arguments[index]
        if (f && (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && f.parameters[0]) bind(f.parameters[0].name, target)
        else {
          const d = f && ts.isIdentifier(f) ? declOf(f) : undefined
          if (d && ts.isParameter(d) && ts.isVariableDeclaration(d.parent.parent)) { wrappers.set(d.parent.parent, [...(wrappers.get(d.parent.parent) ?? []), { index: d.parent.parameters.indexOf(d), target }]); again = true }
          else unfollowed.push(`line ${lineOf(n)}: a wrapper's callback it cannot follow`)
        }
      }
    }
  }

  // the capability gates, each the smallest node of its kind around its anchor, which must occur once
  const nodeAt = (at, kind) => { let best; for (const n of all) if (n.getStart(sf) <= at && at < n.end && n.kind === ts.SyntaxKind[kind]) best = n; return best }
  const gates = GATES.map((g) => {
    const at = text.indexOf(g.anchor)
    // (around the anchor's last character: a declaration starts at its name, after `const`)
    const n = at >= 0 && text.indexOf(g.anchor, at + 1) < 0 ? nodeAt(at + g.anchor.length - 1, g.kind) : undefined
    if (n === undefined) unfollowed.push(`the ${g.cap} gate \`${g.anchor}\` (${g.kind}) is not found once`)
    return n
  })
  // parameters that default to `false` (`viaSender = false`), and the branches each guards: `p ? a : b`'s `a`, `if (p)`'s
  // then-branch
  const flags = all.filter((n) => ts.isParameter(n) && n.initializer?.kind === ts.SyntaxKind.FalseKeyword && ts.isArrowFunction(n.parent) && ts.isVariableDeclaration(n.parent.parent)).map((p) => {
    const sym = symOf(p.name), fn = p.parent.parent, fnSym = symOf(fn.name)
    const branches = []
    walk(p.parent.body, (n) => {
      if (ts.isConditionalExpression(n) && ts.isIdentifier(n.condition) && symOf(n.condition) === sym) branches.push(n.whenTrue)
      if (ts.isIfStatement(n) && ts.isIdentifier(n.expression) && symOf(n.expression) === sym) branches.push(n.thenStatement)
    })
    const refs = all.filter((n) => ts.isIdentifier(n) && n !== fn.name && symOf(n) === fnSym)
    return { index: p.parent.parameters.indexOf(p), branches, refs }
  }).filter((f) => f.branches.length > 0)
  const contains = (n) => ([a, b]) => n.pos >= a && n.end <= b
  /** The declarations a root reaches, with `holes` (nodes) cut: what lies in them is neither walked nor reached. */
  const reach = (root, holes) => {
    const spans = [], seen = new Set([root]), work = [root], via = new Map()
    const cut = holes.map((h) => [h.pos, h.end])
    const inside = (n) => spans.some(contains(n)) && !cut.some(contains(n))
    const visit = (n, d) => {
      if (cut.some(contains(n))) return
      if (ts.isIdentifier(n)) for (const x of symOf(n)?.declarations ?? []) {
        if (seen.has(x) || defs.has(x) || x.getSourceFile() !== sf) continue
        if (!(ts.isVariableDeclaration(x) || ts.isFunctionDeclaration(x))) continue
        if (spans.some(contains(x))) continue
        seen.add(x); work.push(x); via.set(x, d)
      }
      ts.forEachChild(n, (c) => visit(c, d))
    }
    while (work.length > 0) { const d = work.pop(); spans.push([d.pos, d.end]); visit(d, d) }
    const path = (n) => { const out = []; let d = [...seen].filter((x) => n.pos >= x.pos && n.end <= x.end).sort((a, b) => (a.end - a.pos) - (b.end - b.pos))[0]; while (d) { out.push(`${d.name?.getText(sf) ?? "root"}:${lineOf(d)}`); d = via.get(d) } return out.join(" <- ") }
    return { inside, path }
  }
  /** `reach`, with each flag's branches cut while every reached use of its function is a call that leaves it `false`
   *  (passes nothing there, or `false`): the greatest such set, by cutting all, then restoring any a reached use sets. */
  const reachCut = (root, gateHoles) => {
    let on = new Set(flags)
    for (;;) {
      const r = reach(root, [...gateHoles, ...[...on].flatMap((f) => f.branches)])
      const set = [...on].filter((f) => f.refs.some((ref) => {
        if (!r.inside(ref)) return false
        const call = ref.parent
        if (!ts.isCallExpression(call) || call.expression !== ref) return true
        const a = call.arguments[f.index]
        return a !== undefined && a.kind !== ts.SyntaxKind.FalseKeyword
      }))
      if (set.length === 0) return r
      for (const f of set) on.delete(f)
    }
  }
  const roots = {
    actor: [...defs].find(([, d]) => d.kind === "actorHost")?.[0],
    sender: [...defs].find(([, d]) => d.suffix === suffix.get("sender"))?.[0],
    creator: [...defs].find(([, d]) => d.suffix === suffix.get("creator"))?.[0]
  }
  for (const [k, v] of Object.entries(roots)) if (!v) throw new Error(`no root region for the ${k}`)
  const memo = new Map()
  const reachedBy = (kind, gatesOff) => {
    const key = `${kind} ${gatesOff.join(",")}`
    if (!memo.has(key)) {
      const r = reachCut(roots[kind], gatesOff.map((i) => gates[i]).filter((g) => g !== undefined))
      memo.set(key, sites.filter((s) => r.inside(s.node)).map((s) => ({ ...s, path: () => r.path(s.node) })))
    }
    return memo.get(key)
  }
  return { reachedBy, unfollowed: [...new Set(unfollowed)] }
}

/** The capabilities of each actor agent type, from the application (src/cards.ts's `capabilities`, `npm run cards`). */
const capabilitiesNow = () => JSON.parse(execFileSync("npm", ["run", "cards", "--silent", "--", "--capabilities"], { cwd: DIR, encoding: "utf8" }))

/** Refusals of a golem.yaml against a source's reached calls, the pairs checked, and the exemptions used. */
const check = (yaml, text, caps) => {
  const { reachedBy, unfollowed } = analyse(text)
  const holders = cardsOf(yaml)
  // components and prefixes, from the helper types the cards name (every actor is granted every component's inbox)
  const prefixOf = new Map()
  for (const [, h] of holders) for (const g of h.invoke) {
    const [comp, type] = g.split("/")
    const m = /^(Shem[A-Za-z0-9]*?)(Inbox|Sender|Creator|Reaper)$/.exec(type)
    if (m) prefixOf.set(comp, m[1])
  }
  const comps = [...prefixOf.keys()]
  const kindOf = (holder) => [...prefixOf.values()].some((p) => holder === `${p}Sender`) ? "sender" : [...prefixOf.values()].some((p) => holder === `${p}Creator`) ? "creator" : "actor"
  const actors = new Set([...holders.keys()].filter((h) => kindOf(h) === "actor"))
  const refusals = unfollowed.map((u) => `cannot follow: ${u}`)
  const pairs = new Set(), exempted = new Set()
  for (const [holder, h] of holders) {
    const kind = kindOf(holder)
    const own = kind === "actor" ? [...h.invoke].map((g) => g.split("/")).find(([, t, m]) => t === holder && m === "deliver")?.[0]
      : [...prefixOf].find(([, p]) => holder === `${p}${kind === "sender" ? "Sender" : "Creator"}`)[0]
    if (own === undefined) { refusals.push(`${holder}: its component is not known (its card grants no deliver to itself)`); continue }
    let gatesOff = []
    if (kind === "actor") {
      const c = caps[holder]
      if (c === undefined) { refusals.push(`${holder}: its capabilities are not known (npm run cards -- --capabilities)`); continue }
      gatesOff = GATES.flatMap((g, i) => c[g.cap] === true ? [] : [i])
    }
    // (its peers: the actor types its card grants any invoke on)
    const peers = [...new Set([...h.invoke].map((g) => g.split("/")).filter(([, t]) => actors.has(t)).map(([c, t]) => `${c}/${t}`))]
    const peerComps = [...new Set([own, ...peers.map((p) => p.split("/")[0])])]
    for (const s of reachedBy(kind, gatesOff)) {
      const targets = s.target.kind === "own" ? [`${own}/${prefixOf.get(own)}${s.target.suffix}`]
        : s.target.kind === "peerComponent" ? peerComps.map((c) => `${c}/${prefixOf.get(c)}${s.target.suffix}`)
          : s.target.kind === "anyInbox" ? comps.map((c) => `${c}/${prefixOf.get(c)}Inbox`)
            : s.target.kind === "origin" ? [...comps.map((c) => `${c}/${prefixOf.get(c)}Inbox`), ...peers]
            : peers.length > 0 ? peers : [`${own}/an actor type`]
      for (const t of targets) {
        const [comp, type] = t.split("/")
        const e = EXEMPT.find((e) => e.kind === kind && e.method === s.method && e.target === s.target.kind && e.own === (comp === own) && text.includes(e.premise))
        if (e !== undefined) { exempted.add(`${holder} ${type}.${s.method}`); continue }
        pairs.add(`${holder} ${t} ${s.method}`)
        if (!h.invoke.has(`${t}/${s.method}`) && !h.invoke.has(`${t}/*`)) refusals.push(`${holder} calls ${type}.${s.method} without a grant${process.argv.includes("--paths") ? ` (${s.path()})` : ""}`)
      }
    }
  }
  return { refusals: [...new Set(refusals)], pairs, exempted }
}

const yaml = readFileSync(YAML, "utf8")
const source = readFileSync(SRC, "utf8")
const caps = capabilitiesNow()
let failed = false
const base = check(yaml, source, caps)
if (base.refusals.length === 0) console.log(`ok - cards-calls (${base.pairs.size} pairs; ${base.exempted.size} exempted, EXEMPT)`)
else { failed = true; for (const r of base.refusals) console.log(`not ok - cards-calls: ${r}`) }
if (process.argv.includes("--pairs")) for (const p of [...base.pairs].sort()) console.log(`# ${p}`)

if (process.argv.includes("--mutants")) {
  const mutant = (name, ok, why) => { if (ok) console.log(`ok - cards-calls-mutant-${name}`); else { failed = true; console.log(`not ok - cards-calls-mutant-${name}: ${why}`) } }
  const refusedBy = (r, ...want) => want.every((w) => r.some((x) => x === w || x.startsWith(`${w} (`)))
  const shown = (r) => `refusals: ${r.slice(0, 3).join("; ") || "none"}`
  // a grant the check proves needed, taken out of golem.yaml in memory: the input slot's release on an actor
  {
    const grant = '"agent(?env/shemgolem:effect-main/ShemInbox(*)) @ ?agent : invoke : inRelease"'
    const card = yaml.indexOf("\n  ShemDesk:\n"), at = yaml.indexOf(grant, card)
    const proven = base.pairs.has("ShemDesk shemgolem:effect-main/ShemInbox inRelease")
    const r = check(yaml.slice(0, yaml.lastIndexOf("\n", at)) + yaml.slice(yaml.indexOf("\n", at)), source, caps).refusals
    mutant("card-drops-release", card >= 0 && at > card && proven && refusedBy(r, "ShemDesk calls ShemInbox.inRelease without a grant"), shown(r))
  }
  // a function every actor reaches (`deliverTo`, from its flush), with a statement added at the start of its body
  const fnAt = source.indexOf("  const deliverTo = (")
  const intoDeliverTo = (src, stmt) => { const f = src.indexOf("  const deliverTo = ("), b = src.indexOf("Effect.gen(function* () {", f) + "Effect.gen(function* () {".length; return src.slice(0, b) + `\n    ${stmt}` + src.slice(b) }
  // a call added there: a starter's settle on its function's worker, which no card grants
  {
    const r = check(yaml, intoDeliverTo(source, "yield* Effect.scoped(Effect.flatMap(ShemFunction.client.get({ handle: given }), (c: any) => c.settle.trigger({})))"), caps).refusals
    mutant("call-added", fnAt >= 0 && refusedBy(r, "ShemDesk calls ShemFunction.settle without a grant", "ShemCounter calls ShemFunction.settle without a grant", "ShemRelay calls ShemOtherFunction.settle without a grant"), shown(r))
  }
  // the same call in a new function that only deliverTo calls: found only through the call graph's closure
  {
    const withFn = source.slice(0, fnAt) + "  const settleInput = (handle: string) => Effect.scoped(Effect.flatMap(ShemFunction.client.get({ handle }), (c: any) => c.settle.trigger({})))\n" + source.slice(fnAt)
    const unreached = check(yaml, withFn, caps).refusals
    const r = check(yaml, intoDeliverTo(withFn, "yield* settleInput(given)"), caps).refusals
    mutant("reached-through-graph", unreached.length === 0 && refusedBy(r, "ShemDesk calls ShemFunction.settle without a grant"), `${shown(r)}; before the call: ${shown(unreached)}`)
  }
  // a client the check cannot follow: handed on as a value, not to a callback
  {
    const r = check(yaml, intoDeliverTo(source, "yield* Effect.succeed(ShemFunction.client.get({ handle: given }))"), caps).refusals
    mutant("client-escapes", r.some((x) => x.startsWith("cannot follow:")), shown(r))
  }
  // a kept client (ticket 146): its method is a call like any other's, and handed on as a value it cannot be followed
  {
    const keep = "let kept: any = undefined\n    kept ??= yield* ShemFunction.client.get({ handle: given })\n    "
    const r = check(yaml, intoDeliverTo(source, `${keep}yield* kept.settle.trigger({})`), caps).refusals
    mutant("kept-client-call", fnAt >= 0 && refusedBy(r, "ShemDesk calls ShemFunction.settle without a grant", "ShemCounter calls ShemFunction.settle without a grant"), shown(r))
    const r2 = check(yaml, intoDeliverTo(source, `${keep}yield* Effect.succeed(kept)`), caps).refusals
    mutant("kept-client-escapes", r2.some((x) => x.startsWith("cannot follow:")), shown(r2))
  }
  // a flag's cut branch taken: the actor's flush passes `viaSender`, so its wires go through the sender's deliver
  {
    const call = "yield* deliverTo(cache, to.actor, key, at === undefined ? toJson(wire) : later(at, toJson(wire)), DURABLE)"
    const r = check(yaml, source.replace(call, call.slice(0, -1) + ", true)"), caps).refusals
    mutant("flag-set", source.includes(call) && refusedBy(r, "ShemCounter calls ShemSender.deliver without a grant"), shown(r))
  }
  // a gate's anchor gone: refused, never a gate silently dropped (nor one silently widened)
  {
    const r = check(yaml, source.replace(GATES[0].anchor, GATES[0].anchor.replace("return", "return  ")), caps).refusals
    mutant("gate-lost", r.some((x) => x.includes("gate") && x.includes("not found once")), shown(r))
  }
  // an actor's capability not had: an actor that calls no function reaches no function gate (ShemCounter), and one
  // said to call none while it does is refused its input slot's push
  {
    const r = check(yaml, source, { ...caps, ShemDesk: { ...caps.ShemDesk, functions: false } }).refusals
    const r2 = check(yaml, source, { ...caps, ShemCounter: { ...caps.ShemCounter, functions: true } }).refusals
    mutant("capability-gated", r.length === 0 && caps.ShemCounter?.functions === false && refusedBy(r2, "ShemCounter calls ShemInbox.inPush without a grant"), `${shown(r)}; ${shown(r2)}`)
  }
  // the exemption's premise gone: inboxMade asks the creator for its own component's inbox too, which it may not read
  {
    const r = check(yaml, source.replace(EXEMPT[0].premise, "if ("), caps).refusals
    mutant("creator-own-inbox", source.includes(EXEMPT[0].premise) && refusedBy(r, "ShemCreator calls ShemInbox.read without a grant"), shown(r))
  }
}
process.exit(failed ? 1 : 0)
