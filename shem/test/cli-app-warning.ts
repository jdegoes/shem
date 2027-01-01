// test/cli-warnings.ts's application: cli-app-try.ts's, and a warning of Node's own emitted as it is read (ticket 289),
// once `shem` has started: `process.emitWarning`, its name ShemTestWarning, its code SHEM_TEST_W1.
import application from "./cli-app-try.js"

process.emitWarning("a warning on purpose", { type: "ShemTestWarning", code: "SHEM_TEST_W1" })

export default application
