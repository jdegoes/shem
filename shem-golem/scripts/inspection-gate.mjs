// Golem's router answers no inspection route before its gate (decision 496; tickets 65 to 69 and 459). The gate is the
// core's `inspectionGate`, the one Http.handler runs (core test/inspection-gate.ts sends it, and Http.handler on memory
// and SQLite, every route class without credentials, with mutants); Golem's router cannot run outside Golem, so its
// order is read from the source, as creator-gate.mjs reads the creator's:
// - inspection-gate: in `inspectionRoute`, nothing is answered before `inspectionGate(inspectionVerifierOf(
//   options.inspection), ...)` but `undefined` (not an inspection route), and its refusal is returned as it is; every
//   call of a route class's answer (`restActors` for the listing, `methodsOne` for the method list, `modesOne` for the modes (ticket 511), `permissionsOne` for the static graph (ticket 512), `inspectOne`,
//   `callsRoute`/`restCalls`/`queuedCalls`, `eventsRoute`, `historyOne`/`actorOplog`; `actorOplog` also inside
//   `queuedCalls`, ticket 67) is after it, or inside another class's answer; and `routed` answers nothing before
//   dispatching a GET to `inspectionRoute` (but the traced test's die), nor tests the method for GET anywhere else.
// - inspection-gate-mutant-<class>: the gate refuses the source with that class answered before the gate (listing,
//   methods, modes, permissions, inspect, calls, queued, events, history), or in `routed` before the dispatch (routed-calls), or with the
//   gate's refusal dropped (refusal-dropped), or with a verifier other than the option's (open-verifier).
// Each refusal names its rule; each mutant counts as caught only by its own: a class's answer called before the gate,
// `after-gate:<answer>` (listing restActors, methods methodsOne, modes modesOne, permissions permissionsOne, inspect inspectOne, calls callsRoute, queued
// queuedCalls, events eventsRoute, history historyOne); routed-calls, `routed-nothing-first`; refusal-dropped, `refusal-returned`;
// open-verifier, `gate-run`. The mutants run by scripts/mutant-runner.mjs (ticket 114): after a control (the source as
// it is refused by no rule judged), and one judged against another rule (inspection-gate-wrong-target: open-verifier
// against `after-gate:restActors`), which must be "not caught".
// Run by test.sh's setup part: node scripts/inspection-gate.mjs [<source>]. Prints `ok - <name>: ...`,
// `not ok - <name>: ...` or `harness error - <name>: ...`; exits 1 on a failure, 2 on a harness error.
import { readFileSync } from "node:fs"
import { runMutants } from "./mutant-runner.mjs"

const path = process.argv[2] ?? new URL("../src/shem-golem.ts", import.meta.url).pathname
const source = readFileSync(path, "utf8")

const GATE = "const refused = yield* inspectionGate(inspectionVerifierOf(options.inspection), web)"
const REFUSAL = "if (refused !== undefined) return respond(refused.status, refused.body)"
const DISPATCH = "if (request.method === \"GET\") { const inspected = yield* inspectionRoute(request); if (inspected !== undefined) return inspected }"
/** Each route class's answer, and where else than after the gate it may be called: inside which other answer. */
const ANSWERS = { restActors: [], methodsOne: [], modesOne: [], permissionsOne: [], inspectOne: [], callsRoute: [], restCalls: ["callsRoute"], queuedCalls: ["callsRoute"], eventsRoute: [], historyOne: [], actorOplog: ["historyOne", "queuedCalls"] }

