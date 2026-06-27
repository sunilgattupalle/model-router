/**
 * Legacy router module — delegates to unified pipeline.
 * Kept for backward compatibility with proxy, CLI, and existing tests.
 */
import {
  loadPipelineConfig,
  getPipelineConfig,
  resetPipelineConfig,
  routeLegacyFeatures,
  escalateModel,
  getModelId,
  type LegacyRequestFeatures,
} from "./pipeline/routing-pipeline.js";
import { extractFeatures } from "./pipeline/feature-extractor.js";
import { matchConfigRules } from "./pipeline/config-rules.js";

export interface RoutingRule {
  name: string;
  conditions: Record<string, unknown>;
  model: string;
}

export interface Config {
  models: Record<string, { id: string; cost_per_1k_input: number; cost_per_1k_output: number }>;
  rules: RoutingRule[];
  escalation: { enabled: boolean; max_depth: number; triggers: string[] };
}

export type RequestFeatures = LegacyRequestFeatures;

export interface RoutingDecision {
  model: string;
  modelId: string;
  rule: string;
  confidence: number;
}

export function loadConfig(path?: string): Config {
  const cfg = loadPipelineConfig(path);
  return cfg as Config;
}

export function getConfig(): Config {
  return getPipelineConfig() as Config;
}

export { resetPipelineConfig };

/** Synchronous route using config rules (for proxy and legacy tests) */
export function route(features: RequestFeatures): RoutingDecision {
  const config = getPipelineConfig();
  const prompt = features.prompt ?? " ".repeat(features.promptTokens * 4);
  const featureVector = extractFeatures({
    prompt,
    toolCount: features.toolCount,
    fileCount: features.fileCount,
    hasToolUse: features.hasToolUse,
  });

  const match = matchConfigRules(featureVector, config);
  if (match) {
    return {
      model: match.model,
      modelId: getModelId(match.model, config),
      rule: match.rule,
      confidence: match.confidence,
    };
  }

  return {
    model: "sonnet",
    modelId: getModelId("sonnet", config),
    rule: "fallback",
    confidence: 0.5,
  };
}

export function escalate(currentModel: string): string | null {
  return escalateModel(currentModel as "haiku" | "sonnet" | "opus");
}

export { routeLegacyFeatures as routeAsync };
