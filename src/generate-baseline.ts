#!/usr/bin/env tsx
/**
 * Generates models/baseline.json from labeled training cases.
 * Uses the same 13-feature vector as MLClassifierStrategy.
 * Run after any change to the feature vector or training set.
 *
 * Usage: npm run generate-baseline
 */

import { writeFileSync } from "fs";
import { join } from "path";
import { extractFeatures } from "./strategies/base.js";
import type { PromptFeatures } from "./strategies/base.js";

const FEATURE_NAMES = [
  "wordCount", "hasQuestion", "hasActionVerb", "hasComplexSignal", "estimatedTokens",
  "hasEditTool", "hasBashTool", "toolCount", "turnDepth", "priorToolCallCount",
  "maxTokensRequested", "hasErrorOutput", "fileCount",
];

interface TrainingCase {
  prompt: string;
  tools?: string[];
  maxTokens?: number;
  priorToolCalls?: number;
  hasErrorOutput?: boolean;
  label: 0 | 1 | 2;
}

const TRAINING_CASES: TrainingCase[] = [
  // Haiku (0) — questions and short lookups
  { prompt: "what is recursion", label: 0 },
  { prompt: "what does the map function do in JavaScript", label: 0 },
  { prompt: "what is the difference between == and ===", label: 0 },
  { prompt: "what HTTP status code means not found", label: 0 },
  { prompt: "how does async/await work", label: 0 },
  { prompt: "explain what this function returns", label: 0 },
  { prompt: "what is a closure", label: 0 },
  { prompt: "hi", label: 0 },
  { prompt: "what is the time complexity of quicksort", label: 0 },
  { prompt: "explain the difference between null and undefined", label: 0 },
  { prompt: "what does REST stand for", label: 0 },
  { prompt: "how do I center a div in CSS", label: 0 },
  { prompt: "what is the difference between const and let", label: 0 },
  { prompt: "how do I check if a file exists", label: 0 },
  { prompt: "why is this failing", label: 0 },
  { prompt: "where is the config file", label: 0 },

  // Sonnet (1) — standard coding tasks with tools
  { prompt: "add a unit test for the login function", tools: ["str_replace_editor"], label: 1 },
  { prompt: "fix the bug on line 42 where the null check is missing", tools: ["str_replace_editor"], label: 1 },
  { prompt: "implement a debounce function", tools: ["str_replace_editor"], label: 1 },
  { prompt: "update the API handler to return 404 when user not found", tools: ["str_replace_editor"], label: 1 },
  { prompt: "write a migration to add an index on the users.email column", tools: ["str_replace_editor"], label: 1 },
  { prompt: "add error handling to this function", tools: ["str_replace_editor"], label: 1 },
  { prompt: "create a new React component for the user profile page", tools: ["str_replace_editor"], label: 1 },
  { prompt: "change the button color to blue", tools: ["str_replace_editor"], label: 1 },
  { prompt: "fix the failing test", tools: ["bash"], label: 1 },
  { prompt: "run the tests and fix any failures", tools: ["bash", "str_replace_editor"], label: 1 },
  { prompt: "fix the null pointer exception in the stack trace", tools: ["bash"], hasErrorOutput: true, label: 1 },
  { prompt: "add pagination to the users list endpoint", tools: ["str_replace_editor"], label: 1 },
  { prompt: "update the README with setup instructions", tools: ["str_replace_editor"], label: 1 },
  { prompt: "rename the variable from temp to userId", tools: ["str_replace_editor"], label: 1 },
  { prompt: "add a loading spinner to the dashboard", tools: ["str_replace_editor"], label: 1 },
  { prompt: "add a new endpoint for user authentication", tools: ["str_replace_editor"], label: 1 },
  { prompt: "implement caching for the API responses", tools: ["str_replace_editor"], label: 1 },

  // Opus (2) — complex architecture, security, deep sessions
  { prompt: "refactor the entire auth module to use JWT with refresh tokens", tools: ["str_replace_editor"], label: 2 },
  { prompt: "design a rate limiting system for our API that works across multiple instances", label: 2 },
  { prompt: "security review this authentication flow and identify vulnerabilities", label: 2 },
  { prompt: "analyze why our p99 latency spikes every hour and propose a fix", label: 2 },
  { prompt: "architect a migration from our monolith to microservices", label: 2 },
  { prompt: "code review this PR and identify any issues", label: 2 },
  { prompt: "refactor the database layer to support multi-tenancy", tools: ["str_replace_editor"], label: 2 },
  { prompt: "complex performance optimization across the entire rendering pipeline", tools: ["str_replace_editor"], label: 2 },
  { prompt: "update the next file", tools: ["str_replace_editor"], priorToolCalls: 6, label: 2 },
  { prompt: "update auth.ts and fix auth.test.ts and user.test.ts and session.ts", tools: ["str_replace_editor"], label: 2 },
  { prompt: "design the schema for a multi-tenant SaaS billing system", label: 2 },
  { prompt: "migrate the entire test suite from Jest to Vitest", tools: ["str_replace_editor"], label: 2 },
  { prompt: "architect the event-driven system for order processing", label: 2 },
  { prompt: "security audit of the entire application", label: 2 },
];

