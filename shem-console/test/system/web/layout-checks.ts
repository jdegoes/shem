// Ticket 497: the layout checks a detail tab's walk makes (Invocations', and 207's tabs'): nothing cut, no card over
// another or spilling out of it, one owner a key shown. Each is said as a list of what fails, empty when none does.
import type { Walk } from "./walk.ts"

/** What the section `sel` draws cut, overlapping or overflowing, and the keys shown on screen with more than one owner
 *  (ticket 497): a header or cell of its tables, or a button in them, whose content runs past it, or a header whose
 *  text runs past its box (439's measure); two of its `.frame-card`s that overlap, or anything in one drawn outside
 *  it; and a key (a `kbd` in a button, a link or a footer hint) that does two different things. */
export const layoutOf = (walk: Walk, sel: string) => walk.page.evaluate((sel) => {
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
