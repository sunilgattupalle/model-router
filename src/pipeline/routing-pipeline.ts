import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { parse as parseYaml } from "yaml";
import { getDb } from "../db.js";
import {
  type RoutingStrategy,
  RuleBasedStrategy,
  MLClassifierStrategy,
  LLMRoutingStrategy,
  HybridStrategy,
} from "../strategies/index.js";
import { extractFeatures } from "./feature-extractor.js";
import type {
  AdaptivePreRouteResult,
  ModelTier,
  PipelineConfig,
  PipelineDecision,
  RoutingContext,
  ShadowDecision,
} from "./types.js";

const CONFIG_PATH = join(import.meta.dirname, "..", "..", "config.yaml");
const ESCALATION_ORDER: ModelTier[] = ["haiku", "sonnet", "opus"];

const DEFAULT_MODEL_MAP: Record<ModelTier, string> = {
  haiku: "global.anthropic.claude-haiku-4-5-20251001-v1:0",
  sonnet: "global.anthropic.claude-sonnet-4-5-20250929-v1:0",
  opus: "global.anthropic.claude-opus-4-6-v1",
};

let cachedConfig: PipelineConfig | null = null;

export function loadPipelineConfig(path?: string): PipelineConfig {
  const configPath = path ?? CONFIG_PATH;
  try {
    if (existsSync(configPath)) {
      const raw = readFileSync(configPath, "utf-8");
      cachedConfig = parseYaml(raw) as PipelineConfig;
      return cachedConfig;
    }
  } catch {
    // fall through
  }
  cachedConfig = {
    models: {
      haiku: { id: DEFAULT_MODEL_MAP.haiku, cost_per_1k_input: 0.001, cost_per_1k_output: 0.005 },
      sonnet: { id: DEFAULT_MODEL_MAP.sonnet, cost_per_1k_input: 0.003, cost_per_1k_output: 0.015 },
      opus: { id: DEFAULT_MODEL_MAP.opus, cost_per_1k_input: 0.015, cost_per_1k_output: 0.075 },
    },
    rules: [{ name: "default", model: "sonnet" }],
    routing: { strategy: "rule-based" },
    escalation: { enabled: true, max_depth: 2, triggers: [] },
  };
  return cachedConfig;
}

export function getPipelineConfig(): PipelineConfig {
  if (!cachedConfig) return loadPipelineConfig();
  return cachedConfig;
}

export function resetPipelineConfig(): void {
  cachedConfig = null;
}

export function getModelId(tier: ModelTier, config?: PipelineConfig): string {
  const cfg = config ?? getPipelineConfig();
  return cfg.models[tier]?.id ?? DEFAULT_MODEL_MAP[tier];
}

function loadStrategy(config: PipelineConfig): RoutingStrategy {
  const strategyName = config.routing?.strategy || "rule-based";

  switch (strategyName) {
    case "ml-classifier":
      return new MLClassifierStrategy();
    case "llm-routing":
      return new LLMRoutingStrategy(config.routing?.llm_api_key, config.routing?.llm_endpoint);
    case "hybrid":
      return new HybridStrategy();
    case "rule-based":
    default:
      return new RuleBasedStrategy();
  }
}

function loadShadowStrategies(names: string[]): RoutingStrategy[] {
  const strategies: RoutingStrategy[] = [];
  for (const name of names) {
    switch (name) {
      case "ml-classifier":
        strategies.push(new MLClassifierStrategy());
        break;
      case "hybrid":
        strategies.push(new HybridStrategy());
        break;
      case "rule-based":
        strategies.push(new RuleBasedStrategy());
        break;
    }
  }
  return strategies;
}

/**
 * Adaptive pre-routing: select a stronger model before execution because
 * a model tier has recently performed poorly on similar tasks.
 * This is distinct from escalation (retrying the same task after failure).
 */