function featurize(f: PromptFeatures): number[] {
  return [
    f.wordCount / 100,
    f.hasQuestion ? 1 : 0,
    f.hasActionVerb ? 1 : 0,
    f.hasComplexSignal ? 1 : 0,
    f.estimatedTokens / 1000,
    f.hasEditTool ? 1 : 0,
    f.hasBashTool ? 1 : 0,
    Math.min(f.toolCount, 10) / 10,
    Math.min(f.turnDepth, 10) / 10,
    Math.min(f.priorToolCallCount, 20) / 20,
    f.maxTokensRequested / 8096,
    f.hasErrorOutput ? 1 : 0,
    Math.min(f.fileCount, 10) / 10,
  ];
}

function softmax(scores: number[]): number[] {
  const exp = scores.map(Math.exp);
  const sum = exp.reduce((a, b) => a + b, 0);
  return exp.map(s => s / sum);
}

function predict(weights: number[][], features: number[]): number[] {
  const scores = weights.map(w => {
    let s = w[0];
    for (let i = 0; i < features.length; i++) s += w[i + 1] * features[i];
    return 1 / (1 + Math.exp(-s));
  });
  return softmax(scores);
}

function train(examples: Array<{ features: number[]; label: 0 | 1 | 2 }>): number[][] {
  const n = FEATURE_NAMES.length;
  const weights: number[][] = Array(3).fill(null).map(() => Array(n + 1).fill(0));
  const lr = 0.1;

  for (let iter = 0; iter < 500; iter++) {
    for (const ex of examples) {
      const probs = predict(weights, ex.features);
      const withBias = [1, ...ex.features];
      for (let c = 0; c < 3; c++) {
        const error = probs[c] - (ex.label === c ? 1 : 0);
        for (let f = 0; f < withBias.length; f++) {
          weights[c][f] -= lr * error * withBias[f];
        }
      }
    }
  }
  return weights;
}

// Build training examples from labeled cases
const examples = TRAINING_CASES.map(c => {
  const req = {
    model: "claude-sonnet-4-6",
    messages: [{ role: "user" as const, content: c.prompt }],
    tools: (c.tools ?? []).map(name => ({ name, description: name, input_schema: { type: "object" as const, properties: {} } })),
    max_tokens: c.maxTokens ?? 1024,
  };
  const f = extractFeatures(req);
  if (c.priorToolCalls !== undefined) (f as any).priorToolCallCount = c.priorToolCalls;
  if (c.hasErrorOutput !== undefined) (f as any).hasErrorOutput = c.hasErrorOutput;
  return { features: featurize(f), label: c.label };
});

console.log(`🔨 Training on ${examples.length} examples...`);
const weights = train(examples);

// Measure training accuracy
let correct = 0;
for (const ex of examples) {
  const probs = predict(weights, ex.features);
  if (probs.indexOf(Math.max(...probs)) === ex.label) correct++;
}
const accuracy = correct / examples.length;

const baseline = {
  weights,
  metadata: {
    totalSamples: examples.length,
    trainingAccuracy: accuracy,
    features: FEATURE_NAMES,
    version: "2.0.0",
  },
};

const outPath = join(import.meta.dirname, "..", "models", "baseline.json");
writeFileSync(outPath, JSON.stringify(baseline, null, 2));

const labels = ["haiku", "sonnet", "opus"];
const dist = [0, 0, 0];
examples.forEach(e => dist[e.label]++);

console.log(`✓ Baseline written to models/baseline.json`);
console.log(`  Training accuracy: ${(accuracy * 100).toFixed(1)}% (${correct}/${examples.length})`);
console.log(`  Distribution: ${labels.map((l, i) => `${l}=${dist[i]}`).join(", ")}`);
console.log(`  Features (${FEATURE_NAMES.length}): ${FEATURE_NAMES.join(", ")}`);
