// A code emailed to a UNH address (worker/social.mts, docs/social.md): six digits to type back on a device of the
// person who asked, read back forgivingly, whatever's typed or pasted between them, and a link with a token of its
// own, which verifies whichever device opens it. Each code sent is good for CODE_TTL from then, or until it or
// another of the asker's for that address is used, and takes CODE_TRIES wrong guesses

/** ms a code lasts from when it's sent */
export const CODE_TTL = 15 * 60_000
/** Wrong guesses a code takes */
export const CODE_TRIES = 5
/** ms before a device may send to the same address again */
export const RESEND_AFTER = 30_000

/**
 * An address verified for the asking device's person, by a code or its link: just now, joining the person who held
 * it, or already, as by a code or link of theirs used before
 */
export type Verified = { verified: string, joined: boolean, already: boolean }

/** A code as typed or pasted, its digits alone, or none for anything that isn't six of them */
export const parseCode = (text: string) => {
  const code = text.replace(/[\s-]/g, "")
  return /^\d{6}$/.test(code) ? code : undefined
}

/** A link's token: 32 hex digits */
export const TOKEN = /^[0-9a-f]{32}$/

/** The link a code's email carries, which opens the map at You */
export const verifyUrl = (origin: string, address: string, token: string) =>
  `${origin}/map/#verify=${encodeURIComponent(address)}:${token}`

/**
 * What a page's fragment of a code's link says: the address and the link's token, or the code itself, as the Worker
 * before codes put it in its links
 */
export const parseVerify = (fragment: string | null) => {
  const [address, given] = fragment?.split(":") ?? []
  if (!address || !given)
    return undefined
  if (TOKEN.test(given))
    return { address, token: given }
  const code = parseCode(given)
  return code ? { address, code } : undefined
}
