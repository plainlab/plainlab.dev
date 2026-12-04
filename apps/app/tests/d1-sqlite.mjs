// A small stand-in for Cloudflare D1 over Node's built-in SQLite, for API tests. It applies the real
// migrations, supports prepare/bind/first/all/run and batch (one transaction, like D1).
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const norm = (v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v);
const plain = (r) => (r ? { ...r } : r);

class Statement {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...params) { return new Statement(this.db, this.sql, params.map(norm)); }
  exec() {
    const st = this.db.prepare(this.sql);
    if (st.columns().length) return { success: true, results: st.all(...this.params).map(plain), meta: {} };
    const info = st.run(...this.params);
    return { success: true, results: [], meta: { last_row_id: Number(info.lastInsertRowid), changes: Number(info.changes) } };
  }
  async first(col) {
    const r = this.db.prepare(this.sql).get(...this.params);
    if (!r) return null;
    return col ? r[col] : plain(r);
  }
  async all() { return this.exec(); }
  async run() { return this.exec(); }
}

export function createD1(migrationsDir) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const f of fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) db.exec(fs.readFileSync(path.join(migrationsDir, f), "utf8"));
  return {
    prepare: (sql) => new Statement(db, sql),
    async batch(stmts) {
      db.exec("BEGIN");
      try {
        const out = stmts.map((s) => s.exec());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    raw: db,
  };
}
