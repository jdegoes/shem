// A seam for test/long-fetch.ts (tickets 562 to 564): undici's 300 s limits, shortened. Loaded into a process with
// `node --import <this file>` (NODE_OPTIONS), it sets Node's global `fetch` dispatcher to an undici Agent whose
// `headersTimeout` and `bodyTimeout` are $SHEM_TEST_FETCH_LIMIT_MS, so a request sent with undici's defaults is cut as
// it would be at 300 s, within a test's time. A request sent through Shem's own dispatcher (internal/fetch.ts) is not
// sent with the global one, and is not cut.
import { Agent, setGlobalDispatcher } from "undici"

const ms = Number(process.env.SHEM_TEST_FETCH_LIMIT_MS ?? "")
if (!(ms > 0)) throw new Error(`short-fetch-limits: SHEM_TEST_FETCH_LIMIT_MS is ${JSON.stringify(process.env.SHEM_TEST_FETCH_LIMIT_MS)}, not a positive number of ms`)
setGlobalDispatcher(new Agent({ headersTimeout: ms, bodyTimeout: ms }))
