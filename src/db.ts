import Database from "better-sqlite3";
import { join } from "path";
import { existsSync, unlinkSync } from "fs";

const DB_PATH =
  process.env.VITEST === "true"
    ? "file::memory:?cache=shared"
    : join(import.meta.dirname, "..", "data", "router.db");

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    migrate(db);
  }
  return db;
}

function columnExists(db: Database.Database, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return cols.some((c) => c.name === column);
}

function addColumnIfMissing(db: Database.Database, table: string, column: string, definition: string): void {
  if (!columnExists(db, table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function migrate(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS decisions (
      id TEXT PRIMARY KEY,
      timestamp INTEGER NOT NULL,
      prompt_hash TEXT,
      prompt_tokens INTEGER,
      model_selected TEXT NOT NULL,
      rule_matched TEXT,
      escalated_from TEXT,
      confidence REAL
    );

    CREATE TABLE IF NOT EXISTS outcomes (
      decision_id TEXT PRIMARY KEY REFERENCES decisions(id),
      tokens_used INTEGER,
      latency_ms INTEGER,
      status TEXT NOT NULL,
      retries INTEGER DEFAULT 0,
      cost_usd REAL
    );

    CREATE TABLE IF NOT EXISTS shadow_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      decision_id TEXT NOT NULL REFERENCES decisions(id),
      strategy TEXT NOT NULL,
      model_selected TEXT NOT NULL,
      reasoning TEXT,
      confidence REAL
    );

    CREATE INDEX IF NOT EXISTS idx_decisions_timestamp ON decisions(timestamp);
    CREATE INDEX IF NOT EXISTS idx_decisions_model ON decisions(model_selected);
  `);

  // Phase 1: explicit correlation IDs and feature storage
  addColumnIfMissing(db, "decisions", "session_id", "TEXT");
  addColumnIfMissing(db, "decisions", "turn_id", "TEXT");
  addColumnIfMissing(db, "decisions", "attempt_id", "TEXT");
  addColumnIfMissing(db, "decisions", "parent_attempt_id", "TEXT");
  addColumnIfMissing(db, "decisions", "features_json", "TEXT");
  addColumnIfMissing(db, "decisions", "strategy", "TEXT");

  // Phase 1: separate execution health from task quality
  addColumnIfMissing(db, "outcomes", "execution_health", "TEXT");
  addColumnIfMissing(db, "outcomes", "task_quality", "TEXT DEFAULT 'unknown'");
  addColumnIfMissing(db, "outcomes", "quality_signals_json", "TEXT");

  if (columnExists(db, "decisions", "session_id")) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_decisions_session ON decisions(session_id)`);
  }
}

/** Reset DB connection (for tests) */
export function resetDb(): void {
  if (db) {
    db.close();
    db = null;
  }
  if (process.env.VITEST !== "true" && existsSync(DB_PATH)) {
    unlinkSync(DB_PATH);
  }
}
