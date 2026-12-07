// `shem run`: the command line over an application module (test/cli-app.ts).
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"

const ok = (name: string) => console.log(`ok - ${name}`)
const shem = (...args: Array<string>) => {
  const r = spawnSync(process.execPath, ["bin/shem.mjs", ...args], { encoding: "utf8" })
  return { code: r.status, out: r.stdout.trim().split("\n") }
}
const app = "dist/test/cli-app.js"
assert.deepEqual(shem("run", app, "counter", 'upsert:{"start":41}', "next"), { code: 0, out: ["42"] })
assert.deepEqual(shem("run", app, "ticker", "upsert:", "count", '{"to":2}'), { code: 0, out: ['{"element":1}', '{"element":2}', '{"result":"done"}'] })
assert.deepEqual(shem("run", app, "counter", 'upsert:{"start":0}', "fail"), { code: 1, out: ['{"error":"nope"}'] })
assert.equal(shem("run", app, "counter", 'upsert:{"start":0}', "nope").code, 2)
assert.equal(shem("go").code, 2)
ok("CLI1 shem run: a call, a stream line by line, an error, and usage mistakes, with exit codes")
const loadErrors = [
  shem("run", "dist/test/nope.js", "counter", "upsert:", "next"),           // no such module
  shem("run", "dist/test/cli-bad.js", "counter", "upsert:", "next"),        // no Cli.app default export
  shem("run", app, "counter", 'upsert:{"start":0}', "next", "{}", "extra"), // too many arguments
  shem("run", app, "counter", "", "next")                                   // an empty key
]
assert.deepEqual(loadErrors.map((r) => r.code), [2, 2, 2, 2])
const piped = spawnSync("sh", ["-c", `${process.execPath} bin/shem.mjs run ${app} ticker upsert: count '{"to":3}' | head -1`], { encoding: "utf8" })
assert.deepEqual([piped.stdout.trim(), piped.stderr], ['{"element":1}', ""])
ok("CLI2 shem run: load problems and extra arguments are usage mistakes; a reader that stops early is fine")
