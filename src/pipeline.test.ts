import { describe, it, expect, beforeEach } from "vitest";
import { extractFeatures } from "./pipeline/feature-extractor.js";
import { matchConfigRules } from "./pipeline/config-rules.js";
import { predictWithWeights } from "./strategies/ml-classifier.js";
import { scoreOutcome, toLegacyStatus } from "./pipeline/outcome-scoring.js";
import { applyAdaptivePreRoute, loadPipelineConfig, routeRequest } from "./pipeline/routing-pipeline.js";
import { logDecision, findDecisionForOutcome, logOutcome } from "./logger.js";
import { getDb, resetDb } from "./db.js";
import { join } from "path";

describe("feature extraction", () => {
  it("extracts prompt and context features into a numeric vector", () => {
    const features = extractFeatures({
      prompt: "refactor and implement the authentication module across multiple files",
      toolCount: 5,
      fileCount: 3,
      hasToolUse: true,
      priorFailedAttempts: 1,
    });

    expect(features.hasComplexSignal).toBe(true);
    expect(features.hasActionVerb).toBe(true);
    expect(features.toolCount).toBe(5);
    expect(features.values).toHaveLength(9);
    expect(features.names).toHaveLength(9);
  });

  it("counts file references from prompt text", () => {
    const features = extractFeatures({
      prompt: "fix bugs in src/auth.ts and src/db.ts",
    });
    expect(features.fileCount).toBe(2);
  });
});

describe("config rule evaluation", () => {
  const config = loadPipelineConfig(join(import.meta.dirname, "..", "config.yaml"));

  it("routes simple queries to haiku", () => {
    const features = extractFeatures({ prompt: "what is a closure?", toolCount: 0, hasToolUse: false });
    const match = matchConfigRules(features, config);
    expect(match?.model).toBe("haiku");
    expect(match?.rule).toBe("simple-queries");
  });

  it("routes multi-file edits to opus", () => {
    const features = extractFeatures({
      prompt: "update files",
      toolCount: 5,
      fileCount: 4,
      hasToolUse: true,
    });
    const match = matchConfigRules(features, config);
    expect(match?.model).toBe("opus");
    expect(match?.rule).toBe("multi-file-edits");
  });
});

describe("ML classifier training", () => {
  it("uses local weights during gradient descent via predictWithWeights", () => {
    const weights = [
      [0, 0, 0, 0, 0, 0],
      [0, 1, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0],
    ];
    const features = [1, 0, 0, 0, 0];

    const scores = predictWithWeights(weights, features);
    expect(scores[1]).toBeGreaterThan(scores[0]);
    expect(scores[1]).toBeGreaterThan(scores[2]);
    expect(scores.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
  });

  it("produces valid probabilities without sigmoid-then-softmax", () => {
    const weights = [
      [0.1, 0.2, 0, 0, 0, 0],
      [-0.1, 0.5, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0],
    ];
    const scores = predictWithWeights(weights, [0.5, 1, 0, 0, 0]);
    for (const s of scores) {
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1);
    }
    expect(scores.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
  });
});

describe("outcome scoring", () => {
  it("separates execution health from task quality", () => {
    const healthy = scoreOutcome("end_turn", undefined, { toolCalls: 2, toolFailures: 0, responseLength: 100, estimatedOutputTokens: 50 });
    expect(healthy.executionHealth).toBe("healthy");
    expect(healthy.taskQuality).toBe("unknown");

    const failed = scoreOutcome("end_turn", "API error", { toolCalls: 0, toolFailures: 0, responseLength: 0, estimatedOutputTokens: 0 });
    expect(failed.executionHealth).toBe("failed");
    expect(failed.taskQuality).toBe("rejected");
  });

  it("maps execution health to legacy status", () => {
    const signals = scoreOutcome("max_tokens", undefined, { toolCalls: 0, toolFailures: 0, responseLength: 0, estimatedOutputTokens: 0 });
    expect(signals.executionHealth).toBe("degraded");
    expect(toLegacyStatus(signals)).toBe("error");
  });
});

describe("adaptive pre-routing", () => {
  it("does not modify model when failure rate is low", () => {
    const result = applyAdaptivePreRoute("haiku", "test", 0.8);
    expect(result.model).toBe("haiku");
    expect(result.adaptivePreRoute).toBeUndefined();
  });
});

describe("decision-outcome correlation", () => {
  beforeEach(() => {
    resetDb();
    getDb();
  });

  it("correlates outcomes by session_id and turn_id", () => {
    const features = extractFeatures({ prompt: "test prompt" });
    const decision = logDecision({
      promptHash: "abc123",
      promptTokens: 10,
      modelSelected: "haiku",
      ruleMatched: "simple-queries",
      escalatedFrom: null,
      confidence: 0.8,
      sessionId: "session-1",
      turnId: "turn-1",
      features,
      strategy: "rule-based",
    });

    const found = findDecisionForOutcome("session-1", "turn-1");
    expect(found?.id).toBe(decision.id);

    logOutcome({
      decisionId: decision.id,
      tokensUsed: 100,
      latencyMs: 500,
      status: "success",
      retries: 0,
      costUsd: 0.001,
      executionHealth: "healthy",
      taskQuality: "unknown",
    });

    const afterOutcome = findDecisionForOutcome("session-1", "turn-1");
    expect(afterOutcome).toBeNull();
  });

  it("stores feature vector with decisions", () => {
    const features = extractFeatures({ prompt: "implement feature X" });
    logDecision({
      promptHash: "def456",
      promptTokens: features.estimatedTokens,
      modelSelected: "sonnet",
      ruleMatched: "default",
      escalatedFrom: null,
      confidence: 0.5,
      features,
      strategy: "rule-based",
    });

    const row = getDb()
      .prepare("SELECT features_json FROM decisions ORDER BY timestamp DESC LIMIT 1")
      .get() as { features_json: string };

    const parsed = JSON.parse(row.features_json);
    expect(parsed.values).toHaveLength(9);
    expect(parsed.names).toHaveLength(9);
  });
});

describe("unified routing pipeline", () => {
  it("routes through the same config rules as legacy router", async () => {
    const config = loadPipelineConfig(join(import.meta.dirname, "..", "config.yaml"));
    const decision = await routeRequest(
      { prompt: "what is typescript?", toolCount: 0, hasToolUse: false },
      { config, applyAdaptivePreRoute: false },
    );
    expect(decision.model).toBe("haiku");
    expect(decision.rule).toBe("simple-queries");
    expect(decision.features.values.length).toBeGreaterThan(0);
  });
});
