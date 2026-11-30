/// <reference types="node" />
// A D1 database for tests: Node's own SQLite behind the slice of D1's API that Drizzle uses, with every table
// worker/schema.mts declares, as drizzle-kit would migrate an empty database to

import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api"
import * as schema from "../../worker/schema.mts"

const ddl = await generateSQLiteMigration(await generateSQLiteDrizzleJson({}), await generateSQLiteDrizzleJson(schema))

export const d1 = () => {
  const db = new DatabaseSync(":memory:")
  for (const statement of ddl)
    db.exec(statement)
  // As D1 reports it with every result
  const size_after = () => Number(db.prepare("select page_count * page_size as bytes from pragma_page_count, pragma_page_size").get()!.bytes)
  const prepare = (sql: string, params: unknown[] = []): any => {
    const values = params as SQLInputValue[]
    return {
      bind: (...bound: unknown[]) => prepare(sql, bound),
      all: async () => ({ results: db.prepare(sql).all(...values), success: true, meta: { size_after: size_after() } }),
      raw: async () => db.prepare(sql).all(...values).map(row => Object.values(row)),
      first: async () => db.prepare(sql).get(...values) ?? null,
      run: async () => ({ results: [], success: true, meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
      /** As a batch runs it: at once, within the batch's transaction */
      sync: () => ({ results: db.prepare(sql).all(...values), success: true, meta: { size_after: size_after() } })
    }
  }
  return {
    prepare: (sql: string) => prepare(sql),
    // One transaction, run whole before anything else is, as D1 runs a batch
    batch: async (statements: any[]) => {
      db.exec("BEGIN")
      try {
        const results = statements.map(statement => statement.sync())
        db.exec("COMMIT")
        return results
      }
      catch (error) {
        db.exec("ROLLBACK")
        throw error
      }
    },
    /** For looking at what was written */
    sqlite: db
  } as unknown as D1Database & { sqlite: DatabaseSync }
}

/**
 * A database whose every statement, and every batch, waits its turn of a fast-check scheduler, so requests run at once
 * interleave at each of their reads and writes, as concurrent requests to D1 do; a batch is still one transaction
 */
export const scheduled = (db: D1Database, scheduler: { schedule<T>(task: Promise<T>, label?: string): Promise<T> }): D1Database => {
  const wrap = (statement: any, sql: string): any => ({
    bind:  (...values: unknown[]) => wrap(statement.bind(...values), sql),
    all:   async () => (await scheduler.schedule(Promise.resolve(), sql), statement.all()),
    raw:   async () => (await scheduler.schedule(Promise.resolve(), sql), statement.raw()),
    first: async () => (await scheduler.schedule(Promise.resolve(), sql), statement.first()),
    run:   async () => (await scheduler.schedule(Promise.resolve(), sql), statement.run()),
    sync:  () => statement.sync()
  })
  return {
    prepare: (sql: string) => wrap(db.prepare(sql), sql),
    batch:   async (statements: unknown[]) => (await scheduler.schedule(Promise.resolve(), "batch"), db.batch(statements as D1PreparedStatement[]))
  } as unknown as D1Database
}