/** What is wrong with a source, by the gate's rules (`{ rule, text }`): none, if it passes. */
const refusals = (text) => {
  const wrong = []
  const refuse = (rule, why) => wrong.push({ rule, text: why })
  const lineOf = (i) => text.slice(0, i).split("\n").length
  /** A function's text: from `const <name> = ` to the next `\n    const ` at its indentation (the router's closures). */
  const body = (name) => {
    const start = text.indexOf(`\n    const ${name} = `)
    if (start < 0) return undefined
    const end = text.indexOf("\n    const ", start + 1)
    return { start, end: end < 0 ? text.length : end }
  }
  const route = body("inspectionRoute")
  const routed = body("routed")
  if (route === undefined) return [{ rule: "router-found", text: "inspectionRoute not found: the gate reads nothing" }]
  if (routed === undefined) return [{ rule: "router-found", text: "routed not found: the gate reads nothing" }]
  const gate = text.indexOf(GATE, route.start)
  if (gate < 0 || gate > route.end) refuse("gate-run", `inspectionRoute does not run the gate as ${GATE}`)
  const refusal = text.indexOf(REFUSAL, route.start)
  if (refusal < 0 || refusal > route.end || refusal < gate) refuse("refusal-returned", `inspectionRoute does not return the gate's refusal as ${REFUSAL}, after the gate`)
  if (gate >= 0 && gate < route.end) {
    // (before the gate: only `return undefined`, for a request that is no inspection route)
    const before = text.slice(route.start, gate)
    for (const m of before.matchAll(/\breturn\b(?! undefined\b)/g)) refuse("route-nothing-first", `line ${lineOf(route.start + m.index)}: inspectionRoute answers before the gate: ${text.slice(route.start + m.index, route.start + m.index + 100).split("\n")[0]}`)
  }
  // (each class's answer called only after the gate, or inside the answer that owns it)
  const after = refusal >= 0 ? refusal : route.end
  for (const [name, owners] of Object.entries(ANSWERS)) {
    const at = [...text.matchAll(new RegExp(`\\b${name}\\(`, "g"))].map((m) => m.index)
    const definition = text.indexOf(`const ${name} = (`)
    if (definition < 0) { refuse(`defined:${name}`, `${name}'s definition not found`); continue }
    if (at.length === 0) refuse(`called:${name}`, `${name} is never called: the gate reads nothing of it`)
    for (const i of at) {
      if (i > after && i < route.end) continue
      if (owners.some((o) => { const b = body(o); return b !== undefined && i > b.start && i < b.end })) continue
      refuse(`after-gate:${name}`, `line ${lineOf(i)}: ${name} called where the gate has not run: ${text.slice(i, i + 80).split("\n")[0]}`)
    }
  }
  // (routed: nothing answered before the GET dispatch, but the traced test's die; no other test of GET)
  const dispatch = text.indexOf(DISPATCH, routed.start)
  if (dispatch < 0 || dispatch > routed.end) refuse("dispatch-first", `routed does not dispatch a GET first as ${DISPATCH}`)
  else {
    const before = text.slice(routed.start, dispatch)
    for (const m of before.matchAll(/\breturn\b/g)) {
      const line = before.slice(before.lastIndexOf("\n", m.index) + 1, before.indexOf("\n", m.index))
      if (!line.includes("x-shem-test-die")) refuse("routed-nothing-first", `line ${lineOf(routed.start + m.index)}: routed answers before the inspection gate: ${line.trim().slice(0, 100)}`)
    }
  }
  for (const m of text.matchAll(/method === "GET"/g)) {
    if (m.index >= dispatch && m.index < dispatch + DISPATCH.length) continue
    refuse("get-in-dispatch", `line ${lineOf(m.index)}: a GET tested outside the inspection dispatch`)
  }
  return wrong
}

const early = (line) => `if (path === undefined) return undefined\n      ${line}\n`
const head = "if (path === undefined) return undefined\n"
process.exit(runMutants({
  gate: "inspection-gate",
  source,
  refusals,
  mutants: [
    { name: "listing", rule: "after-gate:restActors", from: head, to: early("if (path._tag === \"Actors\") { const all = yield* restActors(options.cleanup()!, path.actor); return respond(200, all) }") },
    { name: "methods", rule: "after-gate:methodsOne", from: head, to: early("if (path._tag === \"Methods\") return methodsOne(known.get(path.actor)!)") },
    { name: "modes", rule: "after-gate:modesOne", from: head, to: early("if (path._tag === \"Modes\") return modesOne(known.get(path.actor)!)") },
    { name: "permissions", rule: "after-gate:permissionsOne", from: head, to: early("if (path._tag === \"Permissions\") return permissionsOne(known.get(path.actor)!)") },
    { name: "inspect", rule: "after-gate:inspectOne", from: head, to: early("if (path._tag === \"Inspect\") return yield* inspectOne(known.get(path.actor)!, path.key)") },
    { name: "calls", rule: "after-gate:callsRoute", from: head, to: early("if (path._tag === \"Calls\") return yield* callsRoute(url)") },
    { name: "queued", rule: "after-gate:queuedCalls", from: head, to: early("if (path._tag === \"Calls\") { const q = yield* queuedCalls(options.cleanup()!, {}); return respond(200, q) }") },
    { name: "events", rule: "after-gate:eventsRoute", from: head, to: early("if (path._tag === \"Events\") return eventsRoute()") },
    { name: "history", rule: "after-gate:historyOne", from: head, to: early("if (path._tag === \"History\") return yield* historyOne(known.get(path.actor)!, path.key, url)") },
    { name: "routed-calls", rule: "routed-nothing-first", from: DISPATCH, to: `if (request.method === "GET" && request.url.includes("?calls")) return yield* callsRoute(new URL(request.url, "http://shem"))\n      ${DISPATCH}` },
    { name: "refusal-dropped", rule: "refusal-returned", from: REFUSAL, to: "void refused" },
    { name: "open-verifier", rule: "gate-run", from: "inspectionGate(inspectionVerifierOf(options.inspection), web)", to: "inspectionGate(() => Effect.succeed(true), web)" }
  ],
  // (the open verifier leaves the gate's refusal returned, so every answer is still after it: judged against the
  // listing's rule, it is not caught)
  wrongTarget: { mutant: "open-verifier", rule: "after-gate:restActors" }
}))
