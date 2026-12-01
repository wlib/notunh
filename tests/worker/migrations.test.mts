/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { URL } from "node:url"
import { test, expect } from "vitest"
import { d1 } from "./d1.mts"

const MIGRATIONS = new URL("../../worker/migrations/", import.meta.url)

/** The migrations in a folder, in the order wrangler applies them */
const migrationsIn = (folder: URL) =>
  readdirSync(folder).filter(name => name.endsWith(".sql")).sort().map(name => readFileSync(new URL(name, folder), "utf8"))

/** Every table and index, with each table's columns as SQLite has them */
const schemaOf = (db: DatabaseSync) =>
  Object.fromEntries(db.prepare("select type, name, tbl_name from sqlite_master where name not like 'sqlite_%' order by name").all().map(({ type, name, tbl_name }) => [
    name,
    type === "table" ? db.prepare(`select name, type, "notnull", pk from pragma_table_info(?)`).all(name) : `index on ${tbl_name}`
  ]))

test("the migrations take the database the deployed Worker has to the one this Worker declares, numbering its models' rows by day, and the Worker before keeps storing models between", () => {
  const db = new DatabaseSync(":memory:")
  const [deployed, pending] = [migrationsIn(MIGRATIONS).slice(0, 2), migrationsIn(MIGRATIONS).slice(2)]
  for (const sql of deployed)
    db.exec(sql)
  const store = db.prepare("insert into models (name, through, state) values (?, ?, '{}')")
  for (const [name, through] of [["buses", "2026-10-09"], ["buses", "2026-10-07"], ["laundry", "2026-10-08"], ["buses", "2026-10-08"]])
    store.run(name, through)
  for (const sql of pending)
    db.exec(sql)
  const rows = db.prepare("select name, through, revision, written from models order by name, written").all()
  expect(rows.map(({ name, through, written }) => [name, through, written])).toEqual([
    ["buses", "2026-10-07", 1], ["buses", "2026-10-08", 2], ["buses", "2026-10-09", 3], ["laundry", "2026-10-08", 1]
  ])
  expect(new Set(rows.map(({ revision }) => revision)).size).toBe(rows.length)
  // What the Worker before stores between migrating and deploying is numbered before every write, so never the latest
  store.run("buses", "2026-10-10")
  expect(db.prepare("select through from models where name = 'buses' order by written desc limit 1").get()).toEqual({ through: "2026-10-09" })
  // Once that Worker is gone, what's held back until then
  for (const sql of migrationsIn(new URL("after-deploy/", MIGRATIONS)))
    db.exec(sql)
  expect(schemaOf(db)).toEqual(schemaOf(d1().sqlite))
})

test("rows the Worker before writes between the migration and the deploy, or beside this Worker while both run, carry their own writer's stamp, so a device's writes are never measured by another's clock", () => {
  const db = new DatabaseSync(":memory:")
  for (const sql of migrationsIn(MIGRATIONS))
    db.exec(sql)
  // This Worker keeps a write of a device whose clock ran an hour ahead: stamped by the Worker's clock, its own stamp beside
  db.prepare("insert into state (person, key, value, at, by, wrote) values ('p', 'dining-hall', '\"hoco\"', 1000, 'y', 3601000)").run()
  // The Worker before, as it wrote state: value, stamp and writer, never the writer's own stamp
  const before = db.prepare(`insert into state (person, key, value, at, by) values ('p', ?, ?, ?, ?)
    on conflict (person, key) do update set value = excluded.value, at = excluded.at, by = excluded.by where excluded.at > state.at`)
  before.run("dining-hall", "\"philbrook\"", 2000, "x")
  before.run("map-goals", "[]", 1500, "x")
  const rows = () => db.prepare("select key, at, by, wrote from state order by key").all()
  expect(rows()).toEqual([{ key: "dining-hall", at: 2000, by: "x", wrote: 2000 }, { key: "map-goals", at: 1500, by: "x", wrote: 1500 }])
  // This Worker's own writes say their writer's stamp, which stands
  db.prepare("update state set value = '\"hoco\"', at = 2500, by = 'z', wrote = 9000 where key = 'dining-hall'").run()
  expect(rows()[0]).toEqual({ key: "dining-hall", at: 2500, by: "z", wrote: 9000 })
  // Once that Worker is gone, the triggers go too
  for (const sql of migrationsIn(new URL("after-deploy/", MIGRATIONS)))
    db.exec(sql)
  expect(db.prepare("select name from sqlite_master where type = 'trigger'").all()).toEqual([])
})

test("the Worker before codes keeps its one attempt at an address in emails between the migration and the deploy, beside this Worker's codes, until the columns go", () => {
  const db = new DatabaseSync(":memory:")
  for (const sql of migrationsIn(MIGRATIONS))
    db.exec(sql)
  // The Worker before, sending a code and checking it, as it wrote and read emails
  const attempt = db.prepare(`insert into emails (address, pending, code, expires, tries) values (?, ?, ?, ?, 0)
    on conflict (address) do update set pending = excluded.pending, code = excluded.code, expires = excluded.expires, tries = 0`)
  attempt.run("ana@unh.edu", "p", "hash", 1000)
  db.prepare("update emails set person = 'p', verified = 500, pending = null, code = null, expires = null, tries = 0 where address = ?").run("ana@unh.edu")
  // This Worker, sending a code and verifying another address, never naming those columns
  db.prepare("insert into codes (address, device, code, token, sent) values ('bo@unh.edu', 'd', 'c', 't', 1)").run()
  db.prepare(`insert into emails (address, person, verified) values ('bo@unh.edu', 'q', 2)
    on conflict (address) do update set person = excluded.person, verified = excluded.verified`).run()
  expect(db.prepare("select address, person, verified from emails order by address").all()).toEqual([
    { address: "ana@unh.edu", person: "p", verified: 500 }, { address: "bo@unh.edu", person: "q", verified: 2 }
  ])
  // Once that Worker is gone, its columns go, and what's verified stays
  for (const sql of migrationsIn(new URL("after-deploy/", MIGRATIONS)))
    db.exec(sql)
  expect(db.prepare("select * from emails order by address").all()).toEqual([
    { address: "ana@unh.edu", person: "p", verified: 500 }, { address: "bo@unh.edu", person: "q", verified: 2 }
  ])
})
