import { RoutingStrategy, type RoutingDecision, type PromptFeatures } from "./base.js";
import { RuleBasedStrategy } from "./rule-based.js";
import { MLClassifierStrategy } from "./ml-classifier.js";

const TIER_RANK: Record<string, number> = { haiku: 0, sonnet: 1, opus: 2 };

function cheaperModel(a: string, b: string): string {
  return (TIER_RANK[a] ?? 1) <= (TIER_RANK[b] ?? 1) ? a : b;
}

export class HybridStrategy extends RoutingStrategy {
  name = "hybrid";
  private ruleBased: RuleBasedStrategy;
  private mlClassifier: MLClassifierStrategy;
  // threshold: 0.0 = quality-biased (always upgrade), 1.0 = cost-biased (never upgrade)
  private threshold: number;

  constructor(threshold = 0.5) {
    super();
    this.threshold = threshold;
    this.ruleBased = new RuleBasedStrategy();
    this.mlClassifier = new MLClassifierStrategy();
  }

  async route(features: PromptFeatures): Promise<RoutingDecision> {
    const [ruleDecision, mlDecision] = await Promise.all([
      this.ruleBased.route(features),
      this.mlClassifier.route(features),
    ]);

    const mlConf = mlDecision.confidence;
    const ruleConf = ruleDecision.confidence;

    // Both agree — no calibration needed
    if (ruleDecision.model === mlDecision.model) {
      return {
        model: ruleDecision.model,
        reasoning: `hybrid: both agree on ${ruleDecision.model}`,
        confidence: Math.max(mlConf, ruleConf),
        strategyWinner: "agree",
        strategyConfidenceMl: mlConf,
        strategyConfidenceRule: ruleConf,
      };
    }

    // Strategies disagree — pick higher-confidence winner
    const [winner, loser] =
      mlConf >= ruleConf
        ? [mlDecision, ruleDecision]
        : [ruleDecision, mlDecision];

    const winnerSource = winner === mlDecision ? "ml" : "rule";

    // Calibration threshold: if winner's confidence < threshold, bias toward cheaper model
    if (winner.confidence < this.threshold) {
      const cheaper = cheaperModel(winner.model, loser.model);
      return {
        model: cheaper as "haiku" | "sonnet" | "opus",
        reasoning: `hybrid: ${winnerSource} wins but confidence ${winner.confidence.toFixed(2)} < threshold ${this.threshold}, cost-biased to ${cheaper}`,
        confidence: winner.confidence,
        strategyWinner: "cost-biased",
        strategyConfidenceMl: mlConf,
        strategyConfidenceRule: ruleConf,
      };
    }

    return {
      model: winner.model,
      reasoning: `hybrid: ${winnerSource} wins (${winner.confidence.toFixed(2)} vs ${loser.confidence.toFixed(2)})`,
      confidence: winner.confidence,
      strategyWinner: winnerSource as "ml" | "rule",
      strategyConfidenceMl: mlConf,
      strategyConfidenceRule: ruleConf,
    };
  }
}
