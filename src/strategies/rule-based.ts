import { RoutingStrategy, type RoutingDecision, type PromptFeatures } from "./base.js";
import { matchConfigRules } from "../pipeline/config-rules.js";
import type { PipelineConfig } from "../pipeline/types.js";

export class RuleBasedStrategy extends RoutingStrategy {
  name = "rule-based";

  async route(features: PromptFeatures, config?: PipelineConfig): Promise<RoutingDecision> {
    // Primary: evaluate config.yaml rules (single source of truth)
    if (config?.rules?.length) {
      const match = matchConfigRules(features, config);
      if (match) {
        return {
          model: match.model,
          reasoning: match.reasoning,
          confidence: match.confidence,
          rule: match.rule,
        };
      }
    }

    // Fallback: keyword heuristics when config rules don't match
    return this.keywordFallback(features);
  }

  private keywordFallback(features: PromptFeatures): RoutingDecision {
    const { prompt, wordCount, hasQuestion, hasActionVerb } = features;
    const lower = prompt.toLowerCase();

    const opusSignals = [
      "refactor",
      "architect",
      "design",
      "security review",
      "debug.*across",
      "performance",
      "migrate",
      "\\bplan\\b",
      "implement.*system",
      "build.*from scratch",
      "complex",
      "analyze codebase",
      "code review",
    ];

    for (const signal of opusSignals) {
      if (new RegExp(signal).test(lower)) {
        return { model: "opus", reasoning: `keyword fallback: "${signal}"`, confidence: 0.85, rule: "keyword-opus" };
      }
    }

    if (hasActionVerb || (wordCount > 30 && !hasQuestion)) {
      return { model: "sonnet", reasoning: "keyword fallback: action task", confidence: 0.75, rule: "keyword-sonnet" };
    }

    if (hasQuestion || wordCount < 30) {
      return { model: "haiku", reasoning: "keyword fallback: simple question", confidence: 0.8, rule: "keyword-haiku" };
    }

    return { model: "sonnet", reasoning: "keyword fallback: default", confidence: 0.5, rule: "keyword-default" };
  }
}
