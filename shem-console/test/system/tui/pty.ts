// The TUI pty helper (ticket 333): runs a command (the real `shem console`, or a probe) under a pseudo-terminal of a
// given size (Bun.spawn's `terminal` option, Bun.Terminal: the child sees a tty of that size), sends keys and
// resizes, reads its output, and on exit checks the terminal is restored: the alternate screen left as often as it
// was entered, and the line discipline back in canonical mode with echo (raw mode off). Bun only.
//
// On Bun 1.3.14 (macOS) the pty is not the child's controlling terminal (`ps` shows its tty as `??`), so the kernel
// sends no SIGWINCH when the size changes. A terminal's resize is both: `resize` sets the size and then sends
// SIGWINCH to the child and its descendants, as the kernel sends it to a terminal's foreground group (decision 928).
import { descendants, NODE, PACKAGE, SHEM_BIN } from "../../fixture/shem-dev.ts"

/** The pty's local mode bits (termios c_lflag) that raw mode clears. ECHO is 0x8 on both; ICANON is 0x100 on macOS
 *  and the BSDs (<sys/termios.h>) but 0x2 on Linux (<asm-generic/termbits.h>), where 0x100 is TOSTOP, off on a fresh
 *  pty: read at macOS's bit, a Linux terminal left in raw mode looked restored (ticket 395). */
const ECHO = 0x8, ICANON = process.platform === "linux" ? 0x2 : 0x100

export interface Pty {
  readonly pid: number
  /** Everything the child wrote, escapes and all. */
  readonly output: () => string
  readonly write: (keys: string) => void
  readonly resize: (cols: number, rows: number) => void
  /** Waits for `test` over the output; fails naming `what` after `ms`. */
  readonly until: (test: (out: string) => boolean, what: string, ms?: number) => Promise<void>
  readonly signal: (sig: NodeJS.Signals) => void
  /** Waits for the exit (killing it after `ms`): its code, or its signal's name. */
  readonly exited: (ms?: number) => Promise<number | string>
  /** What is not restored, now: empty when the terminal is as it began. */
  readonly unrestored: () => ReadonlyArray<string>
  readonly close: () => void
}

export interface PtyOptions {
  readonly cols?: number
  readonly rows?: number
  readonly env?: Readonly<Record<string, string>>
  readonly cwd?: string
}

/** `argv` under a fresh pseudo-terminal. */
export const spawnPty = (argv: ReadonlyArray<string>, options: PtyOptions = {}): Pty => {
  let out = ""
  const decoder = new TextDecoder()
  const terminal = new Bun.Terminal({ cols: options.cols ?? 80, rows: options.rows ?? 24, data: (_t, d) => { out += decoder.decode(d, { stream: true }) } })
  const began = terminal.localFlags
  const proc = Bun.spawn([...argv], { cwd: options.cwd ?? PACKAGE, env: { ...process.env, ...options.env }, terminal })
  const count = (s: string) => out.split(s).length - 1
  return {
    pid: proc.pid,
    output: () => out,
    write: (keys) => terminal.write(keys),
    resize: (cols, rows) => {
      terminal.resize(cols, rows)
      for (const pid of [proc.pid, ...descendants(proc.pid)]) try { process.kill(pid, "SIGWINCH") } catch { /* (gone) */ }
    },
    until: async (test, what, ms = 30_000) => {
      for (const end = Date.now() + ms; !test(out);) {
        if (Date.now() > end) throw new Error(`never ${what}:\n${JSON.stringify(out.slice(-2000))}`)
        await Bun.sleep(25)
      }
    },
    signal: (sig) => proc.kill(sig),
    exited: async (ms = 10_000) => {
      const timer = setTimeout(() => proc.kill("SIGKILL"), ms)
      await proc.exited
      clearTimeout(timer)
      await Bun.sleep(50)
      return proc.signalCode ?? proc.exitCode ?? -1
    },
    unrestored: () => {
      const bad: Array<string> = []
      const entered = count("\x1b[?1049h"), left = count("\x1b[?1049l")
      if (left < entered || (entered > 0 && out.lastIndexOf("\x1b[?1049l") < out.lastIndexOf("\x1b[?1049h"))) bad.push(`the alternate screen was entered ${entered}× and left ${left}×`)
      const now = terminal.localFlags
      if ((began & ICANON) !== 0 && (now & ICANON) === 0) bad.push("raw mode is on: canonical input (ICANON) is off")
      if ((began & ECHO) !== 0 && (now & ECHO) === 0) bad.push("echo (ECHO) is off")
      return bad
    },
    close: () => { if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL"); terminal.close() }
  }
}

/** The real `shem console` (the TUI) under a pty, over a fixture's URL and credentials. */
export const spawnConsole = (dev: { readonly url: string; readonly token: string | undefined }, app: string, options: PtyOptions = {}) =>
  spawnPty([NODE, SHEM_BIN, "console", "--app", app, "--url", dev.url, ...(dev.token === undefined ? [] : ["-H", `Authorization: Bearer ${dev.token}`])], {
    ...options, env: { SHEM_CONSOLE: PACKAGE, SHEM_CONSOLE_BUN: process.execPath, ...options.env }
  })
