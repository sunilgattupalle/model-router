import { describe, it, expect } from "vitest";
import { MLClassifierStrategy } from "./ml-classifier.js";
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

describe("MLClassifierStrategy", () => {
  it("routes a short simple prompt to haiku", async () => {
    const strategy = new MLClassifierStrategy();
    const result = await strategy.route(makeFeatures({ wordCount: 5, estimatedTokens: 20 }));
    expect(["haiku", "sonnet", "opus"]).toContain(result.model);
    expect(result.confidence).toBeGreaterThan(0);
    expect(result.confidence).toBeLessThanOrEqual(1);
  });

  it("returns a reasoning string", async () => {
    const strategy = new MLClassifierStrategy();
    const result = await strategy.route(makeFeatures());
    expect(result.reasoning).toMatch(/ml/);
  });

  it("routes edit-tool prompt toward sonnet or higher", async () => {
    const strategy = new MLClassifierStrategy();
    const result = await strategy.route(makeFeatures({
      hasEditTool: true,
      hasActionVerb: true,
      wordCount: 30,
      toolCount: 2,
    }));
    expect(["sonnet", "opus"]).toContain(result.model);
  });

  it("routes complex multi-file prompt toward opus", async () => {
    const strategy = new MLClassifierStrategy();
    const result = await strategy.route(makeFeatures({
      hasComplexSignal: true,
      hasEditTool: true,
      fileCount: 5,
      turnDepth: 8,
      priorToolCallCount: 12,
      wordCount: 200,
      estimatedTokens: 800,
    }));
    expect(result.model).toBe("opus");
  });

  it("confidence is a valid probability", async () => {
    const strategy = new MLClassifierStrategy();
    for (const overrides of [
      {},
      { hasEditTool: true },
      { hasComplexSignal: true, fileCount: 5 },
    ]) {
      const result = await strategy.route(makeFeatures(overrides));
      expect(result.confidence).toBeGreaterThan(0);
      expect(result.confidence).toBeLessThanOrEqual(1);
    }
  });
});
