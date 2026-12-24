// The envelope of Shem's methods (decision 566, src/wire-bodies.ts) for shem-golem's deploy library (deploy.mjs, step
// 4: the reapers' `revision`, `reap` and `pool`). It reads the protocol from the package's built JavaScript,
// dist/wire-bodies.js (`npm run build`, tsconfig.build.json), never from src/*.ts: Node strips no types in a package
// under node_modules, so a library that imported .ts at runtime would fail once installed (the coordinator's ruling,
// ticket 32). scripts/pack-check.mjs packs the package, installs it and imports this from there, and checks that
// dist/wire-bodies.js is src/wire-bodies.ts built as it is now. The scripts' own envelope (scripts/envelope.mjs) reads
// the source and takes `answerOf` from here.
import { PROTOCOL } from "./dist/wire-bodies.js"
export { PROTOCOL }
/** An enveloped method's three parameters as `golem agent invoke` takes them: the protocol, the body as JSON, and
 *  `refuseTo`, the call's origin, "" for none (a deploy waits for its own answer, decision 569). */
export const envelope = (body, p = PROTOCOL, refuseTo = "") => [String(p), JSON.stringify(JSON.stringify(body)), JSON.stringify(refuseTo)]
/** An enveloped method's answer as the CLI prints it (`resultJson.value`, its `--format json`): a result, since the
 *  method declares its refusal as its error, `{ kind: "result", value: { tag, value } }`. Its `ok`'s value, or, for
 *  its `err`, an Error naming the refusal. Any other value's own `value`, as before the envelope. */
export const answerOf = (v) => {
  if (v?.kind !== "result") return v?.value
  const { tag, value } = v.value ?? {}
  if (tag === "err") throw new Error(`refused: ${JSON.stringify(value?.value?.fields?.map((f) => f.value) ?? value)}`)
  return value?.value
}
