/** How long a function object running calls waits before its alarm checks on them (an eviction loses a running call
 *  with its memory; the alarm runs it again). Its own module, not the package's entry, so that a test's Worker can
 *  read it (test/ticket23-functions.mjs waits for a call run again by it). */
export const WATCHDOG = 10_000
