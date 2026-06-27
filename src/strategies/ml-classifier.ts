import { RoutingStrategy, type RoutingDecision, type PromptFeatures } from "./base.js";
import { getDb } from "../db.js";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import type { PipelineConfig } from "../pipeline/types.js";

interface TrainingExample {
  features: number[];
  /** Per-model success labels for outcome prediction (not router imitation) */
  labels: [number, number, number]; // P(success) proxy per model tier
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

const MODEL_MAP = ["haiku", "sonnet", "opus"] as const;

/** Compute softmax probabilities from raw logits */
export function predictWithWeights(weights: number[][], features: number[]): number[] {
  const logits = weights.map((w) => {
    let logit = w[0]; // bias
    for (let i = 0; i < features.length; i++) {
      logit += w[i + 1] * features[i];
    }
    return logit;
  });

  const maxLogit = Math.max(...logits);
  const expScores = logits.map((l) => Math.exp(l - maxLogit));
  const sumExp = expScores.reduce((a, b) => a + b, 0);
  return expScores.map((s) => s / sumExp);
}

export class MLClassifierStrategy extends RoutingStrategy {
  name = "ml-classifier";
  private weights: number[][] | null = null;
  private usingBaseline = false;

  async route(features: PromptFeatures, _config?: PipelineConfig): Promise<RoutingDecision> {
    if (!this.weights) {
      this.train();
    }

    if (!this.weights) {
      return {
        model: features.hasComplexSignal ? "opus" : features.hasActionVerb ? "sonnet" : "haiku",
        reasoning: "ml classifier (untrained, using fallback)",
        confidence: 0.5,
      };
    }

    const featureVector = features.values;
    const scores = predictWithWeights(this.weights, featureVector);
    const maxIdx = scores.indexOf(Math.max(...scores));
    const model = MODEL_MAP[maxIdx];

    const source = this.usingBaseline ? "baseline model" : "custom model";
    return {
      model,
      reasoning: `ml classifier (${source}, P(success)=${scores[maxIdx].toFixed(2)})`,
      confidence: scores[maxIdx],
    };
  }

  private loadBaseline(): void {
    try {
      const baselinePath = join(import.meta.dirname, "..", "..", "models", "baseline.json");
      if (existsSync(baselinePath)) {
        const raw = readFileSync(baselinePath, "utf-8");
        const baseline: BaselineModel = JSON.parse(raw);
        this.weights = baseline.weights;
        this.usingBaseline = true;
      }
    } catch {
      // Baseline not available
    }
  }

  private train(): void {
    try {
      const db = getDb();
      const rows = db
        .prepare(
          `SELECT d.features_json, d.model_selected, o.execution_health, o.task_quality, o.status
           FROM decisions d
           JOIN outcomes o ON d.id = o.decision_id
           WHERE o.execution_health = 'healthy' OR o.status = 'success'
           ORDER BY d.timestamp DESC
           LIMIT 200`,
        )
        .all() as Array<{
        features_json: string | null;
        model_selected: string;
        execution_health: string | null;
        task_quality: string | null;
        status: string;
      }>;

      if (rows.length < 10) {
        this.loadBaseline();
        return;
      }

      const examples: TrainingExample[] = [];
      for (const r of rows) {
        let featureValues: number[];
        if (r.features_json) {
          try {
            const parsed = JSON.parse(r.features_json) as { values?: number[] };
            featureValues = parsed.values ?? [];
          } catch {
            continue;
          }
        } else {
          continue;
        }

        if (featureValues.length === 0) continue;

        // Per-model outcome labels: 1 if this model succeeded, 0 otherwise
        const selectedIdx = MODEL_MAP.indexOf(r.model_selected as (typeof MODEL_MAP)[number]);
        if (selectedIdx < 0) continue;

        const succeeded =
          (r.execution_health === "healthy" || r.status === "success") &&
          r.task_quality !== "rejected" &&
          r.task_quality !== "corrected";

        const labels: [number, number, number] = [0, 0, 0];
        labels[selectedIdx] = succeeded ? 1 : 0;

        examples.push({ features: featureValues, labels });
      }

      if (examples.length < 10) {
        this.loadBaseline();
        return;
      }

      this.weights = this.trainLogisticRegression(examples);
    } catch {
      // Training failed, weights stay null
    }
  }

  private trainLogisticRegression(examples: TrainingExample[]): number[][] {
    const numFeatures = examples[0].features.length;
    const numClasses = 3;
    const learningRate = 0.05;
    const iterations = 150;

    const weights: number[][] = Array(numClasses)
      .fill(0)
      .map(() => Array(numFeatures + 1).fill(0));

    for (let iter = 0; iter < iterations; iter++) {
      for (const ex of examples) {
        const featureVec = [1, ...ex.features];
        const scores = predictWithWeights(weights, ex.features);

        for (let c = 0; c < numClasses; c++) {
          const target = ex.labels[c];
          const error = scores[c] - target;

          for (let f = 0; f < featureVec.length; f++) {
            weights[c][f] -= learningRate * error * featureVec[f];
          }
        }
      }
    }

    return weights;
  }
}
