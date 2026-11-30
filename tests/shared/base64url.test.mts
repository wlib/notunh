import { test, expect } from "vitest"
import fc from "fast-check"
import { fromBase64Url, toBase64Url } from "../../src/shared/base64url.mts"

test("base64url round-trips any bytes, in its own alphabet alone", () =>
  fc.assert(fc.property(fc.uint8Array({ maxLength: 100 }), bytes => {
    expect(toBase64Url(bytes)).toMatch(/^[\w-]*$/)
    expect([...fromBase64Url(toBase64Url(bytes))]).toEqual([...bytes])
  }))
)
