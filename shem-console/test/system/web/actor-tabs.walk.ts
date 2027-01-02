// Ticket 207, system: the actor detail's Modes, Timers, Outbox, Graph and Agent tabs (guide §4.3, §4.5, §4.15) in
// the real `shem console --web` in a real browser (Chromium under npm test, Firefox and WebKit under npm run
// properties), keyboard only. The gated app's cart is in no mode and sets no timer, so what each tab draws is played
// by #331's capability stub: the cart's real inspect with a mode within a mode, a triggered call's timer and a
// Timer.Sleep's, a send undelivered, a call held and one served; and a `support` harness with a prompt running.
//
// Through every tab (3, 5, 6, 7, 8): at 1280x800 with the actor list open and at 760x900, each tab passes ticket 497's
// layout checks (nothing cut, no card over another or spilling out, one owner a key shown, no selected toggle reading
// as disabled: ticket 521, with a planted pale toggle caught). Timers' DUE is formatted with the full timestamp in
// its title, a Timer.Sleep reads "can't cancel" (ticket 521), and its Cancel is
// disabled with its reason (#216), its footer `x` too; `v` on Modes shows the path as a list, read through the
// accessibility tree as a screen reader would; Enter on Graph opens the neighbour; on Agent, the budget draws a bar
// per running prompt (ticket 551; one at its limit says so, and the tracks line up: ticket 557), and `x` opens the Interrupt dialog naming the prompts, their spend in its SPEND row
// and the running tool call, the dialog passing the same checks.
//
// Use cases 24, 25, 27, 37, 55 and 56 are run end to end by #269; parity with the terminal's (#351) by #334.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { linkOf } from "../../../src/core/routes.ts"
import { actorScreen } from "../../../src/core/screen.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { startStub, type Stub, type Table, tableOf } from "../../fixture/capability-stub.ts"
import { layoutOf, trackEdgesOf } from "./layout-checks.ts"
import { scaled, type Servers, startServers, startWalk, step, type Walk } from "./walk.ts"

