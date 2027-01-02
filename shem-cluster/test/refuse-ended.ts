/**
 * Ticket 505's refusal: every write of a function's table entry (`~fntable/`) that records a call one per key's end
 * (`Ended`: the key no longer marked running at its call's entity) is refused, as a store refusing it would, through the
 * provider's `refuseWrite` hook; every other write of the table (a claim, marking the key running) is made. A write is
 * known as an end by the keys its entry marks running: fewer than the last write of that entry made in this process.
 * Installed in each process that may host the table (`run-after-refused-end.ts`, `ticket27-runner.ts` with
 * `T27_REFUSE_ENDED=1`); `refused` counts the writes refused here.
 */
export const refuseEnded = (): { readonly refused: () => number } => {
  const hooks = ((globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] ??= {}) as { refuseWrite?: (entry: string, value: string | undefined) => Promise<void> | undefined }
  const before = hooks.refuseWrite
  /** Each entry's keys marked running, as its last write made here left them. */
  const last = new Map<string, ReadonlyArray<string>>()
  let refused = 0
  hooks.refuseWrite = (entry, value) => {
    const other = before?.(entry, value)
    if (other !== undefined || !entry.startsWith("~fntable/") || value === undefined) return other
    const running = Object.keys((JSON.parse(value) as { running?: Record<string, string> }).running ?? {})
    const was = last.get(entry)
    if (was !== undefined && was.some((k) => !running.includes(k))) { refused++; return Promise.resolve() }
    last.set(entry, running)
    return undefined
  }
  return { refused: () => refused }
}
