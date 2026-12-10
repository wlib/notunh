// The courses on the map, on a phone, from the build's own terms moved by whole weeks so the first is under way this
// week and the rest are still to come (crs.support.mts), the clock set to this week's Tuesday: a term to come is
// found, saved, and led with its first class; a section's row says where each of its meetings is; a room's page says
// each class once; a course and a program say what they are and when they can't load; a room is never said to be
// free while it's booked; and a verified device is told what's known of a final. The known bugs are tests of what's
// right, marked as failing

import { open } from "../fixture.mts"
import { type Section, codeOf, courseOf } from "../../../src/courses/course.mts"
import { patternsOf } from "../../../src/courses/saved.mts"
import { urlOf } from "../../../src/map/link.mts"
import { search, thing, you } from "../support/app.mts"
import { expect, phone, test } from "../support/contexts.mts"
import { patternOf, things } from "../support/data.mts"
import { bookable, bookingOver, buildingOf, courses, madeFrom, onlyLater, placed, programFile, routeRooms, routeYear, shiftedYear, terms, thisWeek, twoBuildings } from "./crs.support.mts"

// A route answers only where no service worker does
test.use({ ...phone, serviceWorkers: "block" })

/** This week's Tuesday morning, a day classes meet whenever this runs */
const TUESDAY = thisWeek(Date.now(), 1, "09:00")

/** The build's terms with the first eight weeks in, and what's found in them by what it is */
const year    = shiftedYear(TUESDAY)
const running = year?.terms[0]
const current = placed(running)
const later   = onlyLater(year)
const split   = twoBuildings(running)

const sectionPath = (term: { code: string }, section: { crn: string }) =>
  urlOf({ kind: "section", term: term.code, crn: section.crn })

test.describe("a term yet to begin", () => {
  test.skip(!year || !current || !later, "the build lacks a term under way with a later one that has a course of its own")

  test("[CRS-01] a section of a term whose registration is open is found by search, months before its first class", async ({ page, fixture }) => {
    await page.clock.setFixedTime(TUESDAY)
    await routeYear(page, year!)
    await open(page, fixture.origin)
    const { type, group } = search(page)
    // A section of the term under way is found, as ever
    await type(codeOf(current!))
    await expect(group("Sections")).toContainText(codeOf(current!))
    await type(later!.name)
    await expect(group("Sections")).toContainText(later!.name)
  })

  test("[CRS-01] a pasted schedule's CRN of a term whose registration is open is saved with the rest, or said not to be known", async ({ page, fixture }) => {
    await page.clock.setFixedTime(TUESDAY)
    await routeYear(page, year!)
    await open(page, fixture.origin, "/map/you")
    const { add, saved, status, panel } = courses(page)
    await add.fill(`${current!.crn} ${later!.section.crn}`)
    await panel.getByRole("button", { name: "Save", exact: true }).click()
    await expect(saved).toContainText(codeOf(current!))
    await expect(status.filter({ hasText: "Saved" })).toContainText(new RegExp(`Saved 2 sections|${later!.section.crn}`), { useInnerText: true })
  })

  test("[CRS-02] a section saved in a term yet to begin is listed in My courses", async ({ page, fixture }) => {
    await page.clock.setFixedTime(TUESDAY)
    await routeYear(page, year!)
    await open(page, fixture.origin, sectionPath(later!.term, later!.section))
    const { heading, save, saved, panel } = courses(page)
    await expect(heading).toHaveText(later!.section.title)
    await save.click()
    await expect(save).toHaveAttribute("aria-pressed", "true")
    await thing(page).back.click()
    await you(page).open.click()
    await expect(panel.getByRole("heading", { name: /^My courses/ })).toBeVisible()
    await expect(saved).toContainText(later!.name)
  })

  test("[CRS-03] a section of a term yet to begin leads with its first class, not that it has no more meetings", async ({ page, fixture }) => {
    await page.clock.setFixedTime(TUESDAY)
    await routeYear(page, year!)
    await open(page, fixture.origin, sectionPath(later!.term, later!.section))
    const { heading, line, panel } = courses(page)
    await expect(heading).toHaveText(later!.section.title)
    await expect(line("Weekly")).toBeVisible()
    await expect(panel).not.toContainText("No more meetings this term.")
    await expect(panel.getByText(/^(Next|First class)\b/i).filter({ visible: true }).first()).toBeVisible()
  })

  test("[CRS-10] a course offered only in a term to come is headed by its title", async ({ page, fixture }) => {
    await page.clock.setFixedTime(TUESDAY)
    await routeYear(page, year!)
    await open(page, fixture.origin, urlOf({ kind: "course", code: later!.code }))
    const { heading, row } = courses(page)
    await expect(heading).toContainText(later!.code)
    // Its sections in the term to come are listed once that term loads
    await expect(row(later!.name)).toBeVisible()
    await expect(heading).toContainText(later!.section.title)
  })
})

