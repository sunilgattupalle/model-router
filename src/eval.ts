#!/usr/bin/env tsx
/**
 * Routing eval harness.
 * Runs a labeled benchmark set through the configured strategy and reports accuracy.
 *
 * Usage:
 *   npm run eval
 *   npm run eval -- --strategy rule-based
 *   npm run eval -- --strategy hybrid
 *   npm run eval -- --compare        (runs all strategies side by side)
 *   npm run eval -- --verbose        (show per-prompt decisions)
 */

import { extractFeatures } from "./strategies/base.js";
import { RuleBasedStrategy } from "./strategies/rule-based.js";
import { MLClassifierStrategy } from "./strategies/ml-classifier.js";
import { HybridStrategy } from "./strategies/hybrid.js";
import { classifyTurnType, type RichRequest } from "./turn-type.js";
import type { RoutingStrategy } from "./strategies/base.js";

// ---------------------------------------------------------------------------
// Benchmark prompt set
// Each entry: prompt text, tools array, expected tier, category
// ---------------------------------------------------------------------------

interface BenchmarkCase {
  prompt: string;
  tools?: string[];        // tool names present in request
  maxTokens?: number;
  turnDepth?: number;
  priorToolCalls?: number;
  hasErrorOutput?: boolean;
  expected: "haiku" | "sonnet" | "opus";
  category: string;
}

const BENCHMARK: BenchmarkCase[] = [
  // ---- Haiku (simple questions, lookups) ----
  { prompt: "what is recursion", expected: "haiku", category: "haiku/question" },
  { prompt: "what does the map function do in JavaScript", expected: "haiku", category: "haiku/question" },
  { prompt: "what is the difference between == and ===", expected: "haiku", category: "haiku/question" },
  { prompt: "what HTTP status code means not found", expected: "haiku", category: "haiku/question" },
  { prompt: "how does async/await work", expected: "haiku", category: "haiku/question" },
  { prompt: "explain what this function returns", expected: "haiku", category: "haiku/question" },
  { prompt: "what is a closure", expected: "haiku", category: "haiku/question" },
  { prompt: "hi", expected: "haiku", category: "haiku/probe" },

  // ---- Sonnet (standard coding tasks) ----
  { prompt: "add a unit test for the login function", tools: ["str_replace_editor"], expected: "sonnet", category: "sonnet/add-test" },
  { prompt: "fix the bug on line 42 where the null check is missing", tools: ["str_replace_editor"], expected: "sonnet", category: "sonnet/fix" },
  { prompt: "implement a debounce function", tools: ["str_replace_editor"], expected: "sonnet", category: "sonnet/implement" },
  { prompt: "update the API handler to return 404 when user not found", tools: ["str_replace_editor"], expected: "sonnet", category: "sonnet/update" },
  { prompt: "write a migration to add an index on the users.email column", tools: ["str_replace_editor"], expected: "sonnet", category: "sonnet/write" },
  { prompt: "add error handling to this function", tools: ["str_replace_editor"], expected: "sonnet", category: "sonnet/add" },
  { prompt: "create a new React component for the user profile page", tools: ["str_replace_editor"], expected: "sonnet", category: "sonnet/create" },
  { prompt: "change the button color to blue", tools: ["str_replace_editor"], expected: "sonnet", category: "sonnet/change" },
  { prompt: "fix the failing test", tools: ["bash"], expected: "sonnet", category: "sonnet/fix-test" },
  { prompt: "run the tests and fix any failures", tools: ["bash", "str_replace_editor"], expected: "sonnet", category: "sonnet/test" },
  { prompt: "fix the null pointer exception in the stack trace", tools: ["bash"], hasErrorOutput: true, expected: "sonnet", category: "sonnet/debug-error" },

  // ---- Opus (complex architecture, reviews, large refactors) ----
  { prompt: "refactor the entire auth module to use JWT with refresh tokens", tools: ["str_replace_editor"], expected: "opus", category: "opus/refactor" },
  { prompt: "design a rate limiting system for our API that works across multiple instances", expected: "opus", category: "opus/design" },
  { prompt: "security review this authentication flow and identify vulnerabilities", expected: "opus", category: "opus/security" },
  { prompt: "analyze why our p99 latency spikes every hour and propose a fix", expected: "opus", category: "opus/analyze" },
  { prompt: "architect a migration from our monolith to microservices", expected: "opus", category: "opus/architect" },
  { prompt: "code review this PR and identify any issues", expected: "opus", category: "opus/review" },
  { prompt: "refactor the database layer to support multi-tenancy", tools: ["str_replace_editor"], expected: "opus", category: "opus/refactor" },
  { prompt: "complex performance optimization across the entire rendering pipeline", tools: ["str_replace_editor"], expected: "opus", category: "opus/performance" },
  // Deep session signals → opus
  { prompt: "update the next file", tools: ["str_replace_editor"], priorToolCalls: 6, expected: "opus", category: "opus/deep-session" },
  // Multi-file refactor
  { prompt: "update auth.ts and fix the related tests in auth.test.ts and user.test.ts and session.ts", tools: ["str_replace_editor"], expected: "opus", category: "opus/multi-file" },
];

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

