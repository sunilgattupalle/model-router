import type { FeatureVector, ModelTier, PipelineConfig } from "./types.js";

export interface ConfigRuleMatch {
  model: ModelTier;
  rule: string;
  confidence: number;
  reasoning: string;
}

export function matchConfigRules(features: FeatureVector, config: PipelineConfig): ConfigRuleMatch | null {
  for (const rule of config.rules) {
    if (matchesRule(rule, features)) {
      const model = rule.model as ModelTier;
      return {
        model,
        rule: rule.name,
        confidence: rule.name === "default" ? 0.5 : 0.85,
        reasoning: `config rule: ${rule.name}`,
      };
    }
  }
  return null;
}

function matchesRule(
  rule: { name: string; conditions?: Record<string, unknown> },
  features: FeatureVector,
): boolean {
  const c = rule.conditions;
  if (!c) return true;

  if (c.prompt_tokens_lt && features.estimatedTokens >= (c.prompt_tokens_lt as number)) return false;
  if (c.no_tool_use && features.hasToolUse) return false;
  if (c.tool_count_gt && features.toolCount <= (c.tool_count_gt as number)) return false;
  if (c.file_count_gt && features.fileCount <= (c.file_count_gt as number)) return false;

  return true;
}