const T = copy.tabs207
let servers: Servers, stub: Stub, web: WebConsole, played: Servers, target: string, turn: number
const SUPPORT = "s-1"
const LATER = "2099-01-01T00:00:00.000Z"
const STATIC = { actor: "cart", functions: ["quoteShippingForEveryWarehouseAndCarrierInTheRegion", "price"], calls: ["counter"], creates: ["counter"], core: [] }
beforeAll(async () => {
  servers = await startServers()
  target = (JSON.parse(await servers.dev.shemAsync(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
  const real = JSON.parse(await servers.dev.shemAsync(["inspect", "cart", target, "--json"])) as Record<string, unknown>
  turn = real.turn as number
  const path = `/cart/${encodeURIComponent(target)}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const base = tableOf("shem-sqlite")
  const table: Table = {
    ...base, id: "shem-sqlite-tabs",
    routes: [
      { name: "inspect", method: "GET", match: `^${path}$`, answer: { status: 200, body: {
        ...real,
        mode: { name: "checking-out", state: null, mode: { name: "awaiting-payment", state: null } },
        timers: [{ at: LATER, wire: "invoke", method: "put", timer: "t-207" }, { at: LATER, wire: "invoke", method: "expire" }],
        outbox: [{ to: `counter/${encodeURIComponent("c-207")}`, wire: "invoke" }],
        calls: [{ slot: "charge", key: "", target: "counter/c-207", handle: "r-207" }],
        serving: []
      } as never } },
      // (ticket 550: the cart's static graph, as Shem's 512 answers it, each kind drawn and one empty; a function's
      //  name long enough to wrap at 760)
      { name: "permissions", method: "GET", match: "^/cart\\?permissions$", answer: { status: 200, body: STATIC as never } },
      { name: "inspect", method: "GET", match: `^/support/${SUPPORT}$`, answer: { status: 200, body: {
        actor: "support", key: SUPPORT, turn: 7, readable: true, mode: null, timers: [], outbox: [],
        state: {
          instructions: "Help the customer.", workspace: null, bindings: {}, steers: [],
          history: [
            { role: "user", text: "Where is my order?" },
            { role: "assistant", text: "Let me look.", calls: [{ id: "c1", name: "lookupOrder", input: { id: "o-1" } }] },
            { role: "tool", id: "c1", name: "lookupOrder", result: { status: "paid" }, failed: false }
          ]
        },
        calls: [{ slot: "tool", key: "c2", target: "fn/escalate", handle: "r-9" }],
        serving: [{ handle: "p-running", method: "prompt", caller: "external" }, { handle: "p-second", method: "prompt", caller: "external" }],
        // (ticket 551: a loop harness's spend, two prompts, one at its limit)
        spend: { unit: "steps", limit: 16, prompts: [{ handle: "p-running", steps: 3 }, { handle: "p-second", steps: 16 }] }
      } as never } },
      ...base.routes
    ]
  }
  stub = await startStub(table, servers.dev.url, servers.dev.headers)
  web = await startWebConsole(servers.dev, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "stub", url: stub.url, types: ["counter", "cart", "support"], provider: "sqlite" }]) }
  })
  played = { dev: servers.dev, web, stop: async () => { await web.stop() } }
}, scaled(180_000))
afterAll(async () => { await web?.stop(); await stub?.close(); await servers?.stop() }, scaled(60_000))

const TAB = "main section.detailtab"
const LIST = 'main section[aria-label^="Actors"]:not([hidden])'
const settle = (walk: Walk, ms = 300) => walk.page.evaluate((ms) => new Promise((go) => requestAnimationFrame(() => setTimeout(go, ms))), ms)
const SIZES = [{ width: 1280, height: 800, list: true }, { width: 760, height: 900, list: false }] as const
/** Each tab of the cart, by its key, and what shows it is drawn. */
const TABS = [
  { key: "3", tab: "modes", drawn: '[data-mode="awaiting-payment"]' },
  { key: "5", tab: "timers", drawn: '[data-row="t-207"]' },
  { key: "6", tab: "outbox", drawn: "[data-row]" },
  // (ticket 550: the runtime neighbours, and the static graph read beside them)
  { key: "7", tab: "graph", drawn: '[data-part="static-graph"] dd[data-kind="core"]' }
] as const

/** The layout's failures on the tab shown, gathered with `when` (ticket 497's checks). */
const failuresOf = async (walk: Walk, when: string) => {
  const at = await layoutOf(walk, TAB)
  return [
    ...(at.cut.length > 0 ? [`${when}: cut: ${at.cut.join("; ")}`] : []),
    ...(at.overlap.length > 0 ? [`${when}: cards overlap: ${at.overlap.join("; ")}`] : []),
    ...(at.overflow.length > 0 ? [`${when}: runs outside its card: ${at.overflow.slice(0, 5).join("; ")}`] : []),
    ...(at.clash.length > 0 ? [`${when}: a key with two owners: ${at.clash.join("; ")}`] : []),
    ...(at.toggles.length > 0 ? [`${when}: a toggle reads as disabled: ${at.toggles.join("; ")}`] : [])
  ]
}

describe("the detail's Modes, Timers, Outbox, Graph and Agent tabs, keyboard only", () => {
  for (const size of SIZES) it(`at ${size.width}x${size.height}${size.list ? " with the list open" : ""}: every tab fits, one owner a key, Cancel's reason, the modes list`, async () => {
    const walk = await startWalk({ servers: played })
    try {
      await walk.page.setViewportSize({ width: size.width, height: size.height })
      await walk.page.goto(`${web.origin}${linkOf({ connection: "stub", screen: actorScreen("cart", target, "modes") })}`)
      await walk.page.locator(`${TAB} [data-mode]`).first().waitFor({ timeout: scaled(20_000) })
        .catch(async (e) => { throw new Error(`${String(e)}; at ${walk.page.url()}, the page read: ${(await walk.page.locator("main").textContent())?.slice(0, 1500)}`) })
      if (size.list) assert.isTrue(await walk.page.locator(LIST).isVisible(), `at ${size.width}: the list is open beside the detail`)
      const failed: Array<string> = []
      for (const t of TABS) {
        await walk.press(t.key)
        await walk.page.locator(`${TAB}.t-${t.tab} ${t.drawn}`).first().waitFor({ timeout: scaled(10_000) })
        await settle(walk)
        failed.push(...await failuresOf(walk, `at ${size.width}, ${t.tab}`))
        if (t.tab === "timers") {
          // (the triggered call's Cancel disabled with its reason; the Timer.Sleep's none; the footer's x off, #216)
          const cancel = walk.page.locator(`${TAB} [data-action="cancel-timer"]`)
          assert.strictEqual(await cancel.count(), 1, "one timer has a Cancel")
          assert.isTrue(await cancel.isDisabled())
          assert.strictEqual(await cancel.getAttribute("title"), T.timers.cancelOff)
          assert.strictEqual(await walk.page.locator(`${TAB} [title="${T.timers.cannotWhy}"]`).count(), 1, "the Timer.Sleep says it cannot be cancelled")
          // (ticket 521: no cell shows a raw ISO timestamp, DUE holds the full one in its title, and the Sleep reads
          //  "can't cancel"; gathered with the layout's failures, so one run says each)
          const cells = await walk.page.locator(`${TAB} table td`).allTextContents()
          const raw = cells.filter((c) => /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(c))
          if (raw.length > 0) failed.push(`at ${size.width}, timers: a raw ISO timestamp shown: ${raw.join("; ")}`)
          const titled = await walk.page.locator(`${TAB} td[title="${LATER}"]`).count()
          if (titled !== 2) failed.push(`at ${size.width}, timers: ${titled} of 2 DUE cells have the full timestamp as their title`)
          const sleep = (await walk.page.locator(`${TAB} [title="${T.timers.cannotWhy}"]`).textContent())?.trim()
          if (sleep !== "can't cancel") failed.push(`at ${size.width}, timers: the Timer.Sleep reads "${sleep}", not "can't cancel"`)
          const off = walk.page.locator('footer.statusbar [data-off="x"]')
          assert.strictEqual(await off.getAttribute("title"), T.timers.cancelOff)
          await walk.press("x")
          await walk.page.getByText(T.timers.cancelOff, { exact: true }).first().waitFor({ timeout: scaled(10_000) })
        }
        if (t.tab === "graph") {
          // (ticket 550: the static edges, each labelled by its kind, the empty kind said so, beside the neighbours)
          assert.isAbove(await walk.page.locator(`${TAB} [data-row]`).count(), 0, "the runtime neighbours stay")
          const S = T.graph.statics
          const part = walk.page.locator(`${TAB} [data-part="static-graph"]`)
          assert.include(await part.textContent(), S.caption("cart"))
          for (const kind of ["functions", "calls", "creates", "core"] as const) {
            assert.strictEqual((await part.locator(`dt[data-kind="${kind}"]`).textContent())?.trim(), S.kinds[kind])
            const names = await part.locator(`dd[data-kind="${kind}"] li`).allTextContents()
            if (STATIC[kind].length === 0) assert.strictEqual((await part.locator(`dd[data-kind="${kind}"]`).textContent())?.trim(), S.none(kind))
            else assert.deepStrictEqual(names, [...STATIC[kind]], kind)
          }
        }
        if (t.tab === "modes") {
          // (v: the path as a list, as a screen reader reads it: a list, named, of its modes)
          await walk.press("v")
          const list = walk.page.getByRole("list", { name: T.modes.listCaption(2) })
          await list.waitFor({ timeout: scaled(10_000) })
          const items = await list.getByRole("listitem").allTextContents()
          assert.deepStrictEqual(items.map((i) => i.replace(/\s+/g, " ").trim()), [`checking-out ${T.modes.now(turn)}`, `${T.modes.nested} checking-out: awaiting-payment ${T.modes.now(turn)}`])
          failed.push(...await failuresOf(walk, `at ${size.width}, the modes list`))
          await walk.press("v")
          // (ticket 521, planted: a selected toggle styled pale must fail the toggle check, so it is no vacuous pass)
          await walk.page.addStyleTag({ content: `${TAB} button[aria-pressed="true"] { color: rgb(128 128 128 / 40%) !important; }` })
          const planted = (await layoutOf(walk, TAB)).toggles
          assert.isAbove(planted.length, 0, "a pale selected toggle is caught")
          await walk.page.evaluate(() => document.querySelectorAll("head style").forEach((st) => { if (st.textContent?.includes("40%) !important")) st.remove() }))
        }
      }
      // (Enter on Graph's first neighbour, the counter it calls, opens it)
      await walk.press("7")
      await walk.page.locator(`${TAB}.t-graph [data-row][aria-current="true"]`).waitFor({ timeout: scaled(10_000) })
      await walk.press("Enter")
      await walk.page.waitForURL(/\/actors\/counter\//, { timeout: scaled(10_000) })
      assert.deepStrictEqual(failed, [], failed.join("\n"))
    } finally { await walk.close() }
  }, scaled(240_000))

  for (const size of SIZES) it(`at ${size.width}x${size.height}: a harness's Agent tab fits; x opens the Interrupt dialog naming prompt, spend and tool call`, async () => {
    const walk = await startWalk({ servers: played })
    try {
      await walk.page.setViewportSize({ width: size.width, height: size.height })
      await walk.page.goto(`${web.origin}${linkOf({ connection: "stub", screen: actorScreen("support", SUPPORT, "agent") })}`)
      await walk.page.locator(`${TAB}.t-agent [data-entry]`).first().waitFor({ timeout: scaled(20_000) })
        .catch(async (e) => { throw new Error(`${String(e)}; at ${walk.page.url()}, the page read: ${(await walk.page.locator("main").textContent())?.slice(0, 1500)}`) })
      // (ticket 551: the budget, a bar per running prompt by its handle, read as a screen reader reads a meter)
      const meters = walk.page.locator(`${TAB}.t-agent`).getByRole("meter")
      await step("the budget bars drawn", () => meters.nth(1).waitFor({ timeout: scaled(20_000) }), walk.page)
      // (ticket 557: the at-limit row says so in its label, and every track starts and ends at the same x; gathered,
      //  so one run names every miss)
      const budget: Array<string> = []
      const read = await meters.evaluateAll((ms) => ms.map((m) => [m.getAttribute("aria-label"), m.getAttribute("aria-valuetext")]))
      if (JSON.stringify(read) !== JSON.stringify([["p-running", "3 of 16 steps"], ["p-second", "16 of 16 steps · at limit"]])) budget.push(`the meters read ${JSON.stringify(read)}`)
      const second = (await walk.page.locator(`${TAB} [data-spend="p-second"] .spendtext`).textContent()) ?? ""
      if (!second.includes("at limit")) budget.push(`p-second's label reads "${second}", without "at limit"`)
      const running = (await walk.page.locator(`${TAB} [data-spend="p-running"] .spendtext`).textContent()) ?? ""
      if (running.includes("at limit")) budget.push(`p-running's label reads "${running}"`)
      for (const e of await trackEdgesOf(walk, `${TAB}.t-agent`)) budget.push(`the budget tracks do not line up: ${e}`)
      assert.deepStrictEqual(budget, [], `at ${size.width}: ${budget.join("; ")}`)
      await settle(walk)
      const failed = await failuresOf(walk, `at ${size.width}, agent`)
      assert.deepStrictEqual(failed, [], failed.join("\n"))
      await walk.press("x")
      const dialog = walk.page.getByRole("dialog", { name: T.dialog.title("support", SUPPORT) })
      await dialog.waitFor({ timeout: scaled(10_000) })
      // (the dialog's SPEND row: each running prompt's steps of the limit, by its handle)
      const spendRow = "p-running: 3 of 16 steps; p-second: 16 of 16 steps · at limit"
      const text = (await dialog.textContent()) ?? ""
      for (const said of ["p-running", "p-second", spendRow, "fn/escalate"]) assert.include(text, said)
      // (the SPEND row fits the dialog: nothing of it drawn outside, nor scrolled within itself)
      const spilled = await dialog.evaluate((d, said) => {
        const c = d.getBoundingClientRect()
        return [...d.querySelectorAll("*")].filter((el) => el.children.length === 0 && (el.textContent ?? "").includes(said)).flatMap((el) => {
          const r = el.getBoundingClientRect()
          return r.left < c.left - 0.5 || r.right > c.right + 0.5 || el.scrollWidth > el.clientWidth + 0.5 ? [`${el.tagName} ${r.left.toFixed(1)}..${r.right.toFixed(1)} in ${c.left.toFixed(1)}..${c.right.toFixed(1)}, scroll ${el.scrollWidth} > ${el.clientWidth}`] : []
        })
      }, spendRow)
      assert.deepStrictEqual(spilled, [], `at ${size.width}, the Interrupt dialog's SPEND row: ${spilled.join("; ")}`)
      assert.isAbove(await dialog.getByText(spendRow, { exact: true }).count(), 0, "the SPEND row drawn as one value")
      await walk.press("Escape")
      await dialog.waitFor({ state: "detached", timeout: scaled(10_000) })
    } finally { await walk.close() }
  }, scaled(240_000))
})
