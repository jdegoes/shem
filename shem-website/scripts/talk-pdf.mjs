// The talk as a PDF, a fallback for the venue: every slide with every step
// shown, one 1920×1080 page each. Build first, then: npm run talk:pdf
// (writes talk.pdf, ignored by git). Uses `astro preview` on port 4330.
import { spawn, spawnSync } from "node:child_process"
import { chromium } from "playwright"

const port = 4330
const astro = new URL("../node_modules/.bin/astro", import.meta.url).pathname
const server = spawn(astro, ["preview", "--port", String(port)], { stdio: "ignore" })
const url = `http://localhost:${port}/shem/talk/?print`
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(url)).ok) break } catch {}
    if (i > 60) throw new Error("astro preview did not start")
    await new Promise((r) => setTimeout(r, 500))
  }
  const browser = await chromium.launch()
  const page = await browser.newPage()
  await page.goto(url, { waitUntil: "networkidle" })
  await page.pdf({ path: "talk.pdf", width: "1920px", height: "1080px", printBackground: true })
  await browser.close()
  console.log("wrote talk.pdf")
} finally {
  // astro preview keeps a managed server: stop it, not only the process we started
  spawnSync(astro, ["preview", "stop"], { stdio: "ignore" })
  server.kill()
}
