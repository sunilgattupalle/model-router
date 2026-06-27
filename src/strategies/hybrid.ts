import { RoutingStrategy, type RoutingDecision, type PromptFeatures } from "./base.js";
import { RuleBasedStrategy } from "./rule-based.js";
import { MLClassifierStrategy } from "./ml-classifier.js";
import type { PipelineConfig } from "../pipeline/types.js";

export class HybridStrategy extends RoutingStrategy {
  name = "hybrid";
  private ruleBased: RuleBasedStrategy;
  private mlClassifier: MLClassifierStrategy;

  constructor() {
    super();
    this.ruleBased = new RuleBasedStrategy();
    this.mlClassifier = new MLClassifierStrategy();
  }

  async route(features: PromptFeatures, config?: PipelineConfig): Promise<RoutingDecision> {
    const [ruleDecision, mlDecision] = await Promise.all([
      this.ruleBased.route(features, config),
      this.mlClassifier.route(features, config),
    ]);

    // Rules are constraints/overrides, not peer confidence scores.
    // Non-default config rules take precedence over ML predictions.
    const isConfigRule = ruleDecision.rule && !ruleDecision.rule.startsWith("keyword-");
    if (isConfigRule && ruleDecision.rule !== "default") {
      return {
        model: ruleDecision.model,
        reasoning: `hybrid: config rule override (${ruleDecision.rule})`,
        confidence: ruleDecision.confidence,
        rule: ruleDecision.rule,
      };
    }

    if (ruleDecision.model === mlDecision.model) {
      return {
        model: ruleDecision.model,
        reasoning: `hybrid: both agree on ${ruleDecision.model}`,
        confidence: ruleDecision.confidence,
        rule: ruleDecision.rule,
      };
    }

    // When rules only provide a default, prefer ML (learned signal)
    if (ruleDecision.rule === "default" || ruleDecision.rule === "keyword-default") {
      return {
        model: mlDecision.model,
        reasoning: `hybrid: ml selected (rule was default)`,
        confidence: mlDecision.confidence,
        rule: mlDecision.rule,
      };
    }

    return {
      model: ruleDecision.model,
      reasoning: `hybrid: rule constraint wins over ml`,
      confidence: ruleDecision.confidence,
      rule: ruleDecision.rule,
    };
  }
}
