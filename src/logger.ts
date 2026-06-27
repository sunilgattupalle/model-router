import { randomUUID } from "crypto";
import { createHash } from "crypto";
import { getDb } from "./db.js";
import type { ExecutionHealth, FeatureVector, ShadowDecision, TaskQuality } from "./pipeline/types.js";

export interface Decision {
  id: string;
  timestamp: number;
  promptHash: string;
  promptTokens: number;
  modelSelected: string;
  ruleMatched: string;
  escalatedFrom: string | null;
  confidence: number;
  sessionId?: string;
  turnId?: string;
  attemptId?: string;
  parentAttemptId?: string;
  featuresJson?: string;
  strategy?: string;
}

export interface Outcome {
  decisionId: string;
  tokensUsed: number;
  latencyMs: number;
  status: "success" | "error" | "escalated";
  retries: number;
  costUsd: number;
  executionHealth?: ExecutionHealth;
  taskQuality?: TaskQuality;
  qualitySignals?: Record<string, boolean | number | string>;
}

export interface LogDecisionParams {
  promptHash: string;
  promptTokens: number;
  modelSelected: string;
  ruleMatched: string;
  escalatedFrom: string | null;
  confidence: number;
  sessionId?: string;
  turnId?: string;
  attemptId?: string;
  parentAttemptId?: string;
  features?: FeatureVector;
  strategy?: string;
  shadowDecisions?: ShadowDecision[];
}

export function logDecision(params: LogDecisionParams): Decision {
  const decision: Decision = {
    id: randomUUID(),
    timestamp: Date.now(),
    attemptId: params.attemptId ?? randomUUID(),
    ...params,
    featuresJson: params.features ? JSON.stringify({ values: params.features.values, names: params.features.names }) : undefined,
  };

  const db = getDb();
  db.prepare(
    `INSERT INTO decisions (
      id, timestamp, prompt_hash, prompt_tokens, model_selected, rule_matched,
      escalated_from, confidence, session_id, turn_id, attempt_id, parent_attempt_id,
      features_json, strategy
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    decision.id,
    decision.timestamp,
    decision.promptHash,
    decision.promptTokens,
    decision.modelSelected,
    decision.ruleMatched,
    decision.escalatedFrom,
    decision.confidence,
    decision.sessionId ?? null,
    decision.turnId ?? null,
    decision.attemptId ?? null,
    decision.parentAttemptId ?? null,
    decision.featuresJson ?? null,
    decision.strategy ?? null,
  );

  if (params.shadowDecisions?.length) {
    const insertShadow = db.prepare(
      `INSERT INTO shadow_decisions (decision_id, strategy, model_selected, reasoning, confidence)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const shadow of params.shadowDecisions) {
      insertShadow.run(decision.id, shadow.strategy, shadow.model, shadow.reasoning, shadow.confidence);
    }
  }

  return decision;
}

export function logOutcome(outcome: Outcome): void {
  const db = getDb();
  db.prepare(
    `INSERT OR REPLACE INTO outcomes (
      decision_id, tokens_used, latency_ms, status, retries, cost_usd,
      execution_health, task_quality, quality_signals_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    outcome.decisionId,
    outcome.tokensUsed,
    outcome.latencyMs,
    outcome.status,
    outcome.retries,
    outcome.costUsd,
    outcome.executionHealth ?? null,
    outcome.taskQuality ?? "unknown",
    outcome.qualitySignals ? JSON.stringify(outcome.qualitySignals) : null,
  );
}

export function findDecisionForOutcome(sessionId: string, turnId?: string): Decision | null {
  const db = getDb();
  let row: Record<string, unknown> | undefined;

  if (turnId) {
    row = db
      .prepare(
        `SELECT d.* FROM decisions d
         LEFT JOIN outcomes o ON d.id = o.decision_id
         WHERE d.session_id = ? AND d.turn_id = ? AND o.decision_id IS NULL
         ORDER BY d.timestamp DESC LIMIT 1`,
      )
      .get(sessionId, turnId) as Record<string, unknown> | undefined;
  }

  if (!row) {
    row = db
      .prepare(
        `SELECT d.* FROM decisions d
         LEFT JOIN outcomes o ON d.id = o.decision_id
         WHERE d.session_id = ? AND o.decision_id IS NULL
         ORDER BY d.timestamp DESC LIMIT 1`,
      )
      .get(sessionId) as Record<string, unknown> | undefined;
  }

  if (!row) return null;

  return {
    id: row.id as string,
    timestamp: row.timestamp as number,
    promptHash: row.prompt_hash as string,
    promptTokens: row.prompt_tokens as number,
    modelSelected: row.model_selected as string,
    ruleMatched: row.rule_matched as string,
    escalatedFrom: row.escalated_from as string | null,
    confidence: row.confidence as number,
    sessionId: row.session_id as string | undefined,
    turnId: row.turn_id as string | undefined,
    attemptId: row.attempt_id as string | undefined,
    parentAttemptId: row.parent_attempt_id as string | undefined,
    featuresJson: row.features_json as string | undefined,
    strategy: row.strategy as string | undefined,
  };
}

export function hashPrompt(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex").slice(0, 16);
}
