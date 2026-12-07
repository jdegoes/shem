// Visual review of single elements at 2x: node scripts/section-shots.mjs url width selector...
import { chromium } from "playwright"
const [url, width, ...sels] = process.argv.slice(2)
const b = await chromium.launch()
const p = await b.newPage({ viewport: { width: +width, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" })
await p.goto(url, { waitUntil: "networkidle" })
for (const [i, s] of sels.entries()) {
  const el = p.locator(s).first()
  await el.screenshot({ path: new URL(`../shots/el-${width}-${i}.png`, import.meta.url).pathname })
}
// report elements wider than the viewport
const wide = await p.evaluate(() => [...document.querySelectorAll("body *")].filter(e => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest("pre")).slice(0, 8).map(e => e.tagName + "." + e.className + " " + Math.round(e.getBoundingClientRect().right)))
console.log(wide.join("\n"))
await b.close()
