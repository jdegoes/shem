// Ticket 497: the layout checks a detail tab's walk makes (Invocations', and 207's tabs'): nothing cut, no card over
// another or spilling out of it, one owner a key shown. Each is said as a list of what fails, empty when none does.
import type { Walk } from "./walk.ts"

/** What the section `sel` draws cut, overlapping or overflowing, and the keys shown on screen with more than one owner
 *  (ticket 497): a header or cell of its tables, or a button in them, whose content runs past it, or a header whose
 *  text runs past its box (439's measure); two of its `.frame-card`s that overlap, or anything in one drawn outside
 *  it; a key (a `kbd` in a button, a link or a footer hint) that does two different things; and (ticket 521) a selected
 *  toggle that reads as disabled (`toggleFitOf`). */
export const layoutOf = async (walk: Walk, sel: string) => ({ ...await boxesOf(walk, sel), toggles: await toggleFitOf(walk, sel, false) })
const boxesOf = (walk: Walk, sel: string) => walk.page.evaluate((sel) => {
  const section = document.querySelector(sel)!
  const drawn = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" }
  const say = (el: Element) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 40)}"`
  const textWidth = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().width }
  const box = (el: Element) => {
    const s = getComputedStyle(el)
    return el.getBoundingClientRect().width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth)
  }
  // (1) cut: a header or cell whose content runs past it, a header's text past its box, a button clipped
  const cut = [...section.querySelectorAll("table th, table td, table button")].filter(drawn).flatMap((el) => {
    if (el.scrollWidth > el.clientWidth) return [`${say(el)}: scroll ${el.scrollWidth} > client ${el.clientWidth}`]
    if (el.tagName === "TH" && textWidth(el) > box(el) + 0.01) return [`${say(el)}: text ${textWidth(el).toFixed(2)} > box ${box(el).toFixed(2)}`]
    return []
  })
  // (2) cards: no two overlap, and nothing in one runs outside it
  const cards = [...section.querySelectorAll(".frame-card")].filter(drawn)
  const overlap: Array<string> = []
  cards.forEach((a, i) => cards.slice(i + 1).forEach((b) => {
    const p = a.getBoundingClientRect(), q = b.getBoundingClientRect()
    const w = Math.min(p.right, q.right) - Math.max(p.left, q.left), h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top)
    if (w > 0.5 && h > 0.5) overlap.push(`${say(a)} and ${say(b)} overlap by ${w.toFixed(1)}x${h.toFixed(1)}`)
  }))
  const overflow = cards.flatMap((card) => {
    const c = card.getBoundingClientRect()
    return [...card.querySelectorAll("*")].filter(drawn).flatMap((el) => {
      const r = el.getBoundingClientRect()
      return r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5
        ? [`${say(el)} runs outside its card (${r.left.toFixed(1)}..${r.right.toFixed(1)} in ${c.left.toFixed(1)}..${c.right.toFixed(1)})`] : []
    })
  })
  // (3) keys: each key shown, in a button or a footer hint, with what it does there
  const owners = new Map<string, Set<string>>()
  const label = (el: Element) => [...el.childNodes].filter((n) => !(n instanceof Element && (n.tagName === "KBD" || n.classList.contains("why"))))
    .map((n) => n.textContent ?? "").join("").trim().toLowerCase()
  for (const kbd of document.querySelectorAll("main kbd, footer.statusbar li.kh > kbd")) {
    if (!drawn(kbd)) continue
    const owner = kbd.closest("button, summary, a, li.kh")
    if (owner === null) continue
    const k = (kbd.textContent ?? "").trim()
    owners.set(k, (owners.get(k) ?? new Set()).add(label(owner)))
  }
  const clash = [...owners].filter(([, o]) => o.size > 1).map(([k, o]) => `${k}: ${[...o].join(" | ")}`)
  return { cut, overlap, overflow, clash }
}, sel)

// Ticket 458: what the detail's chrome, the list's note, Invoke's frame and the Invocations tab draw out of place.
// Each says what fails, empty when none does; a check with nothing on screen to judge says so, so it cannot pass
// for want of its subject.

