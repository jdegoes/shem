/**
 * Untrusted text, made safe to draw in a terminal (ticket 337; the web's rule is #193's): actor state, keys, errors,
 * event payloads, server error bodies and connection names are data, and data never reaches a terminal raw. One
 * function maps every character a terminal could act on to a visible escaped form, so a value cannot move the
 * cursor, rewrite the frame, set the window title or the colours, hide text, link elsewhere (OSC 8) or write the
 * clipboard (OSC 52):
 *
 * - C0 controls and DEL as `\xNN` (ESC as `\x1b`, BEL as `\x07`), but for tab and newline;
 * - a tab as two spaces, and a newline as `\n` on a line (`mode: "line"`), or a line break in a block of lines
 *   (`mode: "block"`, which `escapedLines` splits); a carriage return is always `\r`;
 * - C1 controls (U+0080 to U+009F, CSI U+009B and OSC U+009D among them) as `\u009b`;
 * - the bidi overrides, embeddings, isolates and marks (U+202A to U+202E, U+2066 to U+2069, U+200E, U+200F,
 *   U+061C), every other format character (zero-width spaces and joiners, U+2060 to U+2064, the BOM, the soft
 *   hyphen), the line and paragraph separators, and a lone surrogate, as `\uNNNN`.
 *
 * Everything else, wide and combining characters included, is kept: the width model (src/tui/layout.ts's
 * `displayWidth`) measures the escaped form, so the layout reserves what is drawn. The escaped form holds only
 * printable characters, so escaping it again changes nothing.
 */

const hex = (n: number, digits: number) => n.toString(16).padStart(digits, "0")

/** Whether a code point is drawn escaped (tab and newline aside, which are laid out). */
export const escaped = (cp: number): boolean =>
  cp < 0x20 || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f) ||
  (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0x200e || cp === 0x200f || cp === 0x061c ||
  (cp >= 0x200b && cp <= 0x200d) || (cp >= 0x2060 && cp <= 0x2064) || cp === 0xfeff || cp === 0x00ad ||
  cp === 0x2028 || cp === 0x2029 || (cp >= 0xd800 && cp <= 0xdfff) ||
  (cp >= 0xfff9 && cp <= 0xfffb) || (cp >= 0xe0000 && cp <= 0xe007f)

/** `text` with every control, escape and format character in its visible escaped form. */
export const escapeUntrusted = (text: string, mode: "line" | "block" = "line"): string => {
  let out = ""
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (cp === 0x09) out += "  "
    else if (cp === 0x0a) out += mode === "block" ? "\n" : "\\n"
    else if (cp === 0x0d) out += "\\r"
    else if (cp < 0x20 || cp === 0x7f) out += `\\x${hex(cp, 2)}`
    else if (escaped(cp)) out += cp > 0xffff ? `\\u{${hex(cp, 5)}}` : `\\u${hex(cp, 4)}`
    else out += ch
  }
  return out
}

/** A block of untrusted text as its escaped lines (a newline breaks a line; nothing else does). */
export const escapedLines = (text: string): ReadonlyArray<string> => escapeUntrusted(text, "block").split("\n")

/** Whether `text` holds anything a terminal could act on: what a check of a host's output looks for. */
export const unsafe = (text: string): boolean => {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (cp !== 0x0a && escaped(cp)) return true
  }
  return false
}

