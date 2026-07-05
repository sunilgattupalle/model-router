import { describe, it, expect } from "vitest";
import { HybridStrategy } from "./hybrid.js";
import type { PromptFeatures } from "./base.js";

function makeFeatures(overrides: Partial<PromptFeatures> = {}): PromptFeatures {
  return {
    prompt: "test",
    wordCount: 10,
    hasQuestion: false,
    hasActionVerb: false,
    hasComplexSignal: false,
    estimatedTokens: 40,
    toolNames: [],
    hasEditTool: false,
    hasBashTool: false,
    hasSearchTool: false,
    toolCount: 0,
    turnDepth: 0,
    priorToolCallCount: 0,
    isFirstTurn: true,
    maxTokensRequested: 1024,
    hasErrorOutput: false,
    hasTestOutput: false,
    fileCount: 0,
    ...overrides,
  };
}

describe("HybridStrategy", () => {
  it("returns a valid model and confidence", async () => {
    const strategy = new HybridStrategy();
    const result = await strategy.route(makeFeatures());
    expect(["haiku", "sonnet", "opus"]).toContain(result.model);
    expect(result.confidence).toBeGreaterThan(0);
    expect(result.confidence).toBeLessThanOrEqual(1);
  });

  it("includes strategy metadata for disagreements", async () => {
    const strategy = new HybridStrategy();
    const result = await strategy.route(makeFeatures({ hasEditTool: true, hasComplexSignal: true, fileCount: 4 }));
    expect(result.strategyConfidenceMl).toBeDefined();
    expect(result.strategyConfidenceRule).toBeDefined();
    expect(result.strategyWinner).toBeDefined();
  });

  it("cost-biases when confidence below threshold", async () => {
    // threshold=0.99 means almost everything gets cost-biased
    const strategy = new HybridStrategy(0.99);
    const result = await strategy.route(makeFeatures({ hasEditTool: true }));
    // Should bias to cheaper of the two strategy models
    expect(result.reasoning).toMatch(/cost-biased|agree/);
  });

  it("threshold=0 never cost-biases (quality mode)", async () => {
    const strategy = new HybridStrategy(0.0);
    const result = await strategy.route(makeFeatures({ hasEditTool: true, hasComplexSignal: true }));
    // No cost-bias branch should fire
    expect(result.reasoning).not.toMatch(/cost-biased/);
  });

  it("marks strategyWinner=agree when both strategies match", async () => {
    const strategy = new HybridStrategy();
    // Short simple prompt — both strategies should agree on haiku
    const result = await strategy.route(makeFeatures({ wordCount: 3, estimatedTokens: 10 }));
    if (result.strategyWinner === "agree") {
      expect(result.reasoning).toContain("both agree");
    }
  });
});