test.describe("a section's row", () => {
  test("a section's row leads with its first weekly meeting's days and says its room", async ({ page, fixture }) => {
    test.skip(!year || !current, "the build has no term with a section that meets in a room")
    await page.clock.setFixedTime(TUESDAY)
    await routeYear(page, year!)
    await open(page, fixture.origin)
    await search(page).type(codeOf(current!))
    const row = courses(page).row(codeOf(current!))
    await expect(row).toContainText(patternsOf(current!)[0].where)
    await expect(row).toContainText(current!.crn)
  })

  test("[CRS-04] a section that meets in two buildings names both where it's listed", async ({ page, fixture }) => {
    test.skip(!year || !split, "the build has no section whose weekly meetings are in two buildings")
    await page.clock.setFixedTime(TUESDAY)
    await routeYear(page, year!)
    await open(page, fixture.origin)
    await search(page).type(codeOf(split!.section))
    const row = courses(page).row(codeOf(split!.section))
    await expect(row).toContainText(split!.first.where)
    await expect(row).toContainText(buildingOf(split!.other.where))
  })

  test("[CRS-05] a meeting somewhere that isn't a room, like \"On-line course\", is said whole", async ({ page, fixture }) => {
    test.skip(!year || !current, "the build has no term with a section that meets in a room")
    const online = madeFrom(current!, { crn: "99905", number: "999", section: "05", title: "Made up, half online" }, [{}, { days: "F", where: "On-line course", place: undefined }])
    await page.clock.setFixedTime(TUESDAY)
    await routeYear(page, shiftedYear(TUESDAY, 7, { edit: (code, sections) => code === running!.code ? [...sections, online] : sections })!)
    await open(page, fixture.origin)
    await search(page).type(codeOf(online))
    const row = courses(page).row(codeOf(online))
    await expect(row).toContainText(online.meetings[0].where)
    await expect(row).toContainText("On-line course")
  })
})

