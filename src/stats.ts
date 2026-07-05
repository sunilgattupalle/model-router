import { getDb } from "./db.js";
import { getConfig } from "./router.js";

export interface ModelStats {
  count: number;
  totalCost: number;
  avgLatency: number;
  pct: number;
}

export interface DailyStats {
  date: string;
  total: number;
  byModel: Record<string, number>;
  cost: number;
}

export interface StrategyStats {
  winner: string;
  count: number;
  pct: number;
}

export interface Stats {
  totalRequests: number;
  byModel: Record<string, ModelStats>;
  escalationRate: number;
  totalCost: number;
  avgLatency: number;
  estimatedSavings: number;
  savingsPct: number;
  daily: DailyStats[];
  strategyStats: StrategyStats[];
  escalationTrend: { date: string; rate: number }[];
  // Phase 5: routing accuracy (% of decisions that didn't need escalation)
  routingAccuracy: number;
  // Feedback signal counts
  feedbackCounts: { signal: string; count: number; correctCount: number }[];
}

export function getStats(since?: number): Stats {
  const db = getDb();
  const cfg = getConfig();
  const sinceTs = since ?? Date.now() - 7 * 24 * 60 * 60 * 1000;

  const total = db.prepare(
    "SELECT COUNT(*) as count FROM decisions WHERE timestamp > ?"
  ).get(sinceTs) as { count: number };

  const byModelRows = db.prepare(`
    SELECT d.model_selected as model, COUNT(*) as count,
           COALESCE(SUM(o.cost_usd), 0) as total_cost,
           COALESCE(AVG(o.latency_ms), 0) as avg_latency
    FROM decisions d
    LEFT JOIN outcomes o ON d.id = o.decision_id
    WHERE d.timestamp > ?
    GROUP BY d.model_selected
  `).all(sinceTs) as Array<{ model: string; count: number; total_cost: number; avg_latency: number }>;

  const escalated = db.prepare(
    "SELECT COUNT(*) as count FROM decisions WHERE escalated_from IS NOT NULL AND timestamp > ?"
  ).get(sinceTs) as { count: number };

  const totalCost = byModelRows.reduce((sum, m) => sum + m.total_cost, 0);

  // All-Opus baseline cost for savings estimate
  const totalTokens = db.prepare(
    "SELECT COALESCE(SUM(o.tokens_used), 0) as tokens FROM outcomes o JOIN decisions d ON d.id = o.decision_id WHERE d.timestamp > ?"
  ).get(sinceTs) as { tokens: number };

  const opusCostPer1k = cfg.models.opus?.cost_per_1k_output ?? 0.075;
  const opusBaseline = (totalTokens.tokens / 1000) * opusCostPer1k;
  const estimatedSavings = opusBaseline - totalCost;
  const savingsPct = opusBaseline > 0 ? (estimatedSavings / opusBaseline) * 100 : 0;

  const modelStats: Record<string, ModelStats> = {};
  for (const m of byModelRows) {
    modelStats[m.model] = {
      count: m.count,
      totalCost: m.total_cost,
      avgLatency: m.avg_latency,
      pct: total.count > 0 ? (m.count / total.count) * 100 : 0,
    };
  }

  const avgLatency = byModelRows.length > 0
    ? byModelRows.reduce((sum, m) => sum + m.avg_latency * m.count, 0) /
      byModelRows.reduce((sum, m) => sum + m.count, 0)
    : 0;

  // Daily breakdown
  const dailyRows = db.prepare(`
    SELECT
      date(d.timestamp / 1000, 'unixepoch', 'localtime') as date,
      d.model_selected as model,
      COUNT(*) as count,
      COALESCE(SUM(o.cost_usd), 0) as cost
    FROM decisions d
    LEFT JOIN outcomes o ON d.id = o.decision_id
    WHERE d.timestamp > ?
    GROUP BY date, d.model_selected
    ORDER BY date DESC
  `).all(sinceTs) as Array<{ date: string; model: string; count: number; cost: number }>;

  const dailyMap: Record<string, DailyStats> = {};
  for (const r of dailyRows) {
    if (!dailyMap[r.date]) {
      dailyMap[r.date] = { date: r.date, total: 0, byModel: {}, cost: 0 };
    }
    dailyMap[r.date].total += r.count;
    dailyMap[r.date].byModel[r.model] = r.count;
    dailyMap[r.date].cost += r.cost;
  }
  const daily = Object.values(dailyMap).sort((a, b) => b.date.localeCompare(a.date));

  // Strategy win rate (hybrid mode)
  const strategyRows = db.prepare(`
    SELECT COALESCE(strategy_winner, 'n/a') as winner, COUNT(*) as count
    FROM decisions
    WHERE timestamp > ? AND strategy_winner IS NOT NULL
    GROUP BY strategy_winner
    ORDER BY count DESC
  `).all(sinceTs) as Array<{ winner: string; count: number }>;

  const strategyTotal = strategyRows.reduce((s, r) => s + r.count, 0);
  const strategyStats: StrategyStats[] = strategyRows.map(r => ({
    winner: r.winner,
    count: r.count,
    pct: strategyTotal > 0 ? (r.count / strategyTotal) * 100 : 0,
  }));

  // Escalation rate per day
  const escalationTrendRows = db.prepare(`
    SELECT
      date(timestamp / 1000, 'unixepoch', 'localtime') as date,
      COUNT(*) as total,
      SUM(CASE WHEN escalated_from IS NOT NULL THEN 1 ELSE 0 END) as escalated
    FROM decisions
    WHERE timestamp > ?
    GROUP BY date
    ORDER BY date DESC
  `).all(sinceTs) as Array<{ date: string; total: number; escalated: number }>;

  const escalationTrend = escalationTrendRows.map(r => ({
    date: r.date,
    rate: r.total > 0 ? r.escalated / r.total : 0,
  }));

  // Routing accuracy: % of non-escalated decisions with successful outcome
  const accuracyRow = db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN o.status = 'success' AND d.escalated_from IS NULL THEN 1 ELSE 0 END) as correct
    FROM decisions d
    LEFT JOIN outcomes o ON d.id = o.decision_id
    WHERE d.timestamp > ?
      AND d.rule_matched NOT LIKE 'session-pin%'
      AND d.rule_matched NOT LIKE 'compaction%'
      AND d.rule_matched NOT LIKE 'probe%'
  `).get(sinceTs) as { total: number; correct: number };

  const routingAccuracy = accuracyRow.total > 0
    ? accuracyRow.correct / accuracyRow.total
    : 1.0;

  // Feedback signal summary
  const feedbackRows = db.prepare(`
    SELECT signal, COUNT(*) as count,
           SUM(CASE WHEN value = 1 THEN 1 ELSE 0 END) as correct_count
    FROM feedback
    WHERE timestamp > ?
    GROUP BY signal
    ORDER BY count DESC
  `).all(sinceTs) as Array<{ signal: string; count: number; correct_count: number }>;

  const feedbackCounts = feedbackRows.map(r => ({
    signal: r.signal,
    count: r.count,
    correctCount: r.correct_count,
  }));

  return {
    totalRequests: total.count,
    byModel: modelStats,
    escalationRate: total.count > 0 ? escalated.count / total.count : 0,
    totalCost,
    avgLatency,
    estimatedSavings,
    savingsPct,
    daily,
    strategyStats,
    escalationTrend,
    routingAccuracy,
    feedbackCounts,
  };
}

function bar(pct: number, width = 20): string {
  const filled = Math.round((pct / 100) * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

export function formatStats(stats: Stats): string {
  const lines: string[] = [
    ``,
    `📊 Model Router Stats (last 7 days)`,
    `${"─".repeat(50)}`,
    `Total requests : ${stats.totalRequests}`,
    `Total cost     : $${stats.totalCost.toFixed(4)}`,
    `Opus baseline  : $${(stats.totalCost + stats.estimatedSavings).toFixed(4)}`,
    `Savings        : $${stats.estimatedSavings.toFixed(4)} (${stats.savingsPct.toFixed(1)}%)`,
    `Routing accuracy: ${(stats.routingAccuracy * 100).toFixed(1)}%`,
    `Escalation rate: ${(stats.escalationRate * 100).toFixed(1)}%`,
    `Avg latency    : ${stats.avgLatency.toFixed(0)}ms`,
    ``,
    `Routing Distribution`,
    `${"─".repeat(50)}`,
  ];

  for (const [model, data] of Object.entries(stats.byModel)) {
    lines.push(
      `  ${model.padEnd(7)} ${bar(data.pct)} ${data.pct.toFixed(1).padStart(5)}%  ${data.count} req  $${data.totalCost.toFixed(4)}  avg ${data.avgLatency.toFixed(0)}ms`
    );
  }

  if (stats.strategyStats.length > 0) {
    lines.push(``, `Strategy Win Rates (hybrid)`, `${"─".repeat(50)}`);
    for (const s of stats.strategyStats) {
      lines.push(`  ${s.winner.padEnd(12)} ${bar(s.pct)} ${s.pct.toFixed(1).padStart(5)}%  (${s.count})`);
    }
  }

  if (stats.daily.length > 0) {
    lines.push(``, `Daily Breakdown`, `${"─".repeat(50)}`);
    lines.push(`  ${"Date".padEnd(12)} ${"Req".padStart(5)}  ${"Cost".padStart(8)}  Distribution`);
    for (const d of stats.daily.slice(0, 7)) {
      const dist = Object.entries(d.byModel)
        .map(([m, c]) => `${m}:${c}`)
        .join("  ");
      lines.push(`  ${d.date.padEnd(12)} ${String(d.total).padStart(5)}  $${d.cost.toFixed(4).padStart(7)}  ${dist}`);
    }
  }

  if (stats.escalationTrend.length > 0) {
    lines.push(``, `Escalation Trend`, `${"─".repeat(50)}`);
    for (const e of stats.escalationTrend.slice(0, 7)) {
      const pct = (e.rate * 100).toFixed(1);
      lines.push(`  ${e.date}  ${bar(e.rate * 100, 10)} ${pct.padStart(5)}%`);
    }
  }

  if (stats.feedbackCounts.length > 0) {
    lines.push(``, `Feedback Signals`, `${"─".repeat(50)}`);
    for (const f of stats.feedbackCounts) {
      lines.push(`  ${f.signal.padEnd(12)} ${f.count} events  (${f.correctCount} positive)`);
    }
  }

  lines.push(``);
  return lines.join("\n");
}

export function formatPrometheus(stats: Stats): string {
  const lines: string[] = [
    `# HELP model_router_requests_total Total routing decisions`,
    `# TYPE model_router_requests_total counter`,
    `model_router_requests_total ${stats.totalRequests}`,
    ``,
    `# HELP model_router_cost_usd_total Total cost in USD`,
    `# TYPE model_router_cost_usd_total counter`,
    `model_router_cost_usd_total ${stats.totalCost.toFixed(6)}`,
    ``,
    `# HELP model_router_savings_usd_total Estimated savings vs all-Opus`,
    `# TYPE model_router_savings_usd_total gauge`,
    `model_router_savings_usd_total ${stats.estimatedSavings.toFixed(6)}`,
    ``,
    `# HELP model_router_escalation_rate Fraction of requests that escalated`,
    `# TYPE model_router_escalation_rate gauge`,
    `model_router_escalation_rate ${stats.escalationRate.toFixed(4)}`,
    ``,
    `# HELP model_router_avg_latency_ms Average response latency`,
    `# TYPE model_router_avg_latency_ms gauge`,
    `model_router_avg_latency_ms ${stats.avgLatency.toFixed(1)}`,
    ``,
    `# HELP model_router_model_requests_total Requests by model tier`,
    `# TYPE model_router_model_requests_total counter`,
  ];

  for (const [model, data] of Object.entries(stats.byModel)) {
    lines.push(`model_router_model_requests_total{model="${model}"} ${data.count}`);
  }

  lines.push(
    ``,
    `# HELP model_router_model_cost_usd Cost by model tier`,
    `# TYPE model_router_model_cost_usd counter`,
  );
  for (const [model, data] of Object.entries(stats.byModel)) {
    lines.push(`model_router_model_cost_usd{model="${model}"} ${data.totalCost.toFixed(6)}`);
  }

  lines.push(``);
  return lines.join("\n");
}
