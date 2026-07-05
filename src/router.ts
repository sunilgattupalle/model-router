import { readFileSync } from "fs";
import { join } from "path";
import { parse } from "yaml";
import type { PolicyConfig } from "./policy.js";

export interface RoutingRule {
  name: string;
  conditions: Record<string, unknown>;
  model: string;
}

export interface Config {
  backend?: string;
  region?: string;
  models: Record<string, {
    anthropic?: string;
    bedrock?: string;
    vertex?: string;
    id?: string;
    cost_per_1k_input: number;
    cost_per_1k_output: number
  }>;
  rules: RoutingRule[];
  routing?: {
    strategy: "rule-based" | "ml-classifier" | "llm-routing" | "hybrid";
    llm_api_key?: string;
    llm_endpoint?: string;
    fallback?: string;
    threshold?: number;
    shadow_strategy?: "rule-based" | "ml-classifier" | "hybrid";
    shadow_rate?: number; // 0.0–1.0 fraction of traffic to shadow-route
  };
  escalation: { enabled: boolean; max_depth: number; triggers: string[] };
  policy?: PolicyConfig;
}

export interface RequestFeatures {
  promptTokens: number;
  toolCount: number;
  fileCount: number;
  hasToolUse: boolean;
}

export interface RoutingDecision {
  model: string;
  modelId: string;
  rule: string;
  confidence: number;
}

const ESCALATION_ORDER = ["haiku", "sonnet", "opus"];

let config: Config | null = null;

export function loadConfig(path?: string): Config {
  const configPath = path ?? join(import.meta.dirname, "..", "config.yaml");
  const raw = readFileSync(configPath, "utf-8");
  config = parse(raw) as Config;
  return config;
}

export function getConfig(): Config {
  if (!config) return loadConfig();
  return config;
}

export function route(features: RequestFeatures): RoutingDecision {
  const cfg = getConfig();

  for (const rule of cfg.rules) {
    if (matchesRule(rule, features)) {
      const modelId = getModelId(rule.model, cfg.backend || "anthropic", cfg.models);
      return {
        model: rule.model,
        modelId,
        rule: rule.name,
        confidence: rule.name === "default" ? 0.5 : 0.8,
      };
    }
  }

  const modelId = getModelId("sonnet", cfg.backend || "anthropic", cfg.models);
  return { model: "sonnet", modelId, rule: "fallback", confidence: 0.5 };
}

function getModelId(modelName: string, backend: string, models: Config["models"]): string {
  const model = models[modelName];
  if (!model) throw new Error(`Unknown model: ${modelName}`);

  const id = model[backend as keyof typeof model] as string | undefined;
  if (!id && !model.id) throw new Error(`No model ID for ${modelName} on backend ${backend}`);

  return id || model.id || "";
}

export function escalate(currentModel: string): string | null {
  const idx = ESCALATION_ORDER.indexOf(currentModel);
  if (idx === -1 || idx >= ESCALATION_ORDER.length - 1) return null;
  return ESCALATION_ORDER[idx + 1];
}

function matchesRule(rule: RoutingRule, features: RequestFeatures): boolean {
  const c = rule.conditions;
  if (!c) return true;

  if (c.prompt_tokens_lt && features.promptTokens >= (c.prompt_tokens_lt as number)) return false;
  if (c.no_tool_use && features.hasToolUse) return false;
  if (c.tool_count_gt && features.toolCount <= (c.tool_count_gt as number)) return false;
  if (c.file_count_gt && features.fileCount <= (c.file_count_gt as number)) return false;

  return true;
}