export function applyAdaptivePreRoute(
  model: ModelTier,
  reasoning: string,
  confidence: number,
): { model: ModelTier; reasoning: string; confidence: number; adaptivePreRoute?: AdaptivePreRouteResult } {
  const failureRate = getRecentFailureRate(model);
  if (failureRate > 0.4) {
    const idx = ESCALATION_ORDER.indexOf(model);
    if (idx >= 0 && idx < ESCALATION_ORDER.length - 1) {
      const preRouted = ESCALATION_ORDER[idx + 1];
      const reason = `${Math.round(failureRate * 100)}% recent failure rate for ${model}`;
      return {
        model: preRouted,
        reasoning: `${reasoning} (adaptive pre-route: ${model} → ${preRouted}, ${reason})`,
        confidence: 0.7,
        adaptivePreRoute: {
          model: preRouted,
          reasoning,
          confidence,
          preRoutedFrom: model,
          reason,
        },
      };
    }
  }
  return { model, reasoning, confidence };
}

function getRecentFailureRate(model: string): number {
  try {
    const db = getDb();
    const since = Date.now() - 30 * 60 * 1000;
    const stats = db
      .prepare(
        `SELECT COUNT(*) as total,
                SUM(CASE WHEN execution_health != 'healthy' OR status != 'success' THEN 1 ELSE 0 END) as failures
         FROM outcomes o
         JOIN decisions d ON d.id = o.decision_id
         WHERE d.model_selected = ? AND d.timestamp > ?`,
      )
      .get(model, since) as { total: number; failures: number };
    if (stats.total < 2) return 0;
    return stats.failures / stats.total;
  } catch {
    return 0;
  }
}

export interface RouteOptions {
  config?: PipelineConfig;
  applyAdaptivePreRoute?: boolean;
  runShadowRouting?: boolean;
}

/**
 * Unified routing pipeline used by hook, proxy, CLI, and tests.
 *
 * FeatureExtractor → RoutingStrategy → (optional) Adaptive Pre-Route → Decision
 */
export async function routeRequest(
  context: RoutingContext,
  options: RouteOptions = {},
): Promise<PipelineDecision> {
  const config = options.config ?? getPipelineConfig();
  const features = extractFeatures(context);
  const strategy = loadStrategy(config);

  const strategyDecision = await strategy.route(features, config);

  let model = strategyDecision.model;
  let reasoning = strategyDecision.reasoning;
  let confidence = strategyDecision.confidence;
  let adaptivePreRoute: AdaptivePreRouteResult | undefined;

  if (options.applyAdaptivePreRoute !== false && config.escalation?.enabled !== false) {
    const preRouted = applyAdaptivePreRoute(model, reasoning, confidence);
    model = preRouted.model;
    reasoning = preRouted.reasoning;
    confidence = preRouted.confidence;
    adaptivePreRoute = preRouted.adaptivePreRoute;
  }

  let shadowDecisions: ShadowDecision[] | undefined;
  if (options.runShadowRouting && config.routing?.shadow_strategies?.length) {
    const shadowStrategies = loadShadowStrategies(config.routing.shadow_strategies);
    shadowDecisions = await Promise.all(
      shadowStrategies.map(async (s) => {
        const d = await s.route(features, config);
        return { strategy: s.name, model: d.model, reasoning: d.reasoning, confidence: d.confidence };
      }),
    );
  }

  return {
    model,
    modelId: getModelId(model, config),
    reasoning,
    confidence,
    strategy: strategy.name,
    rule: strategyDecision.rule,
    features,
    adaptivePreRoute,
    shadowDecisions,
  };
}

/** Legacy adapter for proxy/tests using RequestFeatures shape */
export interface LegacyRequestFeatures {
  promptTokens: number;
  toolCount: number;
  fileCount: number;
  hasToolUse: boolean;
  prompt?: string;
}

export async function routeLegacyFeatures(
  features: LegacyRequestFeatures,
  options?: RouteOptions,
): Promise<PipelineDecision> {
  const prompt = features.prompt ?? " ".repeat(features.promptTokens * 4);
  return routeRequest(
    {
      prompt,
      toolCount: features.toolCount,
      fileCount: features.fileCount,
      hasToolUse: features.hasToolUse,
    },
    options,
  );
}

export function escalateModel(currentModel: ModelTier): ModelTier | null {
  const idx = ESCALATION_ORDER.indexOf(currentModel);
  if (idx === -1 || idx >= ESCALATION_ORDER.length - 1) return null;
  return ESCALATION_ORDER[idx + 1];
}
