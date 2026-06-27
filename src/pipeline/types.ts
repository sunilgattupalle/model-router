export type ModelTier = "haiku" | "sonnet" | "opus";

export interface RoutingContext {
  sessionId?: string;
  turnId?: string;
  attemptId?: string;
  parentAttemptId?: string;
  prompt: string;
  toolCount?: number;
  fileCount?: number;
  hasToolUse?: boolean;
  priorFailedAttempts?: number;
}

export interface FeatureVector {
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
  /** Numeric vector stored with each decision for training */
  values: number[];
  names: string[];
}

export interface StrategyDecision {
  model: ModelTier;
  reasoning: string;
  confidence: number;
  rule?: string;
}

export interface ShadowDecision {
  strategy: string;
  model: ModelTier;
  reasoning: string;
  confidence: number;
}

export interface AdaptivePreRouteResult {
  model: ModelTier;
  reasoning: string;
  confidence: number;
  preRoutedFrom: ModelTier;
  reason: string;
}

export interface PipelineDecision {
  model: ModelTier;
  modelId: string;
  reasoning: string;
  confidence: number;
  strategy: string;
  rule?: string;
  features: FeatureVector;
  adaptivePreRoute?: AdaptivePreRouteResult;
  shadowDecisions?: ShadowDecision[];
}

export interface PipelineConfig {
  models: Record<string, { id: string; cost_per_1k_input: number; cost_per_1k_output: number }>;
  rules: Array<{
    name: string;
    conditions?: Record<string, unknown>;
    model: string;
  }>;
  routing?: {
    strategy?: string;
    llm_api_key?: string;
    llm_endpoint?: string;
    shadow_strategies?: string[];
  };
  escalation?: {
    enabled: boolean;
    max_depth: number;
    triggers: string[];
  };
}

/** Execution health: did the turn complete without infra/tool errors */
export type ExecutionHealth = "healthy" | "degraded" | "failed";

/** Task quality: was the work actually correct/useful (initially unknown) */
export type TaskQuality = "unknown" | "accepted" | "corrected" | "rejected" | "retried";

export interface OutcomeSignals {
  executionHealth: ExecutionHealth;
  taskQuality: TaskQuality;
  signals: Record<string, boolean | number | string>;
}
