import fs from "node:fs";
import path from "node:path";

function sqlFactory() {
  if (globalThis.__YIQI_SQLJS__) return globalThis.__YIQI_SQLJS__;
  throw new Error("sql.js has not been initialized; load bootstrap.mjs first");
}

function normalizeParams(params) {
  if (params == null) return [];
  if (Array.isArray(params)) return params;
  if (typeof params === "object" && params.constructor === Object) return Object.values(params);
  return [params];
}

class StatementShim {
  constructor(db, statement, sql) {
    this.db = db;
    this.statement = statement;
    this.sql = sql;
  }

  bind(...params) {
    const values = normalizeParams(params.length === 1 ? params[0] : params);
    try {
      this.statement.bind(values);
    } catch {
      this.statement.bind(values.map((value, index) => [index + 1, value]));
    }
    return this;
  }

  step() {
    return this.statement.step();
  }

  get(...params) {
    if (params.length) this.bind(...params);
    if (!this.statement.step()) return undefined;
    return this.statement.getAsObject();
  }

  all(...params) {
    if (params.length) this.bind(...params);
    const rows = [];
    while (this.statement.step()) rows.push(this.statement.getAsObject());
    return rows;
  }

  run(...params) {
    if (params.length) this.bind(...params);
    this.statement.step();
    let changes = 0;
    let lastInsertRowid = 0;
    try {
      const changeRow = this.db.sql.exec("SELECT changes() AS changes, last_insert_rowid() AS rowid")[0];
      changes = Number(changeRow?.values?.[0]?.[0] || 0);
      lastInsertRowid = Number(changeRow?.values?.[0]?.[1] || 0);
    } catch {}
    this.db.schedulePersist();
    return { changes, lastInsertRowid };
  }

  reset() {
    this.statement.reset();
    return this;
  }

  free() {
    this.statement.free();
  }

  finalize() {
    this.free();
  }
}

export class DatabaseSync {
  constructor(filename) {
    this.filename = path.resolve(filename);
    this.sql = sqlFactory();
    this.dirty = false;
    this.persistTimer = 0;
    this.persisting = false;
    this.closed = false;
    // 合并短时间内的多次写入，避免高频全量落盘拖慢事件循环
    this.persistDebounceMs = 2000;
    fs.mkdirSync(path.dirname(this.filename), { recursive: true });
    const bytes = fs.existsSync(this.filename) ? new Uint8Array(fs.readFileSync(this.filename)) : null;
    this.db = bytes && bytes.length ? new this.sql.Database(bytes) : new this.sql.Database();
    process.on("exit", () => {
      try { this.persistNowSync(); } catch { /* ignore */ }
    });
  }

  prepare(sql) {
    return new StatementShim(this, this.db.prepare(sql), sql);
  }

  exec(sql) {
    if (this.closed) throw new Error("database is closed");
    try {
      this.db.exec(String(sql));
    } catch (error) {
      if (!/PRAGMA journal_mode/i.test(String(sql))) throw error;
    }
    if (!/^(?:BEGIN|COMMIT|ROLLBACK|PRAGMA|SELECT)\b/i.test(String(sql).trim())) this.schedulePersist();
    return this;
  }

  close() {
    if (this.closed) return;
    try { this.persistNowSync(); } catch { /* ignore */ }
    this.db.close();
    this.closed = true;
  }

  schedulePersist() {
    this.dirty = true;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = 0;
      void this.persistNow();
    }, this.persistDebounceMs);
  }

  async persistNow() {
    if (this.persisting || !this.dirty || this.closed) return;
    this.persisting = true;
    try {
      const bytes = this.db.export();
      const temporary = `${this.filename}.tmp`;
      await fs.promises.writeFile(temporary, Buffer.from(bytes));
      try {
        await fs.promises.rename(temporary, this.filename);
      } catch {
        try { await fs.promises.unlink(this.filename); } catch { /* ignore */ }
        await fs.promises.rename(temporary, this.filename);
      }
      this.dirty = false;
    } catch (error) {
      // 落盘失败不致命：内存数据仍在，稍后重试
    } finally {
      this.persisting = false;
      if (this.dirty && !this.closed) this.schedulePersist();
    }
  }

  persistNowSync() {
    if (!this.dirty || this.closed) return;
    try {
      const bytes = this.db.export();
      const temporary = `${this.filename}.tmp`;
      fs.writeFileSync(temporary, Buffer.from(bytes));
      try {
        fs.renameSync(temporary, this.filename);
      } catch {
        try { fs.unlinkSync(this.filename); } catch { /* ignore */ }
        fs.renameSync(temporary, this.filename);
      }
      this.dirty = false;
    } catch { /* ignore */ }
  }
}
