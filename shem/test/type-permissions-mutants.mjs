// The mutants of a type's static graph (ticket 512: `GET /<actor>?permissions`), each applied to the built code and
// judged by test/type-permissions.ts:
// - no-route: Http.handler does not serve the route (dist/src/shem/Http.js), so `?permissions` is the listing: PERM1
//   finds other keys.
// - path-unread: `inspectionPath` does not read `?permissions` (dist/src/shem/internal/inspection.js): the listing again.
// - core-dropped: the body leaves out the core capabilities (dist/src/shem/internal/statics.js): PERM1 finds the
//   order's sleep gone.
// - nested-unvisited: `Actor.permissions` reads only an implementation's own slots, not what is declared inside them
//   (dist/src/shem/internal/launch.js): PERM1 finds the function card, called from a mode's mode, gone.
// - hosted-unchecked: a provider that does not host the type is not answered 501 (Http.js): PERM4.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when its check fails in its own words (`expect`). Self-test: the mode route's kinds swapped (statics.js, loaded
// by type-permissions.ts), which no PERM check reads, must be reported not caught.
// Run after `npm run build` (npm test does): node test/type-permissions-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `type-permissions-mutants-${process.pid}`)
const test = "dist/test/type-permissions.js"
const targets = {
  perm1: { test, check: "PERM1", style: "seq" },
  perm4: { test, check: "PERM4", style: "seq" }
}
const HTTP = "dist/src/shem/Http.js", STATICS = "dist/src/shem/internal/statics.js", LAUNCH = "dist/src/shem/internal/launch.js"
const INSPECTION = "dist/src/shem/internal/inspection.js"
const mutants = [
  { name: "no-route", target: "perm1", file: HTTP, edits: [['if (path._tag === "Permissions") {', "if (false) {"]], expect: "keys" },
  { name: "path-unread", target: "perm1", file: INSPECTION, edits: [[': url.searchParams.has("permissions") ?', ": false ?"]], expect: "keys" },
  { name: "core-dropped", target: "perm1", file: STATICS, edits: [["...permissions(impl) });", "...permissions(impl), core: [] });"]], expect: "core: []" },
  { name: "nested-unvisited", target: "perm1", file: LAUNCH, edits: [["                        functions.add(name);\n                }\n                visit(c);\n", "                        functions.add(name);\n                }\n"]], expect: "functions: []" },
  { name: "hosted-unchecked", target: "perm4", file: HTTP, edits: [["            if (impl === undefined)\n                return unsupportedResponse(notHosted(provider.platform, d.name, \"permissions\"));\n", ""]], expect: "reading 'definition'" },
  { name: "self-test-mode-kinds", target: "perm1", file: STATICS, edits: [['c.role === "request" ? "call" : "machine"', 'c.role === "request" ? "machine" : "call"']], expect: "keys", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
// (a `seq` file ends at its first failure: each set is the check that failed and every one after it)
const CHECKS = [
  "PERM1 GET /<actor>?permissions on Http.handler answers 200 (no-store, JSON) with Actor.permissions of the hosted implementation",
  "PERM2 the check refuses a planted twin that drops a function, a called or created type or a core capability, lists one twice, adds one, files a creation as a call, unsorts, drops or adds a key, or names another actor, and a twin route dropping the core capabilities",
  "PERM3 the graph route asks the provider for the hosted implementation and nothing else (no actor looked up, made or woken), once per known type and not for an unknown type or a refused request; an actor made by a call keeps its turn and state; the listing after it is seen asking",
  "PERM4 an unknown actor type (fn among them) is 404; without credentials 401, without a verifier 403; a provider that does not host the type 501 (no-store), saying only the server hosting it can; a POST to the same path is the actor's create"
]
const from = (i) => CHECKS.slice(i - 1)
const EXACT = {
  "no-route": from(1), "path-unread": from(1), "core-dropped": from(1), "nested-unvisited": from(1), "hosted-unchecked": from(4)
}
process.exit(runBatch({ exact: EXACT, title: "type-permissions", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
