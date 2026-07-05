import { RoutingStrategy, type RoutingDecision, type PromptFeatures } from "./base.js";

export class RuleBasedStrategy extends RoutingStrategy {
  name = "rule-based";

  async route(features: PromptFeatures): Promise<RoutingDecision> {
    const { prompt, wordCount, hasQuestion, hasActionVerb, hasComplexSignal } = features;
    const lower = prompt.toLowerCase();

    // --- Opus signals ---

    // Complex task keywords (highest priority)
    const opusKeywords = [
      "refactor", "architect", "design", "security review",
      "debug.*across", "\\bperformance\\b", "migrate",
      "implement.*system", "build.*from scratch", "complex",
      "analyze", "code review", "\\bplan\\b",
    ];
    for (const signal of opusKeywords) {
      if (new RegExp(signal).test(lower)) {
        return { model: "opus", reasoning: `complex signal: "${signal}"`, confidence: 0.85 };
      }
    }

    // Deep multi-step session with edit tool — likely complex refactor
    if (features.hasEditTool && features.priorToolCallCount > 5) {
      return { model: "opus", reasoning: "deep edit session (>5 tool calls)", confidence: 0.8 };
    }

    // Error debugging with bash — needs reasoning ability
    if (features.hasErrorOutput && features.hasBashTool && features.turnDepth > 2) {
      return { model: "opus", reasoning: "debugging errors in multi-turn session", confidence: 0.75 };
    }

    // Many files referenced with edit tool
    if (features.hasEditTool && features.fileCount > 3) {
      return { model: "opus", reasoning: `multi-file edit (${features.fileCount} files)`, confidence: 0.8 };
    }

    // Large response requested (Claude Code sets 8096 for complex tasks)
    if (features.maxTokensRequested >= 8096 && hasComplexSignal) {
      return { model: "opus", reasoning: "large response + complex signal", confidence: 0.75 };
    }

    // --- Sonnet signals ---

    // Any editing — standard coding work
    if (features.hasEditTool) {
      return { model: "sonnet", reasoning: "edit tool present", confidence: 0.8 };
    }

    // Bash + active session — running/testing code
    if (features.hasBashTool && features.turnDepth > 0) {
      return { model: "sonnet", reasoning: "bash in active session", confidence: 0.75 };
    }

    // Error output — debugging
    if (features.hasErrorOutput) {
      return { model: "sonnet", reasoning: "error output in context", confidence: 0.75 };
    }

    // Test output — test-driven work
    if (features.hasTestOutput) {
      return { model: "sonnet", reasoning: "test output in context", confidence: 0.7 };
    }

    // Action verb in prompt
    if (hasActionVerb) {
      return { model: "sonnet", reasoning: "action verb detected", confidence: 0.7 };
    }

    // Longer prompt without question markers
    if (wordCount > 30 && !hasQuestion) {
      return { model: "sonnet", reasoning: "long non-question prompt", confidence: 0.65 };
    }

    // Large response requested (without complex signal — moderate task)
    if (features.maxTokensRequested >= 4096) {
      return { model: "sonnet", reasoning: "large response requested", confidence: 0.65 };
    }

    // --- Haiku signals ---

    // Short question, no tools
    if (hasQuestion && wordCount < 50 && !features.toolCount) {
      return { model: "haiku", reasoning: "short question, no tools", confidence: 0.85 };
    }

    // Very short prompt
    if (wordCount < 20 && !hasActionVerb && !features.toolCount) {
      return { model: "haiku", reasoning: "very short prompt", confidence: 0.8 };
    }

    // Default — sonnet is the safe middle ground
    return { model: "sonnet", reasoning: "default", confidence: 0.5 };
  }
}