type Tier = "haiku" | "sonnet" | "opus";
const TIER_RANK: Record<Tier, number> = { haiku: 0, sonnet: 1, opus: 2 };

function scoreDecision(expected: Tier, actual: string): number {
  if (actual === expected) return 1.0;
  const expRank = TIER_RANK[expected];
  const actRank = TIER_RANK[actual as Tier] ?? 1;
  if (actRank < expRank) return 0.0;   // under-routing: will need escalation
  if (actRank > expRank) return 0.5;   // over-routing: safe but wasteful
  return 0.0;
}

function buildRequest(c: BenchmarkCase): RichRequest {
  return {
    model: "claude-sonnet-4-6",
    messages: [{ role: "user", content: c.prompt }],
    tools: (c.tools ?? []).map(name => ({ name, description: name, input_schema: { type: "object", properties: {} } })),
    max_tokens: c.maxTokens ?? 1024,
  };
}

async function runStrategy(strategy: RoutingStrategy, verbose: boolean): Promise<void> {
  let correct = 0, weighted = 0;
  const byCategory: Record<string, { correct: number; total: number }> = {};
  const mistakes: Array<{ prompt: string; expected: string; got: string; category: string }> = [];

  for (const c of BENCHMARK) {
    const req = buildRequest(c);
    const features = extractFeatures({
      ...req,
      // Inject test-specific signals
      messages: req.messages.map(m => ({
        ...m,
        // Add fake tool_result history to simulate priorToolCalls
        content: m.content,
      })),
    } as any);

    // Override features with test-case overrides
    if (c.priorToolCalls !== undefined) (features as any).priorToolCallCount = c.priorToolCalls;
    if (c.hasErrorOutput !== undefined) (features as any).hasErrorOutput = c.hasErrorOutput;
    if (c.turnDepth !== undefined) (features as any).turnDepth = c.turnDepth;

    const decision = await strategy.route(features);
    const score = scoreDecision(c.expected, decision.model);
    const isCorrect = decision.model === c.expected;

    if (isCorrect) correct++;
    weighted += score;

    if (!byCategory[c.category]) byCategory[c.category] = { correct: 0, total: 0 };
    byCategory[c.category].total++;
    if (isCorrect) byCategory[c.category].correct++;

    if (!isCorrect) {
      mistakes.push({ prompt: c.prompt, expected: c.expected, got: decision.model, category: c.category });
    }

    if (verbose) {
      const mark = isCorrect ? "✓" : "✗";
      const over = score === 0.5 ? " (over-routed)" : score === 0.0 ? " (under-routed)" : "";
      console.log(`  ${mark} [${c.category}] "${c.prompt.slice(0, 50)}" → ${decision.model}${over}`);
      if (!isCorrect) console.log(`      reasoning: ${decision.reasoning}`);
    }
  }

  const total = BENCHMARK.length;
  const accuracy = (correct / total * 100).toFixed(1);
  const weightedScore = (weighted / total * 100).toFixed(1);

  console.log(`\n  Accuracy:        ${accuracy}% (${correct}/${total} exact)`);
  console.log(`  Weighted score:  ${weightedScore}% (over-routing = 0.5, under-routing = 0.0)`);

  // Category breakdown
  const categories = ["haiku", "sonnet", "opus"];
  console.log("\n  By tier:");
  for (const cat of categories) {
    const keys = Object.keys(byCategory).filter(k => k.startsWith(cat));
    const tot = keys.reduce((s, k) => s + byCategory[k].total, 0);
    const cor = keys.reduce((s, k) => s + byCategory[k].correct, 0);
    if (tot > 0) console.log(`    ${cat.padEnd(8)} ${cor}/${tot} (${(cor/tot*100).toFixed(0)}%)`);
  }

  if (mistakes.length > 0 && !verbose) {
    console.log(`\n  Mistakes (${mistakes.length}):`);
    for (const m of mistakes) {
      console.log(`    ✗ expected ${m.expected}, got ${m.got}: "${m.prompt.slice(0, 60)}"`);
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const strategyArg = args[args.indexOf("--strategy") + 1] ?? "rule-based";
const compare = args.includes("--compare");
const verbose = args.includes("--verbose");

const strategies: Record<string, RoutingStrategy> = {
  "rule-based": new RuleBasedStrategy(),
  "ml-classifier": new MLClassifierStrategy(),
  "hybrid": new HybridStrategy(),
};

console.log("\n🧪 Model Router — Eval Harness");
console.log(`   ${BENCHMARK.length} benchmark cases\n`);

if (compare) {
  for (const [name, strategy] of Object.entries(strategies)) {
    console.log(`── ${name} ──`);
    await runStrategy(strategy, false);
    console.log();
  }
} else {
  const strategy = strategies[strategyArg];
  if (!strategy) {
    console.error(`Unknown strategy: ${strategyArg}. Options: ${Object.keys(strategies).join(", ")}`);
    process.exit(1);
  }
  console.log(`── ${strategyArg} ──`);
  await runStrategy(strategy, verbose);
}
console.log();
