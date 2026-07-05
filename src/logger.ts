import { randomUUID } from "crypto";
import { createHash } from "crypto";
import { getDb } from "./db.js";

export interface Decision {
  id: string;
  timestamp: number;
  promptHash: string;
  promptTokens: number;
  modelSelected: string;
  ruleMatched: string;
  escalatedFrom: string | null;
  confidence: number;
  strategyWinner?: string | null;
  strategyConfidenceMl?: number | null;
  strategyConfidenceRule?: number | null;
  userId?: string | null;
  projectId?: string | null;
}

export interface Outcome {
  decisionId: string;
  tokensUsed: number;
  latencyMs: number;
  status: "success" | "error" | "escalated";
  retries: number;
  costUsd: number;
}

export function logDecision(params: Omit<Decision, "id" | "timestamp">): Decision {
  const decision: Decision = {
    id: randomUUID(),
    timestamp: Date.now(),
    ...params,
  };

  const db = getDb();
  db.prepare(`
    INSERT INTO decisions (id, timestamp, prompt_hash, prompt_tokens, model_selected, rule_matched, escalated_from, confidence, strategy_winner, strategy_confidence_ml, strategy_confidence_rule, user_id, project_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    decision.id,
    decision.timestamp,
    decision.promptHash,
    decision.promptTokens,
    decision.modelSelected,
    decision.ruleMatched,
    decision.escalatedFrom,
    decision.confidence,
    decision.strategyWinner ?? null,
    decision.strategyConfidenceMl ?? null,
    decision.strategyConfidenceRule ?? null,
    decision.userId ?? null,
    decision.projectId ?? null,
  );

  return decision;
}

export function logOutcome(outcome: Outcome): void {
  const db = getDb();
  db.prepare(`
    INSERT OR REPLACE INTO outcomes (decision_id, tokens_used, latency_ms, status, retries, cost_usd)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    outcome.decisionId,
    outcome.tokensUsed,
    outcome.latencyMs,
    outcome.status,
    outcome.retries,
    outcome.costUsd,
  );
}

export function logFeedback(params: {
  decisionId: string;
  signal: "escalation" | "rerun" | "judge" | "explicit";
  value: -1 | 0 | 1;
  correctTier?: string;
  metadata?: Record<string, unknown>;
}): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO feedback (id, decision_id, timestamp, signal, value, correct_tier, metadata)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(),
    params.decisionId,
    Date.now(),
    params.signal,
    params.value,
    params.correctTier ?? null,
    params.metadata ? JSON.stringify(params.metadata) : null,
  );
}

export function hashPrompt(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex").slice(0, 16);
}