test("[CRS-09] a room's page says each class once: no row repeats a course, and no two rows are alike", async ({ page, fixture }) => {
  test.skip(!year || !current, "the build has no term with a section that meets in a room")
  const [{ where, place }] = current!.meetings
  // A room of the same building that 25Live doesn't book, where two sections of one course meet with a third's, and two cross-listed pairs meet at once
  const room = `${buildingOf(where)} Z99`
  const at = (start: number) => [{ days: "MTWRF", start, end: start + 50, where: room, place }]
  const made = [
    madeFrom(current!, { crn: "99911", subject: "OE", number: "754", section: "01", crossListed: ["99912", "99913"] }, at(600)),
    madeFrom(current!, { crn: "99912", subject: "OE", number: "854", section: "01", crossListed: ["99911", "99913"] }, at(600)),
    madeFrom(current!, { crn: "99913", subject: "OE", number: "754", section: "02", crossListed: ["99911", "99912"] }, at(600)),
    madeFrom(current!, { crn: "99921", subject: "ME", number: "777", section: "01", crossListed: ["99922"] }, at(700)),
    madeFrom(current!, { crn: "99922", subject: "ME", number: "877", section: "01", crossListed: ["99921"] }, at(700)),
    madeFrom(current!, { crn: "99923", subject: "ME", number: "777", section: "02", crossListed: ["99924"] }, at(700)),
    madeFrom(current!, { crn: "99924", subject: "ME", number: "877", section: "02", crossListed: ["99923"] }, at(700))
  ]
  await page.clock.setFixedTime(TUESDAY)
  await routeYear(page, shiftedYear(TUESDAY, 7, { edit: (code, sections) => code === running!.code ? [...sections, ...made] : sections })!)
  await open(page, fixture.origin, urlOf({ kind: "room", where: room }))
  const { heading, panel } = courses(page)
  await expect(heading).toHaveText(room)
  const rows = panel.getByRole("listitem").filter({ hasText: /(OE|ME) \d{3}/ })
  await expect(rows.filter({ hasText: "OE 754" })).toHaveCount(1)
  await expect(rows.filter({ hasText: "ME 777" }).first()).toBeVisible()
  const said = await rows.allInnerTexts()
  for (const row of said) {
    const codes = row.match(/(OE|ME) \d{3}/g)!
    expect(new Set(codes).size, row).toBe(codes.length)
  }
  expect(new Set(said).size, said.join(" | ")).toBe(said.length)
})

