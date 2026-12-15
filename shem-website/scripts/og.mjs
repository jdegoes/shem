// Render the social card (public/og-card.png, 1200x630) from HTML in the site's style:
// the headline on the left, a clay still from the decks (clockwork lit inside
// clay) in the right third, graded warm and dark and masked into the ember glow.
import { chromium } from "playwright"
import { readFileSync } from "node:fs"

const font = (p) => readFileSync(new URL(`../node_modules/${p}`, import.meta.url)).toString("base64")
const serif = font("@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2")
const serifI = font("@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2")
const sans = font("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2")
const logo = readFileSync(new URL("../src/assets/logo.svg", import.meta.url), "utf8")
const still = readFileSync(new URL("../public/open-mic/title.jpg", import.meta.url)).toString("base64")

const html = `<!doctype html><html><head><style>
@font-face { font-family: S; src: url(data:font/woff2;base64,${serif}); }
@font-face { font-family: S; font-style: italic; src: url(data:font/woff2;base64,${serifI}); }
@font-face { font-family: I; src: url(data:font/woff2;base64,${sans}); font-weight: 100 900; }
html, body { margin: 0; width: 1200px; height: 630px; }
body { background: #0e0c0a; color: #f3ede4; font-family: I; position: relative; overflow: hidden; }
.glow { position: absolute; inset: 0; background: radial-gradient(55% 60% at 30% 10%, rgba(240,120,70,.28), transparent 70%), radial-gradient(40% 60% at 80% 55%, rgba(240,120,70,.16), transparent 70%); }
.still { position: absolute; right: 0; top: 40px; width: 440px; height: 590px; background: url(data:image/jpeg;base64,${still}) -350px 110px / 790px auto no-repeat; filter: saturate(.9) brightness(.95) contrast(1.05); -webkit-mask-image: radial-gradient(235px 235px at 50% 56%, #000 58%, transparent 100%); }
.grid { position: absolute; inset: 0; background-image: linear-gradient(rgba(255,236,214,.07) 1px, transparent 1px), linear-gradient(90deg, rgba(255,236,214,.07) 1px, transparent 1px); background-size: 60px 60px; -webkit-mask-image: radial-gradient(70% 80% at 30% 20%, #000 10%, transparent 75%); }
.inner { position: absolute; inset: 64px 90px 70px; display: flex; flex-direction: column; }
.brand { display: flex; align-items: center; gap: 18px; font-family: S; font-size: 46px; }
.brand svg { width: 52px; height: 52px; }
h1 { font-family: S; font-weight: 400; font-size: 92px; line-height: .98; letter-spacing: -2px; margin: auto 0 0; }
h1 em { color: #ffb48f; }
p { margin: 30px 0 0; font-size: 27px; line-height: 1.4; color: #c9c0b4; }
.url { position: absolute; right: 0; top: 14px; font-size: 22px; color: #a39a8f; letter-spacing: .02em; }
</style></head><body><div class="glow"></div><div class="grid"></div><div class="still"></div><div class="inner">
<div class="brand">${logo}Shem</div>
<h1>Durable actors<br>and functions<br><em>for Effect.</em></h1>
<p>Actors remember each conversation, document or game.<br>Functions finish what they start.</p>
<div class="url">degoes.net/shem</div></div></body></html>`

const b = await chromium.launch()
const p = await b.newPage({ viewport: { width: 1200, height: 630 } })
await p.setContent(html, { waitUntil: "networkidle" })
await p.screenshot({ path: new URL("../public/og-card.png", import.meta.url).pathname })
await b.close()
