/** The browser's names for the core's keys (`KeyboardEvent.key`): every web view's (views.ts, connect-view.ts). */
import type { HostKeys } from "../core/keys.ts"

export const webKeys: HostKeys = {
  down: { key: "ArrowDown" }, up: { key: "ArrowUp" }, j: { key: "j" }, k: { key: "k" }, g: { key: "g" }, G: { key: "G" },
  enter: { key: "Enter" }, escape: { key: "Escape" }, "1": { key: "1" }, "2": { key: "2" }, p: { key: "p" }, n: { key: "n" },
  R: { key: "R" }, ":": { key: ":" }, q: { key: "q" }, tab: { key: "Tab" }, o: { key: "o" }, a: { key: "a" }, sidebar: { key: "\\", ctrl: true },
  space: { key: " " }, h: { key: "h" }, l: { key: "l" }, "]": { key: "]" }, "[": { key: "[" }, y: { key: "y" }, "-": { key: "-" },
  d: { key: "d" }, r: { key: "r" }, b: { key: "b" }, e: { key: "e" }, f: { key: "f" }, H: { key: "H" }, x: { key: "x" },
  c: { key: "c" }, "/": { key: "/" }, "*": { key: "*" }, u: { key: "u" }, v: { key: "v" },
  ctrlK: { key: "k", ctrl: true }, F6: { key: "F6" },
  // (ticket 202: the detail's digits past 2)
  "3": { key: "3" }, "4": { key: "4" }, "5": { key: "5" }, "6": { key: "6" }, "7": { key: "7" }, "8": { key: "8" }, "9": { key: "9" }
}
