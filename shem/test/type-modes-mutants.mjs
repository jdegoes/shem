// The mutants of a type's modes (ticket 511: `GET /<actor>?modes`), each applied to the built code and judged by
// test/type-modes.ts:
// - no-route: Http.handler does not serve the route (dist/src/shem/Http.js), so `?modes` is the listing: MODES1 finds
//   no modes array.
// - path-unread: `inspectionPath` does not read `?modes` (dist/src/shem/internal/inspection.js): the listing again.
// - no-next: the body reads no machine's `next` (dist/src/shem/internal/statics.js): MODES1 finds paying's next gone.
// - implementation-next-lost: `Actor.implement`'s copy of its node keeps no `next` (dist/src/shem/internal/implement.js):
//   the root's next is gone, review's own kept; MODES1.
// - flat: a machine's own modes are not served (statics.js): MODES1 finds review's modes empty.
// - kind-swapped: a call is served as a machine and a machine as a call (statics.js): MODES1.
// - hosted-unchecked: a provider that does not host the type is not answered 501 (Http.js): MODES5.
// - cli-unindented: `shem modes` does not indent a machine's own modes (dist/src/shem/cli/modes.js): MODES6.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when its check fails in its own words (`expect`). Self-test: `shem methods`' older-Shem message changed
// (dist/src/shem/cli/methods.js, loaded by type-modes.ts through cli/modes.js), which no MODES check reaches, must be
// reported not caught.
// Run after `npm run build` (npm test does): node test/type-modes-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `type-modes-mutants-${process.pid}`)
const test = "dist/test/type-modes.js"
const targets = {
  modes1: { test, check: "MODES1", style: "seq" },
  modes5: { test, check: "MODES5", style: "seq" },
  modes6: { test, check: "MODES6", style: "seq" }
}
const HTTP = "dist/src/shem/Http.js", STATICS = "dist/src/shem/internal/statics.js", IMPLEMENT = "dist/src/shem/internal/implement.js"
const INSPECTION = "dist/src/shem/internal/inspection.js", CLI = "dist/src/shem/cli/modes.js", METHODS = "dist/src/shem/cli/methods.js"
const mutants = [
  { name: "no-route", target: "modes1", file: HTTP, edits: [['if (path._tag === "Modes") {', "if (false) {"]], expect: "not an array" },
  { name: "path-unread", target: "modes1", file: INSPECTION, edits: [[': url.searchParams.has("modes") ?', ": false ?"]], expect: "not an array" },
  { name: "no-next", target: "modes1", file: STATICS, edits: [["const next = nextOf(d);", "const next = undefined;"]], expect: "paying.next: undefined" },
  { name: "implementation-next-lost", target: "modes1", file: IMPLEMENT, edits: [["declaringNext(nextOf(node), { ...node, definition })", "declaringNext(undefined, { ...node, definition })"]], expect: "paying.next: undefined" },
  { name: "flat", target: "modes1", file: STATICS, edits: [['modes: kind === "data" ? [] : modesOf(c)', "modes: []"]], expect: "review/: modes []" },
  { name: "kind-swapped", target: "modes1", file: STATICS, edits: [['c.role === "request" ? "call" : "machine"', 'c.role === "request" ? "machine" : "call"']], expect: 'paying.kind: "machine"' },
  { name: "hosted-unchecked", target: "modes5", file: HTTP, edits: [["            if (impl === undefined)\n                return unsupportedResponse(notHosted(provider.platform, d.name, \"modes\"));\n", ""]], expect: "reading 'definition'" },
  { name: "cli-unindented", target: "modes6", file: CLI, edits: [['${"  ".repeat(depth)}', ""]], expect: "+ 'waiting data'" },
  { name: "self-test-methods-message", target: "modes6", file: METHODS, edits: [["serves no ${route.what} (it answered", "serves none (it answered"]], expect: "+ 'waiting data'", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
// (a `seq` file ends at its first failure: each set is the check that failed and every one after it)
const CHECKS = [
  "MODES1 GET /<actor>?modes on Http.handler answers 200 (no-store, JSON) with the hosted implementation's modes in order",
  "MODES2 the modes inspect names an order in (cart, then review with waiting inside it) are among the served ones, at their depth",
  "MODES3 the check refuses a planted twin that drops, adds or reorders a mode, drops a nested one, changes a kind, a target or a tagged next, drops a next or a nested next, or names another actor, and a twin route dropping a mode",
  "MODES4 the mode route asks the provider for the hosted implementation and nothing else (no actor looked up, made or woken), once per known type and not for an unknown type or a refused request; the listing after it is seen asking",
  "MODES5 an unknown actor type (fn among them) is 404; without credentials 401, without a verifier 403; a provider that does not host the type 501 (no-store), saying only the server hosting it can; a POST to the same path is the actor's create",
  "MODES6 shem modes order prints a line per mode (name, kind, target, -> next; nested modes indented), exit 0; --json the route's body; a type without modes prints none and says so; an unknown type or a function exits 2"
]
const from = (i) => CHECKS.slice(i - 1)
const EXACT = {
  "no-route": from(1), "path-unread": from(1), "no-next": from(1), "implementation-next-lost": from(1), "flat": from(1), "kind-swapped": from(1),
  "hosted-unchecked": from(5), "cli-unindented": from(6)
}
process.exit(runBatch({ exact: EXACT, title: "type-modes", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
