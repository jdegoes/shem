// The schema document the site serves (public/schema/shem-output.json, at /shem/schema/shem-output.json) checked
// before each build (ticket 79): JSON Schema 2020-12, and, where the core is built beside the site (../shem/dist), equal
// to what `shem output-schema` prints. Pages' CI builds the site alone, without the core: there only the first is
// checked, and the core's own tests (test/cli-output.ts, OUT8) hold the copy equal. To rewrite it:
//   npm run output-schema   (from the core's dist: npm run build in ../shem first)
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const site = join(dirname(fileURLToPath(import.meta.url)), "..")
const file = join(site, "public", "schema", "shem-output.json")
const cli = join(site, "..", "shem", "dist", "src", "shem", "Cli.js")
const write = process.argv[2] === "--write"

if (write) {
  if (!existsSync(cli)) { console.error(`output-schema: ${cli} is not built (npm run build in ../shem)`); process.exit(1) }
  const { outputSchema } = await import(pathToFileURL(cli).href)
  writeFileSync(file, `${JSON.stringify(outputSchema(), null, 2)}\n`)
  console.log(`output-schema: wrote ${file}`)
  process.exit(0)
}
const served = JSON.parse(readFileSync(file, "utf8"))
if (served.$schema !== "https://json-schema.org/draft/2020-12/schema" || typeof served.commands !== "object") {
  console.error(`output-schema: ${file} is not shem output-schema's document`)
  process.exit(1)
}
if (!existsSync(cli)) {
  console.log("output-schema: ../shem is not built here, so the copy is not compared (the core's tests compare it)")
  process.exit(0)
}
const { outputSchema } = await import(pathToFileURL(cli).href)
if (!isDeepStrictEqual(served, outputSchema())) {
  console.error(`output-schema: ${file} differs from shem output-schema's document: rewrite it with npm run output-schema`)
  process.exit(1)
}
console.log("output-schema: public/schema/shem-output.json is shem output-schema's document")
