import { describe, it, expect } from "vitest";
import { logShadowDecision, getShadowStats } from "./shadow.js";
import { logDecision } from "./logger.js";
import { hashPrompt } from "./logger.js";

function makeDecision() {
  return logDecision({
    promptHash: hashPrompt("shadow test"),
    promptTokens: 50,
    modelSelected: "sonnet",
    ruleMatched: "test",
    escalatedFrom: null,
    confidence: 0.8,
  });
}

describe("shadow routing", () => {
  it("logs a shadow decision", () => {
    const decision = makeDecision();
    logShadowDecision({
      decisionId: decision.id,
      primaryStrategy: "hybrid",
      primaryModel: "sonnet",
      shadowStrategy: "rule-based",
      shadowModel: "haiku",
    });

    const stats = getShadowStats(Date.now() - 5000);
    expect(stats.total).toBeGreaterThanOrEqual(1);
  });

  it("records agreement correctly when models match", () => {
    const decision = makeDecision();
    logShadowDecision({
      decisionId: decision.id,
      primaryStrategy: "hybrid",
      primaryModel: "sonnet",
      shadowStrategy: "rule-based",
      shadowModel: "sonnet", // same model
    });

    const stats = getShadowStats(Date.now() - 5000);
    expect(stats.agreementRate).toBeGreaterThan(0);
  });

  it("returns byComparison breakdown", () => {
    const stats = getShadowStats(Date.now() - 10000);
    expect(Array.isArray(stats.byComparison)).toBe(true);
  });
});
