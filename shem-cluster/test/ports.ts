// The TCP ports a test file may listen on: the block its runner gave it (`SHEM_TEST_PORTS=<first>-<last>`, Shem's
// test/run-file.mjs, which hands every file running at once a block of its own in 20000 to 40000), or, run alone
// without a runner, 20 ports from a random first one in that range. Every port of the block is checked free first:
// a busy one (another process listening there) fails the file at once, naming the port, instead of a runner failing
// later to bind it, or a request reaching another file's runner.
import { createServer } from "node:net"

const free = (port: number) => new Promise<string | undefined>((resolve) => {
  const server = createServer()
  server.once("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? String(e)))
  server.listen({ port, host: "0.0.0.0", exclusive: true }, () => server.close(() => resolve(undefined)))
})

/** The first port of this file's block of `size` ports (it uses `first` to `first + size - 1`), each checked free. */
export const portBlock = async (size: number): Promise<number> => {
  const given = process.env.SHEM_TEST_PORTS
  let first: number, last: number
  if (given !== undefined && given !== "") {
    const m = /^(\d+)-(\d+)$/.exec(given)
    if (m === null) throw new Error(`SHEM_TEST_PORTS=${given} is not <first>-<last>`)
    first = Number(m[1]); last = Number(m[2])
  } else {
    first = 20000 + Math.floor(Math.random() * 19980); last = first + 19
  }
  if (first + size - 1 > last) throw new Error(`this file needs ${size} ports; its block ${first}-${last} has ${last - first + 1}`)
  for (let p = first; p < first + size; p++) {
    const busy = await free(p)
    if (busy !== undefined) throw new Error(`port ${p} of this file's block ${first}-${last} is busy (${busy}): another process is listening there`)
  }
  return first
}
