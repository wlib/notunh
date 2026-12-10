// Loaded before the Worker's app in Node (`node --import`, by startWorker in tests/browser/fixture.mts), so the Worker
// served for the browser tests asks nothing outside this machine: no laundry vendor, 25Live, calendar host, or mail
// service is ever reached from a test, whatever a page opens. Each fetch refused fails as an upstream that's down
// would, and is said on stderr as `[guard] refused <host>`, which startWorker keeps for a test to read

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"]
const real     = globalThis.fetch

globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : String(input))
  if (LOOPBACK.includes(hostname))
    return real(input, init)
  console.error(`[guard] refused ${hostname}`)
  return Promise.reject(new TypeError(`fetch refused by the tests' guard: ${hostname}`))
}
