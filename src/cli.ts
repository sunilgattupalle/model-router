#!/usr/bin/env node
import { getStats, formatStats } from "./stats.js";
import { getDb } from "./db.js";
import { getConfig } from "./router.js";
import { createApiKey, listApiKeys, revokeApiKey } from "./auth.js";

const command = process.argv[2];

switch (command) {
  case "stats":
    showStats();
    break;
  case "decisions":
    showDecisions();
    break;
  case "rules":
    showRules();
    break;
  case "users":
    showUsers();
    break;
  case "keys":
    manageKeys();
    break;
  default:
    console.log(`
Usage: model-router <command>

Commands:
  stats             Show cost breakdown, escalation rate, savings
  decisions         Show recent routing decisions with outcomes
  rules             Show routing rules and their hit rates
  users             Show per-user cost attribution (team mode)
  keys list         List API keys
  keys create <userId> <label>  Create a new API key for a user
  keys revoke <keyId>           Revoke an API key
`);
}

function showStats() {
  const stats = getStats();
  console.log(formatStats(stats));
}

function showDecisions() {
  const db = getDb();
  const limit = parseInt(process.argv[3] || "20");

  const rows = db.prepare(`
    SELECT
      d.id,
      datetime(d.timestamp / 1000, 'unixepoch', 'localtime') as time,
      d.model_selected as model,
      d.rule_matched as rule,
      d.prompt_tokens as tokens,
      d.escalated_from,
      o.status,
      o.latency_ms,
      o.cost_usd
    FROM decisions d
    LEFT JOIN outcomes o ON d.id = o.decision_id
    ORDER BY d.timestamp DESC
    LIMIT ?
  `).all(limit);

  console.log(`\n📝 Recent Decisions (last ${limit})\n`);
  console.log("Time                | Model  | Rule              | Tokens | Status     | Latency | Cost");
  console.log("─".repeat(95));

  for (const row of rows as any[]) {
    const escalated = row.escalated_from ? ` ↑${row.escalated_from}` : "";
    console.log(
      `${row.time} | ${(row.model + escalated).padEnd(6)} | ${row.rule.padEnd(17)} | ${String(row.tokens).padStart(6)} | ${(row.status || "pending").padEnd(10)} | ${String(row.latency_ms || "-").padStart(7)} | $${(row.cost_usd || 0).toFixed(4)}`
    );
  }
  console.log();
}

function showRules() {
  const cfg = getConfig();
  const db = getDb();

  console.log(`\n📋 Routing Rules\n`);

  for (const rule of cfg.rules) {
    const hitCount = db.prepare(
      "SELECT COUNT(*) as count FROM decisions WHERE rule_matched = ?"
    ).get(rule.name) as { count: number };

    console.log(`${rule.name}:`);
    console.log(`  → ${rule.model}`);
    if (rule.conditions) {
      console.log(`  conditions: ${JSON.stringify(rule.conditions)}`);
    }
    console.log(`  hits: ${hitCount.count}`);
    console.log();
  }
}

function showUsers() {
  const db = getDb();
  const sinceTs = Date.now() - 30 * 24 * 60 * 60 * 1000; // last 30 days

  const rows = db.prepare(`
    SELECT
      COALESCE(d.user_id, '(anonymous)') as user_id,
      COUNT(*) as requests,
      COALESCE(SUM(o.cost_usd), 0) as cost,
      COALESCE(AVG(o.latency_ms), 0) as avg_latency,
      SUM(CASE WHEN d.model_selected = 'haiku' THEN 1 ELSE 0 END) as haiku_count,
      SUM(CASE WHEN d.model_selected = 'sonnet' THEN 1 ELSE 0 END) as sonnet_count,
      SUM(CASE WHEN d.model_selected = 'opus' THEN 1 ELSE 0 END) as opus_count,
      SUM(CASE WHEN d.escalated_from IS NOT NULL THEN 1 ELSE 0 END) as escalations
    FROM decisions d
    LEFT JOIN outcomes o ON d.id = o.decision_id
    WHERE d.timestamp > ?
    GROUP BY d.user_id
    ORDER BY cost DESC
  `).all(sinceTs) as Array<{
    user_id: string; requests: number; cost: number; avg_latency: number;
    haiku_count: number; sonnet_count: number; opus_count: number; escalations: number;
  }>;

  console.log(`\n👥 Per-User Attribution (last 30 days)\n`);
  console.log(`${"User".padEnd(30)} ${"Req".padStart(5)}  ${"Cost".padStart(8)}  Distribution        Esc`);
  console.log("─".repeat(75));

  for (const r of rows) {
    const total = r.requests;
    const dist = `H:${r.haiku_count} S:${r.sonnet_count} O:${r.opus_count}`;
    const escPct = total > 0 ? ((r.escalations / total) * 100).toFixed(0) : "0";
    console.log(
      `${r.user_id.padEnd(30)} ${String(r.requests).padStart(5)}  $${r.cost.toFixed(4).padStart(7)}  ${dist.padEnd(20)} ${escPct}%`
    );
  }
  console.log();
}

function manageKeys() {
  const subcommand = process.argv[3];

  if (subcommand === "create") {
    const userId = process.argv[4];
    const label = process.argv[5] || "default";
    if (!userId) {
      console.error("Usage: keys create <userId> [label]");
      process.exit(1);
    }
    const rawKey = createApiKey(userId, label);
    console.log(`\n✓ API key created for ${userId}`);
    console.log(`  Key: ${rawKey}`);
    console.log(`  Label: ${label}`);
    console.log(`  (Store this key securely — it won't be shown again)\n`);
    return;
  }

  if (subcommand === "revoke") {
    const keyId = process.argv[4];
    if (!keyId) {
      console.error("Usage: keys revoke <keyId>");
      process.exit(1);
    }
    revokeApiKey(keyId);
    console.log(`\n✓ Key ${keyId} revoked\n`);
    return;
  }

  // Default: list
  const keys = listApiKeys();
  console.log(`\n🔑 API Keys\n`);
  if (keys.length === 0) {
    console.log("  No keys. Create one with: npm run cli keys create <userId> <label>\n");
    return;
  }
  console.log(`${"ID".padEnd(36)}  ${"User".padEnd(25)}  ${"Label".padEnd(15)}  ${"Active".padEnd(6)}  Last Used`);
  console.log("─".repeat(100));
  for (const k of keys) {
    const lastUsed = k.lastUsedAt
      ? new Date(k.lastUsedAt).toISOString().slice(0, 10)
      : "never";
    console.log(
      `${k.id}  ${k.userId.padEnd(25)}  ${k.label.padEnd(15)}  ${k.isActive ? "yes" : "no ".padEnd(6)}  ${lastUsed}`
    );
  }
  console.log();
}
