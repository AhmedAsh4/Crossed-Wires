/** A local D1 stand-in on node:sqlite (same SQLite dialect D1 runs) for the tests. */
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { D1Database, D1Statement } from "../src/store.js";

// Vite 5 strips the `node:` prefix, and `sqlite` only exists with it: load at runtime
const sqlite = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const MIGRATIONS = join(import.meta.dirname, "..", "migrations");

class Statement implements D1Statement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly values: unknown[] = []
  ) {}

  bind(...values: unknown[]): D1Statement {
    return new Statement(this.db, this.sql, values);
  }

  private params(): SQLInputValue[] {
    return this.values.map((v) => (typeof v === "boolean" ? Number(v) : v)) as SQLInputValue[];
  }

  async first<T>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.params()) as T | undefined) ?? null;
  }

  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.db.prepare(this.sql).all(...this.params()) as T[] };
  }

  async run(): Promise<unknown> {
    return this.db.prepare(this.sql).run(...this.params());
  }
}

export class LocalD1 implements D1Database {
  readonly sqlite: DatabaseSync = new sqlite.DatabaseSync(":memory:");
  failing = false;

  prepare(sql: string): D1Statement {
    if (this.failing) throw new Error("D1 unavailable");
    return new Statement(this.sqlite, sql);
  }

  /** All-or-nothing, like D1's batch. */
  async batch(statements: D1Statement[]): Promise<unknown[]> {
    this.sqlite.exec("BEGIN");
    try {
      const out: unknown[] = [];
      for (const s of statements) out.push(await s.run());
      this.sqlite.exec("COMMIT");
      return out;
    } catch (err) {
      this.sqlite.exec("ROLLBACK");
      throw err;
    }
  }

  migrate(): this {
    for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
      this.sqlite.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
    }
    return this;
  }
}