/** Items 1 and 2: the detail's copy icon on its title's line, and "More" on the action buttons' row. */
export const headFitOf = (walk: Walk) => walk.page.evaluate(() => {
  const out: Array<string> = []
  const head = document.querySelector("main section.actor .detail-head")
  if (head === null) return ["no detail head on screen"]
  const drawn = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const title = head.querySelector("h2.title"), icon = head.querySelector("button[data-copy]"), more = head.querySelector(".morewrap > summary")
  if (title === null || icon === null || more === null) return ["the detail head has no title, copy icon or More"]
  const t = title.getBoundingClientRect(), i = icon.getBoundingClientRect(), mid = (r: DOMRect) => (r.top + r.bottom) / 2
  if (mid(i) < t.top || mid(i) > t.bottom)
    out.push(`the copy icon is off the title's line: icon ${i.top.toFixed(1)}..${i.bottom.toFixed(1)}, title ${t.top.toFixed(1)}..${t.bottom.toFixed(1)}`)
  const m = more.getBoundingClientRect()
  const row = [...head.querySelectorAll(".ad-acts > button")].filter(drawn).map((b) => b.getBoundingClientRect())
  const off = row.filter((b) => mid(m) < b.top || mid(m) > b.bottom)
  if (off.length > 0) out.push(`"More" is off the buttons' row: More ${m.top.toFixed(1)}..${m.bottom.toFixed(1)}, ${off.length} of ${row.length} buttons at ${off.map((b) => `${b.top.toFixed(1)}..${b.bottom.toFixed(1)}`).join(", ")}`)
  return out
})

/** Item 3: the list's sort note on its hidden-columns count's line, or starting at its left edge. */
export const noteFitOf = (walk: Walk, sel: string) => walk.page.evaluate((sel) => {
  const bar = document.querySelector(`${sel} .bar`)
  const count = bar?.querySelector(".hiddencols") ?? null, note = bar?.querySelector(".sortedby") ?? null
  if (count === null || note === null) return [`no hidden-columns count and sort note in ${sel}`]
  const c = count.getBoundingClientRect(), n = note.getBoundingClientRect()
  const sameLine = Math.min(c.bottom, n.bottom) - Math.max(c.top, n.top) > 0.5
  return sameLine || Math.abs(n.left - c.left) <= 1 ? []
    : [`the sort note is detached from the count: note at x ${n.left.toFixed(1)}, y ${n.top.toFixed(1)}; count at x ${c.left.toFixed(1)}, y ${c.top.toFixed(1)}`]
}, sel)

/** Items 4 and 5: each part of Invoke's frame with space above it, none touching the one above; Reason takes no
 *  typing, or is absent. */
export const frameFitOf = (walk: Walk) => walk.page.evaluate(() => {
  const frame = document.querySelector('dialog[data-part="invoke"][open] [data-part="frame"]')
  if (frame === null) return ["no Invoke frame on screen"]
  const out: Array<string> = []
  const parts = [...frame.children].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
  const say = (el: Element) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 30)}"`
  for (let j = 1; j < parts.length; j++) {
    const gap = parts[j]!.getBoundingClientRect().top - parts[j - 1]!.getBoundingClientRect().bottom
    if (gap < 4) out.push(`${say(parts[j]!)} is ${gap.toFixed(1)} px below ${say(parts[j - 1]!)}`)
  }
  const reason = frame.querySelector<HTMLInputElement>('input[data-part="reason"]')
  if (reason !== null && !reason.disabled && !reason.readOnly) out.push("Reason takes typing")
  return out
})

/** Item 6: no answer line holds the actor's key. */
export const answerFitOf = (walk: Walk, key: string) => walk.page.evaluate((key) => {
  const lines = [...document.querySelectorAll('dialog[data-part="invoke"][open] .dlg-answer > p:first-child')].map((p) => (p.textContent ?? "").trim())
  if (lines.length === 0) return ["no answer on screen"]
  return lines.filter((l) => l.includes(key)).map((l) => `the answer holds the key: "${l}"`)
}, key)

/** The least text contrast a selected toggle keeps (WCAG AA for normal text), ticket 521. */
export const TOGGLE_CONTRAST = 4.5
/**
 * Item 7, for every toggle (ticket 521): each selected toggle (`button[aria-pressed="true"]`) in `sel` has text
 * contrast against what is under it at least the unselected toggle's beside it (in the same parent), and at least
 * `TOGGLE_CONTRAST`, so none reads as disabled. `need`: whether `sel` must have a toggle pair to judge (item 7's
 * Sequence toggle); without it, a section with no toggle passes.
 */
