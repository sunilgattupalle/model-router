import type { PipelineConfig } from "../pipeline/types.js";
import { extractFeaturesFromPrompt } from "../pipeline/feature-extractor.js";

export interface RoutingDecision {
  model: "haiku" | "sonnet" | "opus";
  reasoning: string;
  confidence: number;
  rule?: string;
}

export interface PromptFeatures {
  prompt: string;
  wordCount: number;
  hasQuestion: boolean;
  hasActionVerb: boolean;
  hasComplexSignal: boolean;
  estimatedTokens: number;
  toolCount: number;
  fileCount: number;
  hasToolUse: boolean;
  priorFailedAttempts: number;
  values: number[];
  names: string[];
}

export abstract class RoutingStrategy {
  abstract name: string;
  abstract route(features: PromptFeatures, config?: PipelineConfig): Promise<RoutingDecision>;
}

/** @deprecated Use pipeline extractFeatures */
export function extractFeatures(prompt: string): PromptFeatures {
  return extractFeaturesFromPrompt(prompt);
}
