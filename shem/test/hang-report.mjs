// Preloaded into every test file a suite's runner runs (test/run-file.mjs, `node --import`): on SIGUSR2, which the
// runner sends a file that has gone silent past its deadline, print what keeps its event loop alive. (No answer means
// the loop itself is blocked: a synchronous hang.) A signal's listener does not keep the process alive.
process.on("SIGUSR2", () => {
  const open = process.getActiveResourcesInfo()
  const counts = {}
  for (const kind of open) counts[kind] = (counts[kind] ?? 0) + 1
  process.stderr.write(`[hang-report] open handles: ${Object.entries(counts).map(([k, n]) => `${k} x${n}`).join(", ") || "none"}\n`)
})
