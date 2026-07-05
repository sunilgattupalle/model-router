import { RoutingStrategy, type RoutingDecision, type PromptFeatures } from "./base.js";
import { RuleBasedStrategy } from "./rule-based.js";
import { getDb } from "../db.js";
import { readFileSync, existsSync } from "fs";
import { join } from "path";

interface TrainingExample {
  features: number[];
  label: 0 | 1 | 2; // 0=haiku, 1=sonnet, 2=opus
}

interface BaselineModel {
  weights: number[][];
  metadata: {
    totalSamples: number;
    trainingAccuracy: number;
    features: string[];
    version: string;
  };
}

// Feature names in order — must match featurize() exactly
const FEATURE_NAMES = [
  "wordCount",
  "hasQuestion",
  "hasActionVerb",
  "hasComplexSignal",
  "estimatedTokens",
  "hasEditTool",
  "hasBashTool",
  "toolCount",
  "turnDepth",
  "priorToolCallCount",
  "maxTokensRequested",
  "hasErrorOutput",
  "fileCount",
];

export class MLClassifierStrategy extends RoutingStrategy {
  name = "ml-classifier";
  private weights: number[][] | null = null;
  private readonly modelMap = ["haiku", "sonnet", "opus"] as const;
  private usingBaseline = false;
  private fallback = new RuleBasedStrategy();

  async route(features: PromptFeatures): Promise<RoutingDecision> {
    if (!this.weights) {
      // Always try baseline first — DB training only kicks in when we have
      // enough rich feature data (stored after Phase 2 feedback table lands)
      this.loadBaseline();
      if (!this.weights) this.train();
    }

    if (!this.weights) {
      const fb = await this.fallback.route(features);
      return { ...fb, reasoning: `ml (untrained, rule fallback): ${fb.reasoning}` };
    }

    const featureVector = this.featurize(features);
    const scores = this.predict(featureVector);
    const maxIdx = scores.indexOf(Math.max(...scores));
    const model = this.modelMap[maxIdx];

    const source = this.usingBaseline ? "baseline" : "trained";
    return {
      model,
      reasoning: `ml (${source}, score: ${scores[maxIdx].toFixed(2)})`,
      confidence: scores[maxIdx],
    };
  }

  private featurize(f: PromptFeatures): number[] {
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

  private predict(features: number[]): number[] {
    if (!this.weights) return [0.33, 0.33, 0.34];

    const scores = this.weights.map((w) => {
      let score = w[0]; // bias
      for (let i = 0; i < features.length; i++) {
        score += w[i + 1] * features[i];
      }
      return 1 / (1 + Math.exp(-score));
    });

    // Softmax normalization
    const expScores = scores.map(Math.exp);
    const sumExp = expScores.reduce((a, b) => a + b, 0);
    return expScores.map((s) => s / sumExp);
  }

  private loadBaseline(): void {
    try {
      const baselinePath = join(import.meta.dirname, "..", "..", "models", "baseline.json");
      if (existsSync(baselinePath)) {
        const raw = readFileSync(baselinePath, "utf-8");
        const baseline: BaselineModel = JSON.parse(raw);
        // Only use baseline if feature count matches current featurize()
        if (baseline.weights[0]?.length === FEATURE_NAMES.length + 1) {
          this.weights = baseline.weights;
          this.usingBaseline = true;
        }
      }
    } catch {
      // Baseline not available or incompatible
    }
  }

  private train(): void {
    try {
      const db = getDb();
      const rows = db.prepare(`
        SELECT d.prompt_tokens, d.rule_matched, d.model_selected, o.status
        FROM decisions d
        JOIN outcomes o ON d.id = o.decision_id
        WHERE o.status = 'success'
          AND d.escalated_from IS NULL
          AND d.rule_matched NOT LIKE 'session-pin%'
          AND d.rule_matched NOT LIKE 'compaction%'
          AND d.rule_matched NOT LIKE 'probe%'
        ORDER BY d.timestamp DESC
        LIMIT 200
      `).all() as Array<{ prompt_tokens: number; rule_matched: string; model_selected: string }>;

      // Need at least 30 real routing decisions before trusting DB training
      if (rows.length < 30) {
        this.loadBaseline();
        return;
      }

      const examples: TrainingExample[] = rows.map((r) => {
        const rule = r.rule_matched.toLowerCase();
        const label: 0 | 1 | 2 =
          r.model_selected === "opus" ? 2 :
          r.model_selected === "sonnet" ? 1 : 0;

        // Reconstruct best-effort features from logged rule_matched string
        const hasEditTool = rule.includes("edit tool") || rule.includes("str_replace");
        const hasBashTool = rule.includes("bash");
        const hasErrorOutput = rule.includes("error");
        const hasComplex = rule.includes("complex") || rule.includes("refactor") || rule.includes("architect") || rule.includes("design");
        const hasAction = rule.includes("action") || hasEditTool;
        const hasQuestion = rule.includes("question") || rule.includes("short question");
        const deepSession = rule.includes("deep") || rule.includes("tool call");

        return {
          features: [
            r.prompt_tokens / 100,        // wordCount proxy
            hasQuestion ? 1 : 0,
            hasAction ? 1 : 0,
            hasComplex ? 1 : 0,
            r.prompt_tokens / 1000,       // estimatedTokens proxy
            hasEditTool ? 1 : 0,
            hasBashTool ? 1 : 0,
            0,                             // toolCount unknown from log
            0,                             // turnDepth unknown from log
            deepSession ? 0.3 : 0,        // priorToolCallCount proxy
            0.125,                         // maxTokensRequested unknown, use median
            hasErrorOutput ? 1 : 0,
            0,                             // fileCount unknown from log
          ],
          label,
        };
      });

      this.weights = this.trainLogisticRegression(examples);
    } catch {
      this.loadBaseline();
    }
  }

  private trainLogisticRegression(examples: TrainingExample[]): number[][] {
    const numFeatures = FEATURE_NAMES.length;
    const numClasses = 3;
    const learningRate = 0.05;
    const iterations = 200;

    const weights: number[][] = Array(numClasses)
      .fill(null)
      .map(() => Array(numFeatures + 1).fill(0));

    for (let iter = 0; iter < iterations; iter++) {
      for (const ex of examples) {
        // Use local weights directly — not this.predict() which reads this.weights (null during training)
        const scores = this.predictWithWeights(ex.features, weights);
        const featsWithBias = [1, ...ex.features];

        for (let c = 0; c < numClasses; c++) {
          const target = ex.label === c ? 1 : 0;
          const error = scores[c] - target;
          for (let f = 0; f < featsWithBias.length; f++) {
            weights[c][f] -= learningRate * error * featsWithBias[f];
          }
        }
      }
    }

    return weights;
  }

  private predictWithWeights(features: number[], weights: number[][]): number[] {
    const scores = weights.map((w) => {
      let score = w[0];
      for (let i = 0; i < features.length; i++) {
        score += w[i + 1] * features[i];
      }
      return 1 / (1 + Math.exp(-score));
    });
    const expScores = scores.map(Math.exp);
    const sumExp = expScores.reduce((a, b) => a + b, 0);
    return expScores.map((s) => s / sumExp);
  }
}
