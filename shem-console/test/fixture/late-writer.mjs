// A stand-in for a server that writes in its folder as it stops (ticket 412): a `shem dev` changes its folder for tens
// of milliseconds after SIGTERM, and a `shem serve` that takes its store makes the store's folder (`holdStore`'s
// `mkdir -p`) and writes its lock there. Run by
// test/integration/fixture-leak.test.ts through the fixture's `spawnTethered`, so the tether is loaded and its folder
// is `$SHEM_CONSOLE_TETHER_DIR`. It prints "ready" once its SIGTERM handler is in place. On SIGTERM it waits until its
// folder is gone (its owner removed it, as an owner's exit does), makes it again with a file in it, and exits.
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const dir = process.env.SHEM_CONSOLE_TETHER_DIR
process.once("SIGTERM", () => {
  const again = () => {
    if (existsSync(dir)) return setTimeout(again, 10)
    mkdirSync(join(dir, "tmp"), { recursive: true })
    writeFileSync(join(dir, "store.db.serve.json"), "{}\n")
    process.exit(0)
  }
  again()
})
setInterval(() => {}, 1000)
console.log("ready")
