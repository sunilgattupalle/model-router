import Database from "better-sqlite3";
import { join } from "path";

const DB_PATH = join(import.meta.dirname, "..", "data", "router.db");

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    migrate(db);
  }
  return db;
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
      confidence REAL,
      strategy_winner TEXT,
      strategy_confidence_ml REAL,
      strategy_confidence_rule REAL,
      user_id TEXT,
      project_id TEXT
    );

    CREATE TABLE IF NOT EXISTS outcomes (
      decision_id TEXT PRIMARY KEY REFERENCES decisions(id),
      tokens_used INTEGER,
      latency_ms INTEGER,
      status TEXT NOT NULL,
      retries INTEGER DEFAULT 0,
      cost_usd REAL
    );

    CREATE INDEX IF NOT EXISTS idx_decisions_timestamp ON decisions(timestamp);
    CREATE INDEX IF NOT EXISTS idx_decisions_model ON decisions(model_selected);
  `);

  // Additive migrations — safe to run repeatedly (errors are swallowed)
  for (const alter of [
    "ALTER TABLE decisions ADD COLUMN strategy_winner TEXT",
    "ALTER TABLE decisions ADD COLUMN strategy_confidence_ml REAL",
    "ALTER TABLE decisions ADD COLUMN strategy_confidence_rule REAL",
    "ALTER TABLE decisions ADD COLUMN user_id TEXT",
    "ALTER TABLE decisions ADD COLUMN project_id TEXT",
  ]) {
    try { db.exec(alter); } catch { /* column already exists */ }
  }

  db.exec(`


    -- API key → user mapping (Phase 4)
    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      key_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      label TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash);
    CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);

    -- Feedback signals for ML retraining (Phase 2)
    CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,
      decision_id TEXT REFERENCES decisions(id),
      timestamp INTEGER NOT NULL,
      signal TEXT NOT NULL,      -- 'escalation' | 'rerun' | 'judge' | 'explicit'
      value INTEGER NOT NULL,    -- -1 (wrong tier) | 0 (neutral) | 1 (correct)
      correct_tier TEXT,         -- what tier should have been used (null if unknown)
      metadata TEXT              -- JSON: additional context
    );

    CREATE INDEX IF NOT EXISTS idx_feedback_decision ON feedback(decision_id);
    CREATE INDEX IF NOT EXISTS idx_feedback_signal ON feedback(signal);

    -- A/B shadow routing log (Phase 5)
    CREATE TABLE IF NOT EXISTS shadow_decisions (
      id TEXT PRIMARY KEY,
      decision_id TEXT REFERENCES decisions(id),
      timestamp INTEGER NOT NULL,
      primary_strategy TEXT NOT NULL,
      primary_model TEXT NOT NULL,
      shadow_strategy TEXT NOT NULL,
      shadow_model TEXT NOT NULL,
      agreed INTEGER NOT NULL DEFAULT 0  -- 1 if both picked same model
    );

    CREATE INDEX IF NOT EXISTS idx_shadow_decision ON shadow_decisions(decision_id);
    CREATE INDEX IF NOT EXISTS idx_shadow_timestamp ON shadow_decisions(timestamp);
  `);
}