test.describe("courses that can't load", () => {
  test.skip(!year || !current, "the build has no term with a section that meets in a room")

  test("[G-22] a term's file that never comes is given up on after a minute and asked for again, and the page recovers", async ({ page, fixture }) => {
    await page.clock.install({ time: TUESDAY })
    await routeYear(page, year!)
    let asked = 0
    // The first ask is never answered, and the next is
    await page.route(new RegExp(`shifted-${running!.code}\\.json$`), route => asked++ ? route.fallback() : new Promise(() => {}))
    await open(page, fixture.origin, sectionPath(running!, current!))
    const { heading, panel } = courses(page)
    await expect(panel.getByText("Loading courses…")).toBeVisible()
    await expect.poll(() => asked).toBe(1)
    for (let step = 0; step < 5; step++)
      await page.clock.fastForward(15_000)
    await expect.poll(() => asked).toBeGreaterThan(1)
    await expect(heading).toHaveText(current!.title)
  })

  test("[CRS-13] a term's file failing while online is said to have failed, without telling an online device to get online", async ({ page, fixture }) => {
    await page.clock.install({ time: TUESDAY })
    await routeYear(page, year!)
    await page.route(new RegExp(`shifted-${running!.code}\\.json$`), route => route.fulfill({ status: 500, body: "Down" }))
    await open(page, fixture.origin, sectionPath(running!, current!))
    const { panel } = courses(page)
    for (let step = 0; step < 5; step++)
      await page.clock.fastForward(15_000)
    await expect(panel.getByText(/couldn't load the courses/i)).toBeVisible()
    expect(await page.evaluate(() => navigator.onLine)).toBe(true)
    await expect(panel).not.toContainText("once online")
  })

  test("[CRS-13] a course's page says its sections couldn't load when the courses' index fails", async ({ page, fixture }) => {
    await page.clock.install({ time: TUESDAY })
    await page.route(patternOf("courses"), route => route.fulfill({ status: 500, body: "Down" }))
    await open(page, fixture.origin, urlOf({ kind: "course", code: courseOf(current!) }))
    const { heading, panel } = courses(page)
    await expect(heading).toContainText(courseOf(current!))
    for (let step = 0; step < 5; step++)
      await page.clock.fastForward(15_000)
    await expect(panel).toContainText(/couldn.t (be )?load/i)
  })

  test("[CRS-14] one meeting with no room leaves every other section as it was", async ({ page, fixture }) => {
    const other = running!.sections.find(section => section !== current && section.meetings.length > 0)!
    const broken = (code: string, sections: Section[]) =>
      code === running!.code ? sections.map(section => section.crn === other.crn ? { ...section, meetings: section.meetings.map(({ where, ...meeting }, i) => i ? { ...meeting, where } : meeting) } as Section : section) : sections
    await page.clock.install({ time: TUESDAY })
    await routeYear(page, shiftedYear(TUESDAY, 7, { edit: broken })!)
    await open(page, fixture.origin, sectionPath(running!, current!))
    const { heading, line, panel } = courses(page)
    // Whichever it comes to: the section's page, or that the courses couldn't load
    await expect(heading.or(panel.getByText(/couldn't load the courses/i)).first()).toBeVisible()
    for (let step = 0; step < 5; step++)
      await page.clock.fastForward(15_000)
    await expect(panel).not.toContainText(/couldn't load the courses/i)
    await expect(heading).toHaveText(current!.title)
    await expect(line("Weekly")).toBeVisible()
  })
})

test.describe("programs", () => {
  const program = things.program.ordinary
  test.skip(!program, "the build has no programs")

  test("[CRS-08] a program whose file can't be had says so, and doesn't go on saying it's loading", async ({ page, fixture }) => {
    const path = programFile(program!.path.split("/").at(-1)!)
    test.skip(!path, "the build's list of programs doesn't name this one's file")
    await page.clock.install()
    let asked = 0
    await page.route(`**${path}`, route => {
      asked++
      return route.fulfill({ status: 404, body: "Gone" })
    })
    await open(page, fixture.origin, program!.path)
    const { panel } = courses(page)
    // Loading, or already failed, as a 404 answers at once
    await expect(panel.getByText("Loading the program…").or(panel.getByText(/couldn.t (be )?load/i))).toBeVisible()
    await expect.poll(() => asked).toBeGreaterThan(0)
    for (let step = 0; step < 2; step++)
      await page.clock.fastForward(15_000)
    await expect(panel.getByText("Loading the program…")).toBeHidden()
    await expect(panel).toContainText(/couldn.t (be )?load/i)
  })

  test("[CRS-17] Back from a program to the list of them keeps what was typed and found", async ({ page, fixture }) => {
    await open(page, fixture.origin, "/map/program")
    const { heading, programs, panel } = courses(page)
    await expect(heading).toHaveText("Programs")
    const typed = program!.name.toLocaleLowerCase().split(" ").slice(0, 2).join(" ")
    await programs.fill(typed)
    await panel.getByRole("list", { name: "Programs" }).getByRole("button", { name: new RegExp(`^${program!.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) }).first().click()
    await expect(heading).toContainText(program!.name)
    await thing(page).back.click()
    await expect(heading).toHaveText("Programs")
    await expect(programs).toHaveValue(typed)
  })
})

test.describe("rooms to book", () => {
  test.skip(!bookable, "the build has no building with rooms 25Live books")
  const { place, space } = bookable ?? { place: "", space: { id: "", where: "", room: "" } as NonNullable<typeof bookable>["space"] }

  /** A room's row on its building's page, by its number, however it stands */
  const roomRow = (panel: ReturnType<typeof courses>["panel"]) =>
    panel.getByRole("button", { name: new RegExp(`^(Free|Busy).*${space.room}`) })

  test("a room with nothing booked is free on its building's page and on its own", async ({ page, fixture }) => {
    await page.clock.setFixedTime(TUESDAY)
    await routeRooms(page, TUESDAY, [])
    await open(page, fixture.origin, urlOf({ kind: "place", name: place }))
    const { heading, panel } = courses(page)
    await expect(heading).toHaveText(place)
    await expect(panel.getByRole("heading", { name: /^Rooms to book/ })).toBeVisible()
    await expect(roomRow(panel)).toContainText("Free")
    await roomRow(panel).click()
    await expect(heading).toHaveText(space.where)
    await expect(panel.getByText("Free the rest of today")).toBeVisible()
  })

  test("a room's own page is never free while a booking covers now: it's busy till the booking ends", async ({ page, fixture }) => {
    await page.clock.setFixedTime(TUESDAY)
    await routeRooms(page, TUESDAY, [bookingOver(space, TUESDAY)])
    await open(page, fixture.origin, urlOf({ kind: "room", where: space.where }))
    const { heading, panel } = courses(page)
    await expect(heading).toHaveText(space.where)
    await expect(panel.getByText(/^Busy till 10:00\sAM$/)).toBeVisible()
  })

  test("[CRS-07] a building's rooms to book aren't said to be free while 25Live has one booked", async ({ page, fixture }) => {
    await page.clock.setFixedTime(TUESDAY)
    await routeRooms(page, TUESDAY, [bookingOver(space, TUESDAY)])
    await open(page, fixture.origin, urlOf({ kind: "place", name: place }))
    const { heading, panel } = courses(page)
    await expect(heading).toHaveText(place)
    await expect(panel.getByRole("heading", { name: /^Rooms to book/ })).toBeVisible()
    await expect(roomRow(panel)).toBeVisible()
    await expect(roomRow(panel)).toContainText("Busy")
  })
})

test.describe("a verified device's finals", () => {
  test.use({ hasWorker: true })
  test.skip(!terms.length || !placed(terms[0]), "the build has no term with a section that meets in a room")

  /** Verifies a made-up UNH address in You, by the code the Worker mailed it, then opens a section from Add courses */
  const verifiedAt = async (page: import("@playwright/test").Page, origin: string, worker: string, address: string, code: string) => {
    await open(page, origin, "/map/you")
    const { email, sendCode, code: field, verified } = you(page)
    await email.fill(address)
    await sendCode.click()
    await expect(sheetText(page, `Code sent to ${address}`)).toBeVisible()
    const mail = await (await fetch(`${worker}/__mail?all`)).json() as { to: string, subject: string }[]
    await field.fill(mail.findLast(({ to }) => to === address)!.subject.slice(0, 6))
    await courses(page).panel.getByRole("button", { name: "Confirm" }).click()
    await expect(verified).toBeVisible()
    await courses(page).add.fill(code)
    await courses(page).row(code).getByRole("button").first().click()
  }

  const sheetText = (page: import("@playwright/test").Page, text: string) =>
    courses(page).panel.getByText(text)

  for (const [id, status, said] of [["CRS-11", 404, /not published/i], ["CRS-12", 500, /couldn.t (be )?load/i]] as const)
    test(`[${id}] a verified device whose term's finals ${status === 404 ? "aren't published yet is told so" : "can't be fetched is told they couldn't load"}, on a section's page`, async ({ page, fixture, worker, browserName }) => {
      // On the real clock, as the Worker's is, with the term eight weeks in and its finals still to come
      const now = shiftedYear(Date.now())!
      const section = placed(now.terms[0])!
      await routeYear(page, now)
      let asked = 0
      await page.route(/\/api\/finals\/\d+$/, route => {
        asked++
        return route.fulfill({ status, body: "No finals" })
      })
      await verifiedAt(page, fixture.origin, worker!.origin, `${id.toLowerCase()}-${browserName}@unh.edu`, codeOf(section))
      const { heading, line } = courses(page)
      await expect(heading).toHaveText(section.title)
      await expect(line("Weekly")).toBeVisible()
      await expect.poll(() => asked).toBeGreaterThan(0)
      // Verified, so it isn't told to verify
      await expect(line("Final").filter({ hasText: "Verify your UNH email" })).toHaveCount(0)
      await expect(line(/^Final/)).toContainText(said)
    })
})
