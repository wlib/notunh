// The simulator's harness itself: Mobile Safari opens a page of the built site from this machine, runs a script in
// it, and clicks in it

import { expect, test } from "./safari.mts"

test("Mobile Safari opens the dining page from this machine, says what it is, and takes a click", async ({ safari, fixture }) => {
  await safari.go(`${fixture.origin}/dining/`)
  expect(await safari.url()).toBe(`${fixture.origin}/dining/`)
  expect(await safari.run<string>("return navigator.userAgent")).toMatch(/iPhone|iPad/)
  expect(await safari.run<string>("return document.querySelector(arguments[0]).textContent", "h1")).not.toBe("")
  await expect(safari.run("throw new Error('as thrown')")).rejects.toThrow("as thrown")

  await safari.run("document.querySelector('h1').addEventListener('click', event => event.target.dataset.clicked = 'yes')")
  await safari.click("h1")
  expect(await safari.run<string>("return document.querySelector('h1').dataset.clicked")).toBe("yes")
})
