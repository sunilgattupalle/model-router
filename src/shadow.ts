import { getDb } from "./db.js";
import { randomUUID } from "crypto";

export interface ShadowDecision {
  primaryStrategy: string;
  primaryModel: string;
  shadowStrategy: string;
  shadowModel: string;
  agreed: boolean;
}

// Log a shadow routing decision for A/B comparison
export function logShadowDecision(params: {
  decisionId: string;
  primaryStrategy: string;
  primaryModel: string;
  shadowStrategy: string;
  shadowModel: string;
}): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO shadow_decisions (id, decision_id, timestamp, primary_strategy, primary_model, shadow_strategy, shadow_model, agreed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(),
    params.decisionId,
    Date.now(),
    params.primaryStrategy,
    params.primaryModel,
    params.shadowStrategy,
    params.shadowModel,
    params.primaryModel === params.shadowModel ? 1 : 0,
  );
}

export interface ShadowStats {
  total: number;
  agreementRate: number;
  byComparison: Array<{
    primaryModel: string;
    shadowModel: string;
    count: number;
  }>;
}

export function getShadowStats(since?: number): ShadowStats {
  const db = getDb();
  const sinceTs = since ?? Date.now() - 7 * 24 * 60 * 60 * 1000;

  const total = db.prepare(
    "SELECT COUNT(*) as count FROM shadow_decisions WHERE timestamp > ?"
  ).get(sinceTs) as { count: number };

  const agreed = db.prepare(
    "SELECT COUNT(*) as count FROM shadow_decisions WHERE agreed = 1 AND timestamp > ?"
  ).get(sinceTs) as { count: number };

  const byComparison = db.prepare(`
    SELECT primary_model, shadow_model, COUNT(*) as count
    FROM shadow_decisions
    WHERE timestamp > ?
    GROUP BY primary_model, shadow_model
    ORDER BY count DESC
  `).all(sinceTs) as Array<{ primary_model: string; shadow_model: string; count: number }>;

  return {
    total: total.count,
    agreementRate: total.count > 0 ? agreed.count / total.count : 0,
    byComparison: byComparison.map(r => ({
      primaryModel: r.primary_model,
      shadowModel: r.shadow_model,
      count: r.count,
    })),
  };
}
