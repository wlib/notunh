// Opening the map on a phone: no destination it wasn't asked for, from a trip planned earlier, and directions that
// start from your location from the moment they open, asking for it only once there's somewhere to go

import { test as base, expect, devices, type Page } from "@playwright/test"
import { type Fixture, open, shoot, startFixture } from "./fixture.mts"

const test = base.extend<{ fixture: Fixture }>({
  fixture: async ({}, use) => {
    const fixture = await startFixture(process.env.NOTUNH_DIST!)
    await use(fixture)
    await fixture.close()
  }
})

// A phone, with every other origin, like Umo and the map's tiles, out of reach
const { defaultBrowserType, ...phone } = devices["iPhone 13"]
test.use({ ...phone, proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } })

/** Beside Thompson Hall, in the middle of campus */
const HERE = { lat: 43.1352, lon: -70.9338 }

declare global {
  interface Window { asks: number }
}

/**
 * Your location as the browser shares it, faked before the page's code runs, with each ask for it counted: what the
 * Permissions API says, and how an ask is answered, as allowing it or refusing it at the browser's prompt
 */
const shareLocation = (page: Page, permission: PermissionState, answer: "allow" | "refuse" = permission === "denied" ? "refuse" : "allow") =>
  page.addInitScript(({ permission, answer, here }) => {
    window.asks = 0
    navigator.permissions.query = async () => Object.assign(new EventTarget(), { state: permission }) as unknown as PermissionStatus
    navigator.geolocation.watchPosition = (success, error) => {
      window.asks++
      setTimeout(() => answer === "allow"
        ? success({ coords: { latitude: here.lat, longitude: here.lon, accuracy: 5, speed: null, heading: null }, timestamp: Date.now() } as GeolocationPosition)
        : error?.({ code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: "" } as GeolocationPositionError))
      return 1
    }
    navigator.geolocation.clearWatch = () => {}
  }, { permission, answer, here: HERE })

const asks = (page: Page) =>
  page.evaluate(() => window.asks)

/** Chooses where a planner's field goes by typing it and tapping its suggestion */
const choose = async (page: Page, placeholder: string, name: string) => {
  await page.getByPlaceholder(placeholder).fill(name)
  await page.getByRole("option", { name, exact: true }).tap()
  await expect(page.getByPlaceholder(placeholder)).toHaveValue(name)
}

test("a destination planned earlier is taken up by a reload within the visit, but not by the map opened anew or reloaded after hours away", async ({ page, fixture }) => {
  await shareLocation(page, "granted")
  await open(page, fixture.origin, "/map/directions")
  await choose(page, "Where to?", "Kingsbury Hall")
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("map-trip") ?? "null")?.to?.name === "Kingsbury Hall")

  // Reloaded within the visit, as for newer code: the trip, on the page it was left on
  await page.reload()
  await expect(page.getByPlaceholder("Where to?")).toHaveValue("Kingsbury Hall")

  // Opened anew, as the Home Screen app is once iOS has let it go: the home, and directions there to nowhere yet
  const reopened = await page.context().newPage()
  await shareLocation(reopened, "granted")
  await open(reopened, fixture.origin, "/map/")
  await expect(reopened.getByPlaceholder("Search campus")).toBeVisible()
  await expect(reopened).toHaveURL(`${fixture.origin}/map/`)
  await reopened.getByRole("button", { name: "Directions", exact: true }).tap()
  await expect(reopened.getByPlaceholder("Where to?")).toHaveValue("")
  await reopened.close()

  // Reloaded after hours away, as the page is for a fresh start once it's back in view: the home, not the page left
  await page.addInitScript(() => {
    if (sessionStorage.getItem("away") === null) {
      sessionStorage.setItem("away", "")
      sessionStorage.setItem("visit", JSON.stringify({ left: Date.now() - 2 * 3_600_000 }))
    }
  })
  await page.reload()
  await expect(page).toHaveURL(`${fixture.origin}/map/`)
  await expect(page.getByPlaceholder("Search campus")).toBeVisible()
  await page.getByRole("button", { name: "Directions", exact: true }).tap()
  await expect(page.getByPlaceholder("Where to?")).toHaveValue("")
})

for (const permission of ["granted", "prompt"] as const)
  test(`directions start from your location as they open, ${permission === "granted" ? "already allowed" : "asked for only once there's somewhere to go"}, until another start is chosen for the visit`, async ({ page, fixture }) => {
    await shareLocation(page, permission)
    await open(page, fixture.origin, "/map/")
    await expect(page.getByPlaceholder("Search campus")).toBeVisible()
    await page.getByRole("button", { name: "Directions", exact: true }).tap()
    const from = page.getByPlaceholder("Search or tap the map")
    await expect(from).toHaveValue("Your location")
    await shoot(page, `directions-open-${permission}`)
    // Already allowed, it's watched from the start; else nothing's asked yet
    expect(await asks(page)).toBe(permission === "granted" ? 1 : 0)

    await choose(page, "Where to?", "Kingsbury Hall")
    await expect(from).toHaveValue("Your location")
    await expect(page.getByRole("button", { name: /^Walk \d+ min/ })).toBeVisible()
    expect(await asks(page)).toBe(1)
    await shoot(page, `directions-planned-${permission}`)

    // Another start chosen is kept through a reload within the visit, and the map opened anew starts from you again
    await from.tap()
    await choose(page, "Search or tap the map", "Holloway Commons")
    await page.reload()
    await expect(page.getByPlaceholder("Search or tap the map")).toHaveValue("Holloway Commons")
    const reopened = await page.context().newPage()
    await shareLocation(reopened, permission)
    await open(reopened, fixture.origin, "/map/directions")
    await expect(reopened.getByPlaceholder("Search or tap the map")).toHaveValue("Your location")
  })

for (const answer of ["denied", "refused at the prompt"] as const)
  test(`[TRIP-15] with your location ${answer}, directions start empty and inviting, and say why once there's somewhere to go`, async ({ page, fixture }) => {
    await shareLocation(page, answer === "denied" ? "denied" : "prompt", "refuse")
    await open(page, fixture.origin, "/map/directions")
    const from = page.getByPlaceholder("Search or tap the map")
    await expect(from).toHaveValue(answer === "denied" ? "" : "Your location")
    await choose(page, "Where to?", "Kingsbury Hall")
    await expect(from).toHaveValue("")
    expect(await asks(page)).toBe(answer === "denied" ? 0 : 1)
    await expect(page.locator(".notice")).toHaveCount(1)
    await expect(page.locator(".notice")).toContainText("isn't allowed to see your location")
    await shoot(page, `directions-${answer === "denied" ? "denied" : "refused"}`)
  })
