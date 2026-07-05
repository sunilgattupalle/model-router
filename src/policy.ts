import { getDb } from "./db.js";

const TIER_RANK: Record<string, number> = { haiku: 0, sonnet: 1, opus: 2 };
const TIER_ORDER = ["haiku", "sonnet", "opus"];

export interface PolicyConfig {
  // Global defaults
  max_tier?: string;
  min_tier?: string;
  force_model?: string;
  monthly_budget_usd?: number;

  // Per-user overrides keyed by user id
  users?: Record<string, UserPolicy>;

  // Per-project overrides keyed by project id (from x-project-id header)
  projects?: Record<string, UserPolicy>;
}

export interface UserPolicy {
  max_tier?: string;
  min_tier?: string;
  force_model?: string;
  monthly_budget_usd?: number;
}

export interface PolicyContext {
  userId?: string;
  projectId?: string;
}

export interface PolicyResult {
  tier: string;
  clamped: boolean;
  reason: string;
}

// Clamp a tier to [min_tier, max_tier] range
function clampTier(tier: string, minTier?: string, maxTier?: string): { tier: string; clamped: boolean; reason: string } {
  const rank = TIER_RANK[tier] ?? 1;
  const minRank = minTier ? (TIER_RANK[minTier] ?? 0) : 0;
  const maxRank = maxTier ? (TIER_RANK[maxTier] ?? 2) : 2;

  if (rank > maxRank) {
    return { tier: TIER_ORDER[maxRank], clamped: true, reason: `policy: capped at max_tier=${maxTier}` };
  }
  if (rank < minRank) {
    return { tier: TIER_ORDER[minRank], clamped: true, reason: `policy: elevated to min_tier=${minTier}` };
  }
  return { tier, clamped: false, reason: "" };
}

// Get the monthly spend for a user (or global if no userId)
function getMonthlySpend(userId?: string): number {
  const db = getDb();
  const now = new Date();
  // First day of current month in ms
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  if (userId) {
    const row = db.prepare(`
      SELECT COALESCE(SUM(o.cost_usd), 0) as spend
      FROM outcomes o
      JOIN decisions d ON d.id = o.decision_id
      WHERE d.timestamp >= ? AND d.user_id = ?
    `).get(monthStart, userId) as { spend: number };
    return row.spend;
  }

  const row = db.prepare(`
    SELECT COALESCE(SUM(o.cost_usd), 0) as spend
    FROM outcomes o
    JOIN decisions d ON d.id = o.decision_id
    WHERE d.timestamp >= ?
  `).get(monthStart) as { spend: number };
  return row.spend;
}

export function applyPolicy(
  proposedTier: string,
  policy: PolicyConfig,
  ctx: PolicyContext = {}
): PolicyResult {
  // Resolve effective policy: user > project > global
  const userPolicy = ctx.userId ? policy.users?.[ctx.userId] : undefined;
  const projectPolicy = ctx.projectId ? policy.projects?.[ctx.projectId] : undefined;

  const effective: UserPolicy = {
    max_tier: userPolicy?.max_tier ?? projectPolicy?.max_tier ?? policy.max_tier,
    min_tier: userPolicy?.min_tier ?? projectPolicy?.min_tier ?? policy.min_tier,
    force_model: userPolicy?.force_model ?? projectPolicy?.force_model ?? policy.force_model,
    monthly_budget_usd: userPolicy?.monthly_budget_usd ?? projectPolicy?.monthly_budget_usd ?? policy.monthly_budget_usd,
  };

  // force_model overrides everything
  if (effective.force_model) {
    return { tier: effective.force_model, clamped: true, reason: `policy: force_model=${effective.force_model}` };
  }

  // Budget cap: if over monthly budget, downgrade to haiku
  if (effective.monthly_budget_usd !== undefined) {
    const spent = getMonthlySpend(ctx.userId);
    if (spent >= effective.monthly_budget_usd) {
      return {
        tier: "haiku",
        clamped: true,
        reason: `policy: monthly budget $${effective.monthly_budget_usd} reached ($${spent.toFixed(4)} spent), forced to haiku`,
      };
    }
  }

  // Clamp to [min_tier, max_tier]
  const clamped = clampTier(proposedTier, effective.min_tier, effective.max_tier);
  if (clamped.clamped) {
    return { tier: clamped.tier, clamped: true, reason: clamped.reason };
  }

  return { tier: proposedTier, clamped: false, reason: "" };
}