export const toggleFitOf = (walk: Walk, sel: string, need = true) => walk.page.evaluate(([sel, need, least]) => {
  const drawn = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" }
  const pressed = [...document.querySelectorAll(`${sel} button[aria-pressed="true"]`)].filter(drawn)
  const pairs = pressed.map((on) => [on, [...(on.parentElement?.children ?? [])].find((b) => b.matches('button[aria-pressed="false"]') && drawn(b)) ?? null] as const)
  if (need && !pairs.some(([, off]) => off !== null)) return [`no pressed and unpressed toggle in ${sel}`]
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!
  const rgba = (css: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = "#000"; ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255] as const }
  const over = (top: readonly [number, number, number, number], under: readonly [number, number, number]) =>
    [0, 1, 2].map((c) => top[c]! * top[3] + under[c]! * (1 - top[3])) as unknown as readonly [number, number, number]
  // (what is under an element: its own background over its ancestors', from the page's down)
  const under = (el: Element) => {
    const chain: Array<Element> = []
    for (let e: Element | null = el; e !== null; e = e.parentElement) chain.unshift(e)
    return chain.reduce<readonly [number, number, number]>((bg, e) => over(rgba(getComputedStyle(e).backgroundColor), bg), [255, 255, 255])
  }
  const opacity = (el: Element) => { let o = 1; for (let e: Element | null = el; e !== null; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o }
  const lum = (c: readonly [number, number, number]) => {
    const [r, g, b] = c.map((x) => { const s = x / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const contrast = (el: Element) => {
    const bg = under(el), t = rgba(getComputedStyle(el).color)
    const text = over([t[0], t[1], t[2], t[3] * opacity(el)], bg)
    const [a, b] = [lum(text), lum(bg)].sort((x, y) => y - x)
    return (a! + 0.05) / (b! + 0.05)
  }
  return pairs.flatMap(([on, off]) => {
    const c1 = contrast(on), c0 = off === null ? 0 : contrast(off)
    const name = (on.textContent ?? "").trim()
    return [
      ...(off !== null && c1 + 0.01 < c0 ? [`the selected toggle "${name}" reads paler than "${(off.textContent ?? "").trim()}": contrast ${c1.toFixed(2)} against ${c0.toFixed(2)}`] : []),
      ...(c1 + 0.01 < least ? [`the selected toggle "${name}" reads as disabled: contrast ${c1.toFixed(2)}, under ${least}`] : [])
    ]
  })
}, [sel, need, TOGGLE_CONTRAST] as const)

/** Item 8: in each card head of `sel` whose title wraps, the caption starts below the title, and no title is cut. */
export const captionFitOf = (walk: Walk, sel: string) => walk.page.evaluate((sel) => {
  const heads = [...document.querySelectorAll(`${sel} .frame-head`)].filter((el) => el.querySelector("h3") !== null && el.querySelector(":scope > .muted") !== null)
  if (heads.length === 0) return [`no card head with a caption in ${sel}`]
  return heads.flatMap((head) => {
    const title = head.querySelector("h3")!, caption = head.querySelector(":scope > .muted")!
    const range = document.createRange(); range.selectNodeContents(title)
    const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
    const t = title.getBoundingClientRect(), c = caption.getBoundingClientRect()
    const out: Array<string> = []
    if (title.scrollWidth > title.clientWidth) out.push(`the card title "${title.textContent}" is cut: scroll ${title.scrollWidth} > client ${title.clientWidth}`)
    if (lines > 1 && c.top < t.bottom - 0.5) out.push(`the caption "${caption.textContent}" sits beside the title "${title.textContent}", wrapped on ${lines} lines (caption at y ${c.top.toFixed(1)}, title ${t.top.toFixed(1)}..${t.bottom.toFixed(1)})`)
    return out
  })
}, sel)

/** Ticket 557: the budget bars of `sel` line up. In each `ul.spend` of two rows or more, every track (`.spendtrack`)
 *  starts and ends at the same x. A section with fewer than two tracks to compare says so. */
export const trackEdgesOf = (walk: Walk, sel: string) => walk.page.evaluate((sel) => {
  const lists = [...document.querySelectorAll(`${sel} ul.spend`)]
  const tracks = lists.map((l) => [...l.querySelectorAll(".spendtrack")].map((t) => t.getBoundingClientRect()))
  if (!tracks.some((t) => t.length >= 2)) return [`fewer than two budget tracks to compare in ${sel}`]
  return tracks.flatMap((t) => t.slice(1).flatMap((r, i) => {
    const a = t[0]!
    return Math.abs(r.left - a.left) > 0.5 || Math.abs(r.right - a.right) > 0.5
      ? [`track ${i + 2} spans ${r.left.toFixed(1)}..${r.right.toFixed(1)} (${r.width.toFixed(0)} px), track 1 ${a.left.toFixed(1)}..${a.right.toFixed(1)} (${a.width.toFixed(0)} px)`] : []
  }))
}, sel)
