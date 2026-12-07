// Visual review: screenshots of pages at desktop and mobile widths.
// Usage: node scripts/screenshots.mjs [baseUrl] [path...]
import { chromium } from "playwright"
import { mkdirSync } from "node:fs"

const base = process.argv[2] ?? "http://localhost:4321/shem"
const paths = process.argv.slice(3).length ? process.argv.slice(3) : ["/", "/docs/"]
const out = new URL("../shots/", import.meta.url)
mkdirSync(out, { recursive: true })

const browser = await chromium.launch()
for (const [label, viewport] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: label === "mobile" ? 2 : 1, reducedMotion: "reduce", colorScheme: process.env.SCHEME ?? "light" })
  page.on("console", (m) => m.type() === "error" && console.log(`[${label}] console:`, m.text()))
  for (const path of paths) {
    const name = (path.replace(/\W+/g, "-").replace(/^-|-$/g, "") || "home") + "-" + label + (process.env.SCHEME ? "-" + process.env.SCHEME : "")
    const res = await page.goto(base + path, { waitUntil: "networkidle" })
    if (!res?.ok()) console.log(`${path}: HTTP ${res?.status()}`)
    await page.waitForTimeout(400)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (overflow > 0) console.log(`${path} [${label}]: horizontal overflow ${overflow}px`)
    await page.screenshot({ path: new URL(name + "-fold.png", out).pathname })
    await page.screenshot({ path: new URL(name + "-full.jpg", out).pathname, fullPage: true, type: "jpeg", quality: 70 })
  }
  await page.close()
}
await browser.close()
