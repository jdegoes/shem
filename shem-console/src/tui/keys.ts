/**
 * The terminal's names for the core's keys (OpenTUI's key names; src/core/keys.ts's `HostKeys`). Apart from views.ts
 * so the component set (components.ts) and the views share them without importing each other.
 */
import type { HostKeys } from "../core/keys.ts"

export const tuiKeys: HostKeys = {
  down: { key: "down" }, up: { key: "up" }, j: { key: "j", shift: false }, k: { key: "k", shift: false },
  g: { key: "g", shift: false }, G: { key: "g", shift: true }, enter: { key: "return" }, escape: { key: "escape" },
  "1": { key: "1" }, "2": { key: "2" },
  "3": { key: "3" }, "4": { key: "4" }, "5": { key: "5" }, "6": { key: "6" }, "7": { key: "7" }, "8": { key: "8" }, "9": { key: "9" }, p: { key: "p", shift: false }, n: { key: "n", shift: false },
  R: { key: "r", shift: true }, ":": { key: ":" }, q: { key: "q", shift: false },
  space: { key: "space" }, h: { key: "h", shift: false }, l: { key: "l", shift: false }, tab: { key: "tab", shift: false },
  "]": { key: "]" }, "[": { key: "[" }, y: { key: "y", shift: false },
  o: { key: "o", shift: false }, a: { key: "a", shift: false }, sidebar: { key: "\\", ctrl: true },
  "-": { key: "-" },
  d: { key: "d", shift: false }, r: { key: "r", shift: false }, b: { key: "b", shift: false },
  e: { key: "e", shift: false }, f: { key: "f", shift: false }, H: { key: "h", shift: true }, x: { key: "x", shift: false },
  c: { key: "c", shift: false }, "/": { key: "/" }, "*": { key: "*" }, u: { key: "u", shift: false }, v: { key: "v", shift: false },
  ctrlK: { key: "k", ctrl: true },
  // (a terminal does not see F6 apart from its other keys everywhere, so the web's toast key is not the terminal's)
  F6: null
}
